import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';
import { randomUUID } from 'node:crypto';
import { K, createSubscriber, redis } from '../core/redis';
import { queryCandles } from '../core/candles';
import { parseResolution, startOfDay, zonedParts, tzOffset, type ResolutionInfo } from '../core/time';
import { logger } from '../core/logger';
import { state, type KeyInfo, type SymbolMeta } from './state';
import { ApiError, authenticate } from './auth';
import { exempt, offend } from './protection';
import { publicQuote } from './routes';
import { wsStats, record } from './usage';
import { normalizeTicks, providerForToken, publishTicks } from './ingest';
import { getQuote } from '../core/quotes';
import { MARKETS, candleAllowedNow, publicMarket } from '../core/markets';

interface Sub { id: string; kind: 'quote' | 'candle' | 'news' | 'markets'; code: string; res?: ResolutionInfo }

function bucketStart(ts: number, res: ResolutionInfo, tz: string): number {
  if (res.kind === 'minute' || res.kind === 'hour') { const ms = res.seconds * 1000; return Math.floor(ts / ms) * ms; }
  const day = startOfDay(ts, tz);
  if (res.kind === 'day') return day;
  const p = zonedParts(day + 12 * 3600_000, tz);
  if (res.kind === 'week') return startOfDay(day - (p.weekday - 1) * 86400_000 + 12 * 3600_000, tz);
  const first = Date.UTC(p.year, p.month - 1, 1);
  return first - tzOffset(first, tz);
}

/** (sembol, çözünürlük) başına canlı mum takibi; tüm bağlantılar paylaşır. */
class CandleTracker {
  bar: { t: number; o: number; h: number; l: number; c: number; v: number } | null = null;
  lastDayVol: number | null = null;
  ready: Promise<void>;
  subs = new Set<Conn>();
  constructor(public sym: SymbolMeta, public res: ResolutionInfo) {
    this.ready = queryCandles(sym.id, res, null, Date.now(), 1, sym.timezone).then((bars) => {
      const b = bars[bars.length - 1];
      if (b && b.t === bucketStart(Date.now(), res, sym.timezone)) this.bar = { ...b };
    }).catch(() => {});
  }
  update(q: any) {
    if (!(q?.p > 0)) return null;
    const t = bucketStart(q.t ?? Date.now(), this.res, this.sym.timezone);
    let dv = 0;
    if (q.v != null && this.lastDayVol != null && q.v >= this.lastDayVol) dv = q.v - this.lastDayVol;
    if (q.v != null) this.lastDayVol = q.v;
    if (!this.bar || t > this.bar.t) this.bar = { t, o: q.p, h: q.p, l: q.p, c: q.p, v: dv };
    else if (t === this.bar.t) {
      this.bar.h = Math.max(this.bar.h, q.p);
      this.bar.l = Math.min(this.bar.l, q.p);
      this.bar.c = q.p;
      this.bar.v += dv;
    } else return null;
    return this.bar;
  }
}

class Hub {
  private sub = createSubscriber();
  private quoteSubs = new Map<string, Set<Conn>>();
  private trackers = new Map<string, CandleTracker>();
  private refs = new Map<string, number>();
  private newsSubs = new Map<string, Set<Conn>>();
  marketSubs = new Set<Conn>();
  private marketLast = new Map<string, string>();

  constructor() {
    void this.sub.subscribe(K.newsChannel).catch(() => {});
    // Piyasa durum değişiklikleri (açıldı/kapandı/tatil) 15 sn'de bir kontrol edilir ve abonelere yayınlanır
    setInterval(() => this.checkMarkets(), 15_000).unref();
    this.checkMarkets();
    this.sub.on('message', (ch, msg) => {
      if (ch === K.newsChannel) { this.onNews(msg); return; }
      const code = ch.slice(K.tickChannel('').length);
      let q: any;
      try { q = JSON.parse(msg); } catch { return; }
      const set = this.quoteSubs.get(code);
      if (set?.size) {
        const s = state.symbols.get(code);
        if (s) { const payload = JSON.stringify({ type: 'quote', data: publicQuote(s, q) }); for (const c of set) c.push(`q:${code}`, payload); }
      }
      for (const tr of this.trackers.values()) {
        if (tr.sym.code !== code || !tr.subs.size) continue;
        if (!tr.sym.is_synthetic && !candleAllowedNow(tr.sym.mkt)) continue; // piyasa kapalı: yeni mum yok
        const bar = tr.update(q);
        if (!bar) continue;
        const payload = JSON.stringify({ type: 'candle', symbol: code, resolution: tr.res.id, data: bar });
        for (const c of tr.subs) c.push(`c:${code}:${tr.res.id}`, payload);
      }
    });
  }

