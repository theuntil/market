import { db } from '../core/db';
import { K, redis } from '../core/redis';
import { logEvent, flushEvents } from '../core/events';
import { logger } from '../core/logger';
import { getSettings, type Settings } from '../core/settings';
import { compileFormula, type CompiledFormula } from '../core/formula';
import { candleAllowedNow, isRegularOpen, marketFor, type MarketDef } from '../core/markets';
import { fallbackQuotes, persistQuotes, type StoredQuote } from '../core/quotes';
import { enqueue } from '../core/queues';
import {
  applyTransform, loadAssetClasses, loadProviders, loadSources, loadSymbols, orderCandidates,
  type AssetClassRow, type ProviderRow, type SourceRow, type SymbolRow,
} from '../core/catalog';
import type { RawTick } from '../core/providers/types';
import { Aggregator } from './aggregator';
import { ProviderRuntime } from './runtime';

const SYNTH = -1;

interface SourceState { pid: number; lastAt: number; lastTs: number; lastPrice: number; lastDv?: number; freshSince: number; suspect?: { p: number; at: number }; count: number }

interface Candidate { pid: number; providerSymbol: string; transform: SourceRow['transform'] }

interface SymState {
  row: SymbolRow;
  tz: string;
  session: string;
  /** Piyasa takvimi (seans, tatil) */
  mkt: MarketDef;
  staleMs: number;
  candidates: Candidate[];
  active: number | null;
  activeSince: number;
  sources: Map<number, SourceState>;
  status: 'live' | 'stale' | 'closed' | 'waiting' | 'inactive';
  staleSince: number;
  lastTickAt: number;
  price: number;
  bid?: number;
  ask?: number;
  ts: number;
  synthetic?: { compiled: CompiledFormula; depIds: number[]; pending: boolean; error?: string };
  dependents: number[];
  loadedAt: number;
}

export interface EngineStats { ticksPerSec: number; symbols: number; live: number; stale: number; providers: number; startedAt: number }

/**
 * Veri motoru. Tüm sağlayıcılardan gelen fiyatları birleştirir:
 * - Her sembol için öncelik sırasındaki ilk sağlıklı kaynağı "aktif" seçer, diğerleri yedekte bekler.
 * - Aktif kaynak susarsa sıradakine geçer; üstteki kaynak toparlanınca belirli süre sonra geri döner.
 * - Ani sıçramaları (hatalı fiyat) doğrulanana kadar yayınlamaz.
 * - Sentetik pariteleri (formül) bağımlı fiyatlar değiştikçe hesaplar.
 */
export class Engine {
  providers = new Map<number, ProviderRow>();
  runtimes = new Map<number, ProviderRuntime>();
  symbols = new Map<number, SymState>();
  byCode = new Map<string, number>();
  classes = new Map<string, AssetClassRow>();
  agg = new Aggregator();
  data!: Settings<'data'>;
  startedAt = Date.now();
  private timers: NodeJS.Timeout[] = [];
  private dirtyQuotes = new Map<string, string>();
  /** Kalıcı son fiyat tablosuna yazılacaklar (30 sn'de bir) */
  private persistDirty = new Map<number, { json: string; t: number }>();
  private tickBuffer: { symbol_id: number; ts: Date; price: number; bid: number | null; ask: number | null; size: number | null; provider_id: number | null }[] = [];
  private reloadTimer: NodeJS.Timeout | null = null;
  private reloadKinds = new Set<string>();
  private synthTimers = new Map<number, NodeJS.Timeout>();
  private minute = { ticks: 0, published: 0, failovers: 0, rejected: 0 };
  private tps = 0;
  private running = false;

  async start() {
    this.running = true;
    this.startedAt = Date.now();
    this.data = await getSettings('data');
    await this.loadAll();
    this.agg.start();
    await this.agg.loadPrevCloses([...this.symbols.keys()], (id) => this.symbols.get(id)?.tz ?? 'UTC').catch((e) => logger.warn({ err: e.message }, 'Önceki kapanışlar yüklenemedi'));
    await this.seedFromRedis();
    await this.seedMissingQuotes().catch((e) => logger.warn({ err: (e as Error).message }, 'Son fiyatlar geçmişten tamamlanamadı'));
    this.computePlan();
    this.timers.push(
      setInterval(() => this.computePlan(), 5000),
      setInterval(() => this.checkStaleness(), 2000),
      setInterval(() => void this.writeStatus(), 5000),
      setInterval(() => void this.flushQuotes(), 250),
      setInterval(() => void this.flushTicks(), 1000),
      setInterval(() => void this.writeMetrics(), 60_000),
      setInterval(() => void this.flushPersist(), 30_000),
      // güvenlik ağı: olay kaçırılırsa (Redis yeniden başlatma vb.) yapılandırma 5 dakikada bir tazelenir
      setInterval(() => this.requestReload('symbols'), 5 * 60_000),
    );
    logEvent({ level: 'info', category: 'system', message: `Veri motoru başladı: ${this.runtimes.size} sağlayıcı, ${this.symbols.size} sembol` });
    if (this.data.gapRepair) setTimeout(() => void this.startupGapRepair(), 20_000);
  }

