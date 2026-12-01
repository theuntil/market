import { ProviderHttp } from '../core/providers/http';
import { getTemplate } from '../core/providers/registry';
import type { ProviderAdapter, ProviderRuntimeStatus, ProviderTemplate, RawTick } from '../core/providers/types';
import { ProviderError } from '../core/providers/types';
import type { ProviderRow, SourceRow } from '../core/catalog';
import { logEvent } from '../core/events';

export interface Target { symbolId: number; transform: SourceRow['transform'] }

/**
 * Bir sağlayıcının çalışma zamanı: adaptör, hız limitli HTTP, akış/yoklama planı, sağlık puanı.
 */
export class ProviderRuntime {
  readonly tpl: ProviderTemplate;
  adapter: ProviderAdapter;
  readonly http: ProviderHttp;
  status: ProviderRuntimeStatus & { health: number } = { state: 'idle', health: 100 };
  map = new Map<string, Target[]>();
  streamSet: string[] = [];
  pollSet: string[] = [];
  private pollTimer: NodeJS.Timeout | null = null;
  private polling = false;
  private stopped = false;
  private delayQueue: RawTick[] = [];
  private delayTimer: NodeJS.Timeout | null = null;
  private disconnectedAt = 0;
  /** Akış bağlantısının koptuğu (veya hiç kurulamadığı) an; 0 = bağlı */
  private streamDownSince = 0;
  startedAt = Date.now();
  ticksMinute = 0;
  errorsMinute = 0;
  consecutiveErrors = 0;
  lastPollAt = 0;
  readonly pollMs: number;

  constructor(
    public row: ProviderRow,
    private onTicks: (rt: ProviderRuntime, ticks: RawTick[]) => void,
    private onReconnect: (rt: ProviderRuntime, downSinceMs: number) => void,
  ) {
    const tpl = getTemplate(row.kind);
    if (!tpl) throw new Error(`Bilinmeyen sağlayıcı türü: ${row.kind}`);
    this.tpl = tpl;
    const rate = { ...tpl.defaults.rate, ...(row.config.rate ?? {}) };
    this.http = new ProviderHttp(rate, { timeoutMs: Number(row.config.timeoutMs) || 20_000 });
    this.pollMs = Math.max(1000, (Number(row.config.pollSeconds) || tpl.defaults.pollSeconds || 30) * 1000);
    this.adapter = tpl.create({
      providerId: row.id,
      slug: row.slug,
      config: row.config,
      credentials: row.credentials,
      http: this.http,
      log: (level, message, details) => logEvent({ level, category: 'provider', providerId: row.id, message: `${row.name}: ${message}`, details }),
      emit: (ticks) => this.receive(ticks),
      status: (patch) => this.patchStatus(patch),
    });
  }

  get supportsStream() { return this.tpl.capabilities.stream && !!this.adapter.setStreamSymbols && this.row.config.useStream !== false; }
  get supportsPoll() { return this.tpl.capabilities.quotes && !!this.adapter.fetchQuotes; }

  private patchStatus(patch: Partial<ProviderRuntimeStatus>) {
    const wasConnected = this.status.connected;
    Object.assign(this.status, patch);
    if (patch.connected === false && !this.streamDownSince) this.streamDownSince = Date.now();
    if (patch.connected === true) this.streamDownSince = 0;
    if (patch.connected === false && wasConnected) this.disconnectedAt = Date.now();
    if (patch.connected === true && !wasConnected && this.disconnectedAt) {
      const down = this.disconnectedAt;
      this.disconnectedAt = 0;
      if (Date.now() - down > 60_000) this.onReconnect(this, down);
    }
  }

  ingestExternal(ticks: RawTick[]) {
    this.status.connected = true;
    this.status.message = 'Bottan veri alınıyor';
    this.receive(ticks);
  }

  private receive(ticks: RawTick[]) {
    if (this.stopped || !ticks.length) return;
    this.ticksMinute += ticks.length;
    this.status.lastOkAt = Date.now();
    if (this.status.state === 'error' || this.status.state === 'idle') this.status.state = 'running';
    const delay = (this.row.delay_seconds || 0) * 1000;
    if (delay > 0) {
      for (const t of ticks) this.delayQueue.push(t);
      if (!this.delayTimer) {
        this.delayTimer = setInterval(() => {
          const cutoff = Date.now() - delay;
          let i = 0;
          while (i < this.delayQueue.length && this.delayQueue[i].t <= cutoff) i++;
          if (i) this.onTicks(this, this.delayQueue.splice(0, i));
        }, 250);
      }
      return;
    }
    this.onTicks(this, ticks);
  }

  async start() {
    this.stopped = false;
    this.status = { ...this.status, state: 'running', message: 'Başlatıldı' };
    this.streamDownSince = 0;
    this.startedAt = Date.now();
    try { await this.adapter.start?.(); } catch (e) {
      this.markError(e as Error);
    }
    this.schedulePoll(1500 + Math.random() * 1500);
  }

  async stop() {
    this.stopped = true;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    if (this.delayTimer) clearInterval(this.delayTimer);
    this.pollTimer = null;
    this.delayTimer = null;
    try { await this.adapter.stop?.(); } catch { /* yok say */ }
    this.status = { ...this.status, state: 'stopped', connected: false };
  }