  private onNews(msg: string) {
    let n: any;
    try { n = JSON.parse(msg); } catch { return; }
    if (!Array.isArray(n?.symbols)) return;
    const sent = new Set<Conn>();
    for (const code of n.symbols as string[]) {
      const set = this.newsSubs.get(code);
      if (!set?.size) continue;
      const payload = JSON.stringify({ type: 'news', symbol: code, data: { id: n.id, title: n.title, url: n.url, image: n.image, source: n.source, publishedAt: n.publishedAt, symbols: n.symbols } });
      for (const c of set) { if (sent.has(c)) continue; sent.add(c); c.push(`n:${n.id}`, payload); }
    }
  }

  marketSnapshot() { return MARKETS.map((m) => ({ ...publicMarket(m), short: m.short, timezone: m.tz })); }

  private checkMarkets() {
    for (const m of MARKETS) {
      const pm = publicMarket(m);
      const sig = `${pm.status}|${pm.nextOpen}|${pm.nextClose}`;
      const prev = this.marketLast.get(m.id);
      this.marketLast.set(m.id, sig);
      if (prev == null || prev === sig || !this.marketSubs.size) continue;
      const payload = JSON.stringify({ type: 'market', data: { ...pm, short: m.short, timezone: m.tz } });
      for (const c of this.marketSubs) c.push(`m:${m.id}`, payload);
    }
  }

  addNews(c: Conn, code: string) {
    if (!this.newsSubs.has(code)) this.newsSubs.set(code, new Set());
    this.newsSubs.get(code)!.add(c);
  }
  removeNews(c: Conn, code: string) {
    const set = this.newsSubs.get(code);
    if (set?.delete(c) && !set.size) this.newsSubs.delete(code);
  }

  private async ref(code: string, d: number) {
    const n = (this.refs.get(code) ?? 0) + d;
    if (n <= 0) { this.refs.delete(code); await this.sub.unsubscribe(K.tickChannel(code)).catch(() => {}); }
    else { if (!this.refs.has(code)) await this.sub.subscribe(K.tickChannel(code)).catch(() => {}); this.refs.set(code, n); }
  }

  async addQuote(c: Conn, code: string) {
    if (!this.quoteSubs.has(code)) this.quoteSubs.set(code, new Set());
    this.quoteSubs.get(code)!.add(c);
    await this.ref(code, 1);
  }
  async removeQuote(c: Conn, code: string) {
    const set = this.quoteSubs.get(code);
    if (set?.delete(c)) { if (!set.size) this.quoteSubs.delete(code); await this.ref(code, -1); }
  }
  async addCandle(c: Conn, s: SymbolMeta, res: ResolutionInfo) {
    const key = `${s.code}|${res.id}`;
    let tr = this.trackers.get(key);
    if (!tr) { tr = new CandleTracker(s, res); this.trackers.set(key, tr); }
    tr.subs.add(c);
    await this.ref(s.code, 1);
    await tr.ready;
    return tr.bar;
  }
  async removeCandle(c: Conn, code: string, resId: string) {
    const key = `${code}|${resId}`;
    const tr = this.trackers.get(key);
    if (tr?.subs.delete(c)) { if (!tr.subs.size) this.trackers.delete(key); await this.ref(code, -1); }
  }
}

let hub: Hub | null = null;

class Conn {
  id = randomUUID();
  subs = new Map<string, Sub>();
  key: KeyInfo | null = null;
  throttle = 0;
  pending = new Map<string, string>();
  timer: NodeJS.Timeout | null = null;
  alive = true;
  inbound: number[] = [];
  dropped = 0;
  closed = false;
  constructor(public ws: WebSocket, public ip: string) {}