  async stop() {
    this.running = false;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    for (const t of this.synthTimers.values()) clearTimeout(t);
    await Promise.all([...this.runtimes.values()].map((r) => r.stop()));
    this.runtimes.clear();
    await this.agg.stop();
    await this.flushQuotes();
    await this.flushPersist();
    await this.flushTicks();
    await flushEvents();
  }

  stats(): EngineStats {
    let live = 0, stale = 0;
    for (const s of this.symbols.values()) { if (s.status === 'live') live++; else if (s.status === 'stale') stale++; }
    return { ticksPerSec: this.tps, symbols: this.symbols.size, live, stale, providers: this.runtimes.size, startedAt: this.startedAt };
  }

  // ---- Yapılandırma ---------------------------------------------------------------
  requestReload(kind: 'providers' | 'symbols' | 'settings') {
    this.reloadKinds.add(kind);
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    this.reloadTimer = setTimeout(() => {
      this.reloadTimer = null;
      const kinds = new Set(this.reloadKinds);
      this.reloadKinds.clear();
      void this.reload(kinds).catch((e) => logger.error({ err: e }, 'Yeniden yükleme hatası'));
    }, 800);
  }

  private async reload(kinds: Set<string>) {
    if (!this.running) return;
    if (kinds.has('settings')) this.data = await getSettings('data');
    if (kinds.has('providers') || kinds.has('symbols')) {
      await this.loadAll();
      this.computePlan();
      logger.info({ kinds: [...kinds] }, 'Motor yapılandırması yenilendi');
    }
  }