  setPlan(stream: string[], poll: string[]) {
    const streamChanged = stream.join('|') !== this.streamSet.join('|');
    const added = stream.filter((s) => !this.streamSet.includes(s));
    this.streamSet = stream;
    this.pollSet = poll;
    if (streamChanged && this.supportsStream) {
      try {
        this.adapter.setStreamSymbols!(stream);
      } catch (e) { this.markError(e as Error); }
      // yeni eklenen akış sembolleri için anlık görüntü (ilk fiyat hemen gelsin)
      if (added.length && this.supportsPoll && added.length <= 500) void this.pollOnce(added, true);
    }
  }

  private schedulePoll(ms: number) {
    if (this.stopped) return;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(() => void this.pollLoop(), ms);
  }

  private async pollLoop() {
    if (this.stopped) return;
    if (this.pollSet.length && this.supportsPoll) await this.pollOnce(this.pollSet, false);
    const jitter = this.pollMs * 0.1 * Math.random();
    const backoff = this.consecutiveErrors > 0 ? Math.min(10, 2 ** Math.min(this.consecutiveErrors, 4)) : 1;
    this.schedulePoll(this.pollMs * backoff + jitter);
  }

  async pollOnce(symbols: string[], seeding: boolean) {
    if (this.polling && !seeding) return;
    if (!seeding) this.polling = true;
    try {
      const ticks = await this.adapter.fetchQuotes!(symbols);
      this.lastPollAt = Date.now();
      this.consecutiveErrors = 0;
      this.status.health = Math.min(100, this.status.health + 10);
      this.status.lastOkAt = Date.now();
      if (!this.supportsStream || this.status.state !== 'running') this.status.state = 'running';
      if (!this.supportsStream) this.status.message = `${symbols.length} sembol ${Math.round(this.pollMs / 1000)} sn'de bir yoklanıyor`;
      this.receive(ticks);
    } catch (e) {
      this.markError(e as Error);
      if (e instanceof ProviderError && e.code === 'rate' && e.retryAfterMs) this.http.pause(e.retryAfterMs);
    } finally {
      if (!seeding) this.polling = false;
    }
  }

  markError(err: Error) {
    this.errorsMinute++;
    this.consecutiveErrors++;
    this.status.health = Math.max(0, this.status.health - 20);
    this.status.lastError = err.message;
    this.status.lastErrorAt = Date.now();
    if (this.consecutiveErrors >= 3) this.status.state = 'error';
    const code = (err as ProviderError).code;
    logEvent({ level: code === 'auth' ? 'error' : 'warn', category: 'provider', providerId: this.row.id, message: `${this.row.name}: ${err.message}`, details: { code } });
  }

  /** Canlı akış bağlantısı belirtilen süreden uzun kopuk mu? (yedeğe hızlı geçiş için) */
  streamDown(now = Date.now(), graceMs = 10_000): boolean {
    return this.supportsStream && this.streamSet.length > 0 && this.status.connected === false && this.streamDownSince > 0 && now - this.streamDownSince > graceMs;
  }

  /**
   * Panelde görünen durum: adaptörün bildirdiği durumdan türetilir. Hiç başarılı olamayan, akışı 30 sn'den uzun
   * kopuk kalan veya son başarıdan sonra hata almaya devam eden sağlayıcı "Hata" görünür ve sağlık puanı düşer.
   */
  effective(now = Date.now()) {
    let state = this.status.state;
    let health = this.status.health;
    let message = this.status.message ?? '';
    const okAt = this.status.lastOkAt ?? 0;
    const errAt = this.status.lastErrorAt ?? 0;
    if (state === 'running' || state === 'connecting') {
      const streamDown = this.supportsStream && this.streamSet.length > 0 && this.status.connected === false && this.streamDownSince > 0 && now - this.streamDownSince > 30_000;
      if (streamDown && now - okAt > 60_000) {
        state = 'error';
        health = Math.min(health, 25);
        message = 'Canlı akış bağlantısı kurulamıyor';
      } else if (errAt > okAt && (okAt === 0 || now - okAt > 120_000)) {
        state = 'error';
        health = Math.min(health, okAt === 0 ? 10 : 30);
      } else if (this.row.kind === 'push' && this.map.size > 0) {
        if (!okAt) { state = 'idle'; message = 'Bottan henüz veri gelmedi'; }
        else if (now - okAt > 300_000) { state = 'idle'; message = 'Bot 5 dakikadan uzun süredir veri göndermiyor'; health = Math.min(health, 50); }
      }
    }
    if (state === 'error') {
      health = Math.min(health, 30);
      if (!message || message === 'Başlatıldı') message = 'Bağlantı kurulamıyor';
    }
    return { state, health, message };
  }

  snapshot() {
    const eff = this.effective();
    return {
      id: this.row.id,
      slug: this.row.slug,
      state: eff.state,
      connected: this.status.connected ?? null,
      streams: this.status.streams ?? null,
      health: eff.health,
      message: eff.message,
      lastOkAt: this.status.lastOkAt ?? null,
      lastErrorAt: this.status.lastErrorAt ?? null,
      lastError: this.status.lastError ?? null,
      stream: this.streamSet.length,
      poll: this.pollSet.length,
      targets: this.map.size,
      requests: this.http.stats.requests,
      errors: this.http.stats.errors,
      latencyMs: Math.round(this.http.stats.latencyMs),
      dayCount: this.http.stats.dayCount,
      pausedUntil: this.http.stats.pausedUntil > Date.now() ? this.http.stats.pausedUntil : null,
      startedAt: this.startedAt,
      updatedAt: Date.now(),
    };
  }
}