  send(obj: unknown) { if (!this.closed && this.ws.readyState === 1) { this.ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj)); wsStats.out(); } }

  push(id: string, payload: string) {
    if (this.closed) return;
    const buffered = this.ws.bufferedAmount;
    if (buffered > 8 * 1024 * 1024) { this.ws.close(1013, 'Yavas istemci'); return; }
    if (buffered > 2 * 1024 * 1024) { this.dropped++; return; }
    if (this.throttle <= 0) { this.send(payload); return; }
    this.pending.set(id, payload);
  }

  setThrottle(ms: number) {
    const min = state.api.streamMinIntervalMs ?? 0;
    this.throttle = Math.max(min, Math.min(10_000, ms));
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.throttle > 0) this.timer = setInterval(() => {
      if (!this.pending.size) return;
      for (const p of this.pending.values()) this.send(p);
      this.pending.clear();
    }, this.throttle);
  }
}

async function trackConn(zkey: string, member: string, limit: number): Promise<boolean> {
  const r = redis();
  const now = Date.now();
  const res = await r.multi().zremrangebyscore(zkey, '-inf', now).zadd(zkey, now + 90_000, member).zcard(zkey).expire(zkey, 300).exec();
  const count = Number(res?.[2]?.[1] ?? 0);
  if (count > limit) { await r.zrem(zkey, member); return false; }
  return true;
}