  private async loadAll() {
    const [providers, symbols, sources, classes] = await Promise.all([loadProviders(), loadSymbols(), loadSources(), loadAssetClasses()]);
    this.classes = new Map(classes.map((c) => [c.id, c]));
    const pmap = new Map(providers.map((p) => [p.id, p]));

    // Sağlayıcı çalışma zamanları: değişenleri yeniden başlat
    const wanted = new Map(providers.filter((p) => p.enabled).map((p) => [p.id, p]));
    for (const [id, rt] of this.runtimes) {
      const next = wanted.get(id);
      if (!next || +next.updated_at !== +rt.row.updated_at) {
        await rt.stop();
        this.runtimes.delete(id);
      }
    }
    for (const [id, p] of wanted) {
      if (this.runtimes.has(id)) continue;
      try {
        const rt = new ProviderRuntime(p, (r, t) => this.onRawTicks(r, t), (r, since) => this.onProviderReconnect(r, since));
        this.runtimes.set(id, rt);
        await rt.start();
      } catch (e) {
        logEvent({ level: 'error', category: 'provider', providerId: id, message: `${p.name} başlatılamadı: ${(e as Error).message}` });
      }
    }
    this.providers = pmap;

    // Semboller
    const srcBySym = new Map<number, SourceRow[]>();
    for (const s of sources) { if (!srcBySym.has(s.symbol_id)) srcBySym.set(s.symbol_id, []); srcBySym.get(s.symbol_id)!.push(s); }
    const nextSymbols = new Map<number, SymState>();
    const byCode = new Map<string, number>();
    for (const row of symbols) {
      byCode.set(row.code.toUpperCase(), row.id);
      const cls = this.classes.get(row.asset_class);
      const prev = this.symbols.get(row.id);
      const candidates = row.is_synthetic ? [] : orderCandidates(row, srcBySym.get(row.id) ?? [], pmap, cls).map((s) => ({ pid: s.provider_id, providerSymbol: s.provider_symbol, transform: s.transform ?? {} }));
      const st: SymState = {
        row,
        tz: row.timezone || cls?.timezone || 'UTC',
        session: row.session || cls?.session || '24x7',
        mkt: marketFor({
          market: row.market, exchange: row.exchange, asset_class: row.asset_class, country: row.country,
          kinds: candidates.map((c) => pmap.get(c.pid)?.kind ?? ''), own_session: row.session, session: cls?.session, timezone: row.timezone || cls?.timezone || 'UTC',
        }),
        staleMs: (row.stale_after_seconds || cls?.stale_after_seconds || 180) * 1000,
        candidates,
        active: prev && candidates.some((c) => c.pid === prev.active) ? prev.active : null,
        activeSince: prev?.activeSince ?? 0,
        sources: prev?.sources ?? new Map(),
        status: row.is_active ? prev?.status ?? 'waiting' : 'inactive',
        staleSince: prev?.staleSince ?? 0,
        lastTickAt: prev?.lastTickAt ?? 0,
        price: prev?.price ?? 0,
        bid: prev?.bid,
        ask: prev?.ask,
        ts: prev?.ts ?? 0,
        dependents: [],
        loadedAt: prev?.loadedAt ?? Date.now(),
      };
      if (row.is_synthetic) {
        st.active = SYNTH;
        try {
          const compiled = compileFormula(row.formula ?? '');
          st.synthetic = { compiled, depIds: [], pending: false };
        } catch (e) {
          st.synthetic = { compiled: null as any, depIds: [], pending: false, error: (e as Error).message };
          logEvent({ level: 'error', category: 'symbol', symbolId: row.id, message: `${row.code} formülü geçersiz: ${(e as Error).message}` });
        }
      }
      nextSymbols.set(row.id, st);
    }
    // Sentetik bağımlılıklar
    for (const st of nextSymbols.values()) {
      if (!st.synthetic?.compiled) continue;
      st.synthetic.depIds = st.synthetic.compiled.deps.map((d) => byCode.get(d)).filter((x): x is number => x != null);
      if (st.synthetic.depIds.length !== st.synthetic.compiled.deps.length) {
        const missing = st.synthetic.compiled.deps.filter((d) => !byCode.has(d));
        logEvent({ level: 'warn', category: 'symbol', symbolId: st.row.id, message: `${st.row.code}: formüldeki semboller bulunamadı: ${missing.join(', ')}` });
      }
      for (const d of st.synthetic.depIds) nextSymbols.get(d)?.dependents.push(st.row.id);
    }
    for (const id of this.symbols.keys()) if (!nextSymbols.has(id)) this.agg.forget(id);
    this.symbols = nextSymbols;
    this.byCode = byCode;

    // Sağlayıcı sembol eşlemesi
    for (const rt of this.runtimes.values()) rt.map = new Map();
    for (const st of this.symbols.values()) {
      if (!st.row.is_active) continue;
      for (const c of st.candidates) {
        const rt = this.runtimes.get(c.pid);
        if (!rt) continue;
        const key = c.providerSymbol.toUpperCase();
        if (!rt.map.has(key)) rt.map.set(key, []);
        rt.map.get(key)!.push({ symbolId: st.row.id, transform: c.transform });
      }
    }
  }

  /** Yeniden başlatmada son fiyatları Redis'ten alır (değişim % ve sentetikler hemen çalışsın). */
  private async seedFromRedis() {
    const list = [...this.symbols.values()];
    if (!list.length) return;
    const r = redis();
    for (let i = 0; i < list.length; i += 500) {
      const part = list.slice(i, i + 500);
      const vals = await r.mget(part.map((s) => K.quote(s.row.code)));
      vals.forEach((v, j) => {
        if (!v) return;
        try {
          const q = JSON.parse(v);
          const st = part[j];
          if (q.p > 0 && !st.price) { st.price = q.p; st.ts = q.t; st.bid = q.b; st.ask = q.a; }
        } catch { /* yok say */ }
      });
    }
  }

  /**
   * Redis'te fiyatı olmayan pariteler (ilk kurulum, Redis sıfırlandı, piyasa kapalı) için son bilinen fiyatı
   * veritabanından ya da kayıtlı mumlardan alır ve Redis'e yazar. Böylece kapalı piyasada da fiyat görünür.
   */
  private async seedMissingQuotes() {
    const missing = [...this.symbols.values()].filter((st) => st.row.is_active && !(st.price > 0));
    if (!missing.length) return;
    const fb = await fallbackQuotes(missing.map((st) => ({ id: st.row.id, code: st.row.code })), true);
    let n = 0;
    const pipe = redis().pipeline();
    for (const st of missing) {
      const q = fb.get(st.row.id);
      if (!q || !(q.p > 0)) continue;
      st.price = q.p; st.ts = q.t;
      if (st.status === 'waiting') st.status = 'closed';
      pipe.set(K.quote(st.row.code), JSON.stringify(q), 'NX');
      n++;
    }
    // Sentetik pariteler: bağımlı fiyatlar hazırsa formülden hesapla (yayın yapılmadan, yalnızca son fiyat)
    for (const st of this.symbols.values()) {
      if (!st.row.is_active || !st.synthetic?.compiled || st.price > 0) continue;
      const vals: Record<string, number> = {};
      let ts = 0;
      let ok = true;
      for (const d of st.synthetic.depIds) {
        const ds = this.symbols.get(d);
        if (!ds || !(ds.price > 0)) { ok = false; break; }
        vals[ds.row.code.toUpperCase()] = ds.price;
        ts = Math.max(ts, ds.ts);
      }
      if (!ok) continue;
      const v = st.synthetic.compiled.evaluate(vals);
      if (!(Number.isFinite(v) && v > 0)) continue;
      st.price = v; st.ts = ts || Date.now();
      const q: StoredQuote = { s: st.row.code, p: v, b: null, a: null, t: st.ts, o: null, h: null, l: null, v: null, pc: null, ch: null, chp: null, src: 'formula', from: 'last' };
      pipe.set(K.quote(st.row.code), JSON.stringify(q), 'NX');
      n++;
    }
    if (n) {
      await pipe.exec();
      logger.info({ n }, 'Son fiyatlar kayıtlı verilerden tamamlandı');
    }
  }

  /** Geçmiş doldurma bittiğinde fiyatı hiç olmayan pariteye son kapanışı yerleştirir. */
  async seedQuote(symbolId: number) {
    const st = this.symbols.get(symbolId);
    if (!st || st.price > 0) return;
    const fb = await fallbackQuotes([{ id: symbolId, code: st.row.code }], true);
    const q = fb.get(symbolId);
    if (!q || !(q.p > 0)) return;
    st.price = q.p; st.ts = q.t;
    if (st.status === 'waiting') st.status = 'closed';
    await redis().set(K.quote(st.row.code), JSON.stringify(q), 'NX');
    for (const dep of st.dependents) this.scheduleSynthetic(dep);
  }

  private async flushPersist() {
    if (!this.persistDirty.size) return;
    const items = [...this.persistDirty.entries()].map(([id, v]) => ({ id, json: v.json, t: v.t }));
    this.persistDirty.clear();
    try { await persistQuotes(items); } catch (e) { logger.warn({ err: (e as Error).message }, 'Son fiyatlar kaydedilemedi'); }
  }

  // ---- Akış / yoklama planı --------------------------------------------------------
  private isFresh(st: SymState, pid: number, now = Date.now()): boolean {
    const src = st.sources.get(pid);
    if (!src?.lastAt) return false;
    const rt = this.runtimes.get(pid);
    // Akış bağlantısı koptuysa (10 sn tolerans) bayat sayılma süresini beklemeden yedeğe geçilir
    if (rt?.streamDown(now) && now - src.lastAt > 5_000) return false;
    const pollWindow = rt && rt.supportsPoll && !rt.supportsStream ? rt.pollMs * 2.5 : 0;
    return now - src.lastAt <= Math.max(st.staleMs, pollWindow);
  }