export default async function wsRoutes(app: FastifyInstance) {
  hub ??= new Hub();

  app.get('/v1/stream', { websocket: true }, (socket: WebSocket, req: FastifyRequest) => {
    const conn = new Conn(socket, req.mcIp);
    const started = Date.now();
    wsStats.connect();
    let authTimer: NodeJS.Timeout | null = null;
    const zIp = K.wsConnIp(conn.ip);

    const finishAuth = async (key: KeyInfo) => {
      if (!(await trackConn(K.wsConn(key.id), conn.id, key.limits.wsConnections))) {
        conn.send({ type: 'error', code: 'TOO_MANY_CONNECTIONS', message: `Bu anahtar için en fazla ${key.limits.wsConnections} eşzamanlı bağlantı` });
        return socket.close(1008, 'Baglanti limiti');
      }
      conn.key = key;
      conn.setThrottle(0);
      conn.send({ type: 'welcome', time: Date.now(), limits: { subscriptions: key.limits.wsSubscriptions }, project: key.projectName });
      record(key.projectId, 'ws.connect', 101, Date.now() - started, 0);
    };

    // Bağlantı kabul edilene kadar gelen mesajlar beklenir (istemci "open" olur olmaz abone olabilir)
    const ready = (async () => {
      // İzin listesindeki ve özel ağdaki adresler (kendi sunucularınız) IP başı bağlantı sınırına takılmaz; anahtar sınırı yine geçerlidir
      if (!exempt(conn.ip) && !(await trackConn(zIp, conn.id, state.protection.limits.wsConnPerIp))) {
        await offend(conn.ip, 'ws_abuse', { path: '/v1/stream', details: { reason: 'ip connection limit' } });
        conn.send({ type: 'error', code: 'TOO_MANY_CONNECTIONS', message: 'Bu IP adresinden çok fazla bağlantı' });
        return socket.close(1008, 'IP limiti');
      }
      if (req.mcKey) await finishAuth(req.mcKey);
      else authTimer = setTimeout(() => { if (!conn.key) { conn.send({ type: 'error', code: 'AUTH_TIMEOUT', message: '5 sn içinde kimlik doğrulama yapılmadı' }); socket.close(1008, 'Kimlik dogrulama yok'); } }, 5000);
    })().catch(() => { try { socket.close(1011, 'Sunucu hatasi'); } catch { /* yok say */ } });

    const refresh = setInterval(() => {
      if (!conn.alive) { socket.terminate(); return; }
      conn.alive = false;
      try { socket.ping(); } catch { /* yok say */ }
      const r = redis();
      const exp = Date.now() + 90_000;
      void r.zadd(zIp, exp, conn.id).catch(() => {});
      if (conn.key) void r.zadd(K.wsConn(conn.key.id), exp, conn.id).catch(() => {});
    }, 30_000);
    socket.on('pong', () => { conn.alive = true; });

    socket.on('message', async (data: Buffer, isBinary: boolean) => {
      await ready;
      if (socket.readyState !== socket.OPEN) return;
      wsStats.in();
      const now = Date.now();
      conn.inbound = conn.inbound.filter((t) => now - t < 10_000);
      conn.inbound.push(now);
      if (conn.inbound.length > 40) {
        await offend(conn.ip, 'ws_abuse', { path: '/v1/stream', projectId: conn.key?.projectId });
        conn.send({ type: 'error', code: 'FLOOD', message: 'Çok fazla mesaj' });
        return socket.close(1008, 'Mesaj limiti');
      }
      if (isBinary) return conn.send({ type: 'error', code: 'BAD_MESSAGE', message: 'Yalnızca JSON metin mesajları' });
      let msg: any;
      try { msg = JSON.parse(data.toString()); } catch { return conn.send({ type: 'error', code: 'BAD_JSON', message: 'Geçersiz JSON' }); }
      const op = msg?.op ?? msg?.action;
      try {
        if (op === 'ping') return conn.send({ type: 'pong', time: Date.now() });
        if (op === 'auth') {
          if (conn.key) return conn.send({ type: 'ack', op: 'auth' });
          const fakeReq: any = { headers: { ...req.headers, authorization: `Bearer ${String(msg.key ?? '')}` }, query: {}, params: {}, url: '/v1/stream', mcIp: conn.ip };
          const fakeReply: any = { header: () => fakeReply };
          try {
            const key = await authenticate(fakeReq, fakeReply, 'stream');
            if (authTimer) clearTimeout(authTimer);
            await finishAuth(key);
          } catch (e) {
            conn.send({ type: 'error', code: (e as ApiError).code ?? 'AUTH', message: (e as Error).message });
            socket.close(1008, 'Kimlik dogrulama hatasi');
          }
          return;
        }
        if (!conn.key) return conn.send({ type: 'error', code: 'AUTH_REQUIRED', message: 'Önce {"op":"auth","key":"..."} gönderin' });
        if (op === 'subscribe' || op === 'unsubscribe') {
          const channels: string[] = (Array.isArray(msg.channels) ? msg.channels : msg.channel ? [msg.channel] : []).slice(0, 500).map(String);
          if (op === 'subscribe' && msg.throttle != null) conn.setThrottle(Number(msg.throttle) || 0);
          const ok: string[] = [];
          const errors: { channel: string; error: string }[] = [];
          for (const ch of channels) {
            const [kindRaw, codeRaw, resRaw] = ch.split(':');
            const kind = kindRaw === 'quotes' || kindRaw === 'quote' ? 'quote' : kindRaw === 'candles' || kindRaw === 'candle' ? 'candle'
              : kindRaw === 'news' ? 'news' : kindRaw === 'markets' || kindRaw === 'market' ? 'markets' : null;
            if (!kind) { errors.push({ channel: ch, error: 'Bilinmeyen kanal (quotes:SEMBOL, candles:SEMBOL:1m, news:SEMBOL veya markets)' }); continue; }
            if (kind === 'markets') {
              const mid = 'm:all';
              if (op === 'subscribe') {
                if (!conn.subs.has(mid)) { conn.subs.set(mid, { id: mid, kind: 'markets', code: '' }); hub!.marketSubs.add(conn); }
                ok.push(mid);
                conn.send({ type: 'markets', snapshot: true, data: hub!.marketSnapshot() });
              } else if (conn.subs.delete(mid)) { hub!.marketSubs.delete(conn); ok.push(mid); }
              continue;
            }
            const s = state.symbols.get(String(codeRaw ?? '').toUpperCase());
            if (!state.symbolVisible(s, conn.key)) { errors.push({ channel: ch, error: 'Parite bulunamadı' }); continue; }
            if (kind === 'news' && !conn.key.scopes.includes('news')) { errors.push({ channel: ch, error: 'Bu anahtarın haber izni (news) yok' }); continue; }
            const res = kind === 'candle' ? parseResolution(resRaw ?? '1m') ?? undefined : undefined;
            if (kind === 'candle' && !res) { errors.push({ channel: ch, error: 'Geçersiz çözünürlük' }); continue; }
            const id = kind === 'quote' ? `q:${s.code}` : kind === 'news' ? `n:${s.code}` : `c:${s.code}:${res!.id}`;
            if (op === 'subscribe') {
              if (conn.subs.has(id)) { ok.push(id); continue; }
              if (conn.subs.size >= conn.key.limits.wsSubscriptions) { errors.push({ channel: ch, error: `En fazla ${conn.key.limits.wsSubscriptions} abonelik` }); continue; }
              conn.subs.set(id, { id, kind, code: s.code, res });
              ok.push(id);
              if (kind === 'quote') {
                await hub!.addQuote(conn, s.code);
                const q = await getQuote(s).catch(() => null);
                conn.send({ type: 'quote', snapshot: true, data: publicQuote(s, q) });
              } else if (kind === 'news') {
                hub!.addNews(conn, s.code);
              } else {
                const bar = await hub!.addCandle(conn, s, res!);
                if (bar) conn.send({ type: 'candle', snapshot: true, symbol: s.code, resolution: res!.id, data: bar });
              }
            } else {
              const sub = conn.subs.get(id);
              if (!sub) continue;
              conn.subs.delete(id);
              ok.push(id);
              if (sub.kind === 'quote') await hub!.removeQuote(conn, sub.code);
              else if (sub.kind === 'news') hub!.removeNews(conn, sub.code);
              else await hub!.removeCandle(conn, sub.code, sub.res!.id);
            }
          }
          const label = (x: string) => (x.startsWith('q:') ? `quotes:${x.slice(2)}` : x.startsWith('n:') ? `news:${x.slice(2)}` : x === 'm:all' ? 'markets' : `candles:${x.slice(2)}`);
          return conn.send({ type: 'ack', op, channels: ok.map(label), errors: errors.length ? errors : undefined, throttle: conn.throttle });
        }
        if (op === 'list') return conn.send({ type: 'subscriptions', channels: [...conn.subs.keys()] });
        conn.send({ type: 'error', code: 'UNKNOWN_OP', message: 'Bilinmeyen işlem. Kullanılabilir: auth, subscribe, unsubscribe, ping, list' });
      } catch (e) {
        logger.warn({ err: (e as Error).message }, 'WS mesaj hatası');
        conn.send({ type: 'error', code: 'INTERNAL', message: 'İşlem yapılamadı' });
      }
    });

    socket.on('close', () => {
      conn.closed = true;
      wsStats.disconnect();
      clearInterval(refresh);
      if (authTimer) clearTimeout(authTimer);
      if (conn.timer) clearInterval(conn.timer);
      const r = redis();
      void r.zrem(zIp, conn.id).catch(() => {});
      if (conn.key) void r.zrem(K.wsConn(conn.key.id), conn.id).catch(() => {});
      for (const sub of conn.subs.values()) {
        if (sub.kind === 'quote') void hub!.removeQuote(conn, sub.code);
        else if (sub.kind === 'news') hub!.removeNews(conn, sub.code);
        else if (sub.kind === 'markets') hub!.marketSubs.delete(conn);
        else void hub!.removeCandle(conn, sub.code, sub.res!.id);
      }
      conn.subs.clear();
    });
    socket.on('error', () => {});
  });

  /** Botlar için yüksek frekanslı veri gönderme kanalı. */
  app.get('/v1/ingest/stream', { websocket: true }, (socket: WebSocket, req: FastifyRequest) => {
    let pid: number | null = null;
    const token = String((req.query as any)?.token ?? (req.headers.authorization ?? '').replace(/^Bearer\s+/i, ''));
    void providerForToken(token).then((id) => {
      if (!id) { void offend(req.mcIp, 'bad_key', { path: '/v1/ingest/stream' }); socket.close(1008, 'Gecersiz belirtec'); return; }
      pid = id;
      socket.send(JSON.stringify({ type: 'welcome', provider: id }));
    });
    socket.on('message', (data: Buffer) => {
      if (!pid) return;
      try { const ticks = normalizeTicks(JSON.parse(data.toString())); if (ticks.length) void publishTicks(pid, ticks); } catch { /* yok say */ }
    });
    socket.on('error', () => {});
  });
}