  /** Hangi sağlayıcının hangi sembolleri akış/yoklama ile alacağını hesaplar. */
  computePlan() {
    if (!this.running) return;
    const now = Date.now();
    const warmup = now - this.startedAt < 30_000;
    const stream = new Map<number, Set<string>>();
    const poll = new Map<number, Set<string>>();
    for (const id of this.runtimes.keys()) { stream.set(id, new Set()); poll.set(id, new Set()); }
    for (const st of this.symbols.values()) {
      if (!st.row.is_active || st.row.is_synthetic) continue;
      let higherHealthy = false;
      for (const c of st.candidates) {
        const rt = this.runtimes.get(c.pid);
        if (!rt) continue;
        const needed = rt.row.mode === 'always' || !higherHealthy || st.active === c.pid;
        if (needed) {
          if (rt.supportsStream) stream.get(c.pid)!.add(c.providerSymbol);
          else if (rt.supportsPoll) poll.get(c.pid)!.add(c.providerSymbol);
        }
        const fresh = this.isFresh(st, c.pid, now);
        // yeni eklenen sembolde ya da açılışta "her zaman" kaynaklarına 15-30 sn şans ver (yedek gereksiz yere açılmasın)
        const promising = rt.row.mode === 'always' && (warmup || now - st.loadedAt < 15_000) && rt.status.state !== 'error' && !st.sources.get(c.pid)?.count;
        // aktif kaynak yedeğe geçtiyse üstteki kaynağın dönüşünü beklerken alt kaynak açık kalsın
        if (fresh || promising) higherHealthy = true;
      }
    }
    for (const [id, rt] of this.runtimes) {
      rt.setPlan([...stream.get(id)!].sort(), [...poll.get(id)!].sort());
    }
  }

  /** Kendi botlarımızdan (gateway /v1/ingest) gelen fiyatlar. */
  ingestExternal(providerId: number, ticks: RawTick[]) {
    const rt = this.runtimes.get(providerId);
    if (!rt || rt.row.kind !== 'push') return;
    rt.ingestExternal(ticks);
  }

  // ---- Fiyat işleme ----------------------------------------------------------------
  private onRawTicks(rt: ProviderRuntime, ticks: RawTick[]) {
    for (const t of ticks) {
      const targets = rt.map.get(t.s.toUpperCase());
      if (!targets) continue;
      for (const tg of targets) {
        const p = applyTransform(t.p, tg.transform);
        const b = t.b != null ? applyTransform(t.b, tg.transform) : undefined;
        const a = t.a != null ? applyTransform(t.a, tg.transform) : undefined;
        const [bb, aa] = tg.transform?.invert && b != null && a != null ? [a, b] : [b, a];
        this.ingest(tg.symbolId, rt.row.id, p, bb, aa, t.q, t.dv, t.t);
      }
    }
  }

  ingest(symbolId: number, pid: number, p: number, b: number | undefined, a: number | undefined, q: number | undefined, dv: number | undefined, tsIn: number) {
    const st = this.symbols.get(symbolId);
    if (!st || !st.row.is_active) return;
    if (!(p > 0) || !Number.isFinite(p)) return;
    const now = Date.now();
    let ts = Number.isFinite(tsIn) ? tsIn : now;
    if (ts > now + 120_000) ts = now;
    this.minute.ticks++;

    let src = st.sources.get(pid);
    if (!src) { src = { pid, lastAt: 0, lastTs: 0, lastPrice: 0, freshSince: now, count: 0 }; st.sources.set(pid, src); }
    if (!src.lastAt || now - src.lastAt > st.staleMs) src.freshSince = now;

    // Sıçrama filtresi: aynı kaynaktan son 10 dakikada gelen fiyata göre aşırı sapma doğrulanana kadar beklet
    const spike = this.data.failover.spikePercent / 100;
    if (src.lastPrice > 0 && now - src.lastAt < 600_000 && Math.abs(p / src.lastPrice - 1) > spike) {
      if (src.suspect && Math.abs(p / src.suspect.p - 1) < spike / 4 && now - src.suspect.at < 60_000) {
        src.suspect = undefined;
      } else {
        if (!src.suspect) logEvent({ level: 'warn', category: 'ingest', symbolId, providerId: pid > 0 ? pid : null, message: `${st.row.code}: şüpheli fiyat sıçraması bekletildi (${src.lastPrice} → ${p})` });
        src.suspect = { p, at: now };
        src.lastAt = now;
        this.minute.rejected++;
        return;
      }
    }

    let volume = q && q > 0 ? q : 0;
    if (!volume && dv != null && dv > 0) {
      if (src.lastDv != null && dv >= src.lastDv) volume = dv - src.lastDv;
      src.lastDv = dv;
    }
    src.lastAt = now;
    src.lastTs = ts;
    src.lastPrice = p;
    src.count++;

    if (st.active == null) {
      st.active = pid;
      st.activeSince = now;
    } else if (st.active !== pid) {
      const rank = (x: number) => { const i = st.candidates.findIndex((c) => c.pid === x); return i < 0 ? 999 : i; };
      const activeFresh = this.isFresh(st, st.active, now);
      if (!activeFresh && pid !== SYNTH) {
        this.switchActive(st, pid, 'aktif kaynaktan veri gelmiyor');
      } else if (rank(pid) < rank(st.active) && src.count === 1) {
        // öncelikli kaynak ilk kez veri verdi (kesinti sonrası dönüş değil): bekleme olmadan geç
        this.switchActive(st, pid, 'öncelikli kaynak veri vermeye başladı');
      } else if (rank(pid) < rank(st.active) && now - src.freshSince >= this.data.failover.switchBackSeconds * 1000) {
        this.switchActive(st, pid, 'öncelikli kaynak tekrar sağlıklı');
      } else {
        return; // yedek kaynak: kaydedildi ama yayınlanmaz
      }
    }
    this.publish(st, pid, p, b, a, volume, ts);
  }

  /** Seans dışında gelen fiyatlar mum oluşturmaz (sentetikler bağımlılarına göre zaten süzülür). */
  private sessionAllowsCandle(st: SymState) {
    return st.row.is_synthetic || candleAllowedNow(st.mkt);
  }

  private switchActive(st: SymState, pid: number, reason: string) {
    const from = st.active;
    st.active = pid;
    st.activeSince = Date.now();
    this.minute.failovers++;
    const name = (id: number | null) => (id == null ? '—' : id === SYNTH ? 'formül' : this.providers.get(id)?.name ?? `#${id}`);
    logEvent({ level: 'info', category: 'symbol', symbolId: st.row.id, providerId: pid > 0 ? pid : null, message: `${st.row.code}: kaynak ${name(from)} → ${name(pid)} (${reason})` });
  }

  private publish(st: SymState, pid: number, p: number, b: number | undefined, a: number | undefined, volume: number, ts: number) {
    const wasStale = st.status === 'stale';
    const staleSince = st.staleSince;
    st.price = p; st.bid = b; st.ask = a; st.ts = ts; st.lastTickAt = Date.now();
    st.status = 'live';
    st.staleSince = 0;
    // Piyasa kapalıyken gelen fiyatlar (ör. "şimdi" damgalı yoklama yanıtları) mum üretmez; fiyat yine de güncellenir
    if (this.sessionAllowsCandle(st)) this.agg.update(st.row.id, p, volume, ts, st.tz);
    const day = this.agg.day(st.row.id);
    const pc = day?.prevClose ?? null;
    const quote = {
      s: st.row.code, p, b: b ?? null, a: a ?? null, t: ts,
      o: day?.open ?? null, h: day?.high ?? null, l: day?.low ?? null, v: day?.volume ?? null,
      pc, ch: pc ? p - pc : null, chp: pc ? ((p - pc) / pc) * 100 : null,
      src: pid === SYNTH ? 'formula' : this.providers.get(pid)?.slug ?? null,
    };
    const json = JSON.stringify(quote);
    this.dirtyQuotes.set(st.row.code, json);
    this.persistDirty.set(st.row.id, { json, t: ts });
    redis().publish(K.tickChannel(st.row.code), json).catch(() => {});
    this.minute.published++;
    if (this.data.tickStorage) {
      this.tickBuffer.push({ symbol_id: st.row.id, ts: new Date(ts), price: p, bid: b ?? null, ask: a ?? null, size: volume || null, provider_id: pid > 0 ? pid : null });
      if (this.tickBuffer.length > 20000) void this.flushTicks();
    }
    if (wasStale && this.data.gapRepair && pid > 0) void this.requestGap(st, staleSince || Date.now() - 5 * 60_000);
    for (const dep of st.dependents) this.scheduleSynthetic(dep);
  }

  private scheduleSynthetic(id: number) {
    if (this.synthTimers.has(id)) return;
    this.synthTimers.set(id, setTimeout(() => {
      this.synthTimers.delete(id);
      const st = this.symbols.get(id);
      if (!st?.synthetic?.compiled || !st.row.is_active) return;
      const vals: Record<string, number> = {};
      let ts = 0;
      for (const d of st.synthetic.depIds) {
        const ds = this.symbols.get(d);
        if (!ds || !(ds.price > 0)) return;
        vals[ds.row.code.toUpperCase()] = ds.price;
        ts = Math.max(ts, ds.ts);
      }
      const v = st.synthetic.compiled.evaluate(vals);
      if (Number.isFinite(v) && v > 0) this.ingest(id, SYNTH, v, undefined, undefined, undefined, undefined, ts || Date.now());
    }, 200));
  }

  // ---- Bayatlık ve yedeğe geçiş ---------------------------------------------------
  checkStaleness() {
    const now = Date.now();
    for (const st of this.symbols.values()) {
      if (!st.row.is_active) { st.status = 'inactive'; continue; }
      const open = isRegularOpen(st.mkt);
      if (st.row.is_synthetic) {
        const depsFresh = st.synthetic?.depIds.every((d) => { const ds = this.symbols.get(d); return ds && (ds.status === 'live' || ds.status === 'closed'); });
        st.status = st.synthetic?.error ? 'stale' : depsFresh && st.price > 0 ? (open ? 'live' : 'closed') : st.price > 0 ? 'stale' : 'waiting';
        continue;
      }
      if (st.active != null && this.isFresh(st, st.active, now)) {
        if (!open && st.status !== 'live') st.status = 'closed';
        continue;
      }
      const next = st.candidates.find((c) => this.isFresh(st, c.pid, now));
      if (next && next.pid !== st.active) {
        this.switchActive(st, next.pid, 'aktif kaynaktan veri gelmiyor');
        const src = st.sources.get(next.pid)!;
        if (src.lastPrice > 0) this.publish(st, next.pid, src.lastPrice, undefined, undefined, 0, src.lastTs || now);
        continue;
      }
      if (!open) { st.status = st.price > 0 ? 'closed' : 'waiting'; continue; }
      if (st.price > 0 || st.sources.size) {
        if (st.status !== 'stale') { st.status = 'stale'; st.staleSince = now; }
      } else st.status = 'waiting';
    }
  }

  // ---- Boşluk onarımı ---------------------------------------------------------------
  private onProviderReconnect(rt: ProviderRuntime, downSince: number) {
    if (!this.data.gapRepair || !rt.tpl.capabilities.candles.includes('1m')) return;
    logEvent({ level: 'info', category: 'provider', providerId: rt.row.id, message: `${rt.row.name}: bağlantı geri geldi, kesinti süresince mumlar onarılacak` });
    for (const targets of rt.map.values()) {
      for (const t of targets) {
        const st = this.symbols.get(t.symbolId);
        if (st && st.active === rt.row.id) void this.requestGap(st, downSince);
      }
    }
  }

  private async requestGap(st: SymState, fromMs: number) {
    try {
      const from = new Date(Math.floor(fromMs / 60_000) * 60_000 - 60_000);
      const to = new Date();
      if (to.getTime() - from.getTime() < 120_000) return;
      // Aynı parite için bekleyen onarım varsa yenisi açılmaz (kuyrukta sahipsiz kayıt kalmasın)
      const [busy] = await db()`select 1 from backfill_jobs where symbol_id = ${st.row.id} and resolution = '1m' and status in ('queued', 'running') limit 1`;
      if (busy) return;
      const [job] = await db()`insert into backfill_jobs (symbol_id, resolution, from_ts, to_ts, reason) values (${st.row.id}, '1m', ${from}, ${to}, 'gap') returning id`;
      await enqueue('backfill', 'gap', { jobId: job.id }, { attempts: 3, backoff: { type: 'exponential', delay: 30_000 } });
    } catch (e) {
      logger.warn({ err: (e as Error).message }, 'Boşluk onarımı kuyruğa eklenemedi');
    }
  }

  private async startupGapRepair() {
    try {
      const rows = await db()<{ symbol_id: number; last: Date }[]>`select symbol_id, max(ts) as last from candles_1m where ts > now() - interval '3 days' group by symbol_id`;
      const now = Date.now();
      let n = 0;
      for (const r of rows) {
        const st = this.symbols.get(r.symbol_id);
        if (!st || !st.row.is_active || st.row.is_synthetic) continue;
        if (!isRegularOpen(st.mkt)) continue;
        if (now - +r.last > 5 * 60_000) { await this.requestGap(st, +r.last); n++; }
      }
      if (n) logEvent({ level: 'info', category: 'backfill', message: `Açılışta ${n} sembol için mum boşluğu onarımı başlatıldı` });
    } catch (e) {
      logger.warn({ err: (e as Error).message }, 'Açılış boşluk kontrolü yapılamadı');
    }
  }

  // ---- Yazımlar --------------------------------------------------------------------
  private async flushQuotes() {
    if (!this.dirtyQuotes.size) return;
    const entries = [...this.dirtyQuotes.entries()];
    this.dirtyQuotes.clear();
    const args: string[] = [];
    for (const [code, json] of entries) args.push(K.quote(code), json);
    try { await redis().mset(...args); } catch (e) { logger.warn({ err: (e as Error).message }, 'Fiyat önbelleği yazılamadı'); }
  }

  private async flushTicks() {
    if (!this.tickBuffer.length) return;
    const rows = this.tickBuffer.splice(0, this.tickBuffer.length);
    try {
      for (let i = 0; i < rows.length; i += 5000) {
        await db()`insert into ticks ${db()(rows.slice(i, i + 5000), 'symbol_id', 'ts', 'price', 'bid', 'ask', 'size', 'provider_id')}`;
      }
    } catch (e) { logger.warn({ err: (e as Error).message }, 'Tick yazımı başarısız'); }
  }

  private async writeStatus() {
    const r = redis();
    const pipe = r.pipeline();
    for (const rt of this.runtimes.values()) pipe.hset(K.providerStatus, String(rt.row.id), JSON.stringify(rt.snapshot()));
    const now = Date.now();
    const symEntries: string[] = [];
    for (const st of this.symbols.values()) {
      const active = st.active;
      symEntries.push(String(st.row.id), JSON.stringify({
        status: st.status,
        active: active === SYNTH ? 'formula' : active,
        price: st.price || null,
        ts: st.ts || null,
        lastTickAt: st.lastTickAt || null,
        staleSince: st.staleSince || null,
        sources: [...st.sources.values()].map((s) => ({ pid: s.pid, lastAt: s.lastAt, price: s.lastPrice, fresh: this.isFresh(st, s.pid, now) })),
        error: st.synthetic?.error ?? null,
      }));
    }
    if (symEntries.length) pipe.hset(K.symbolStatus, ...symEntries);
    pipe.set(K.liveStats, JSON.stringify({ ...this.stats(), at: now }), 'EX', 30);
    await pipe.exec().catch(() => {});
    // Silinen/kapatılan sağlayıcı ve paritelerin eski durum kayıtları temizlenir (panel sayıları doğru kalsın)
    try {
      const livePids = new Set([...this.runtimes.values()].map((rt) => String(rt.row.id)));
      const liveSids = new Set([...this.symbols.values()].map((st) => String(st.row.id)));
      const [pk, sk] = await Promise.all([r.hkeys(K.providerStatus), r.hkeys(K.symbolStatus)]);
      const staleP = pk.filter((k) => !livePids.has(k));
      const staleS = sk.filter((k) => !liveSids.has(k));
      if (staleP.length) await r.hdel(K.providerStatus, ...staleP);
      if (staleS.length) await r.hdel(K.symbolStatus, ...staleS);
    } catch { /* bir sonraki turda tekrar denenir */ }
  }

  private async writeMetrics() {
    const ts = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 60_000);
    const m = this.minute;
    this.tps = Math.round(m.ticks / 60);
    this.minute = { ticks: 0, published: 0, failovers: 0, rejected: 0 };
    const s = this.stats();
    const rows: { ts: Date; name: string; labels: string; value: number }[] = [
      { ts, name: 'ticks', labels: '', value: m.ticks },
      { ts, name: 'published', labels: '', value: m.published },
      { ts, name: 'failovers', labels: '', value: m.failovers },
      { ts, name: 'rejected', labels: '', value: m.rejected },
      { ts, name: 'symbols.live', labels: '', value: s.live },
      { ts, name: 'symbols.stale', labels: '', value: s.stale },
    ];
    for (const rt of this.runtimes.values()) {
      rows.push({ ts, name: 'provider.ticks', labels: `p=${rt.row.id}`, value: rt.ticksMinute });
      rows.push({ ts, name: 'provider.errors', labels: `p=${rt.row.id}`, value: rt.errorsMinute });
      rows.push({ ts, name: 'provider.latency', labels: `p=${rt.row.id}`, value: Math.round(rt.http.stats.latencyMs) });
      rows.push({ ts, name: 'provider.health', labels: `p=${rt.row.id}`, value: rt.effective().health });
      rt.ticksMinute = 0;
      rt.errorsMinute = 0;
    }
    try {
      await db()`insert into metrics_minutely ${db()(rows, 'ts', 'name', 'labels', 'value')} on conflict (ts, name, labels) do update set value = metrics_minutely.value + excluded.value`;
    } catch (e) { logger.warn({ err: (e as Error).message }, 'Metrik yazılamadı'); }
  }
}
