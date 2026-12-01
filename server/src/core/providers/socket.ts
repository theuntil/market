import { assertHostAllowed } from '../net';
import WebSocket from 'ws';

/**
 * Yeniden bağlanan WebSocket: üstel geri çekilme, ping, sessizlik zaman aşımı.
 * Tüm akış adaptörleri bunu kullanır; bağlantı koparsa veri kaybı motorun boşluk onarımıyla telafi edilir.
 */
export interface ManagedSocketOptions {
  url: () => string;
  headers?: Record<string, string>;
  onOpen?: (send: (msg: string) => void) => void | Promise<void>;
  onMessage: (data: string) => void;
  onState?: (connected: boolean, info?: string) => void;
  pingIntervalMs?: number;
  pingMessage?: string | (() => string);
  /** Bu süre boyunca hiç mesaj gelmezse bağlantı yenilenir. */
  idleTimeoutMs?: number;
  log?: (level: 'info' | 'warn' | 'error', msg: string) => void;
  maxBackoffMs?: number;
}

export class ManagedSocket {
  private ws: WebSocket | null = null;
  private stopped = true;
  private attempt = 0;
  private pingTimer: NodeJS.Timeout | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private lastMessageAt = 0;
  connected = false;
  private reported = false;

  constructor(private o: ManagedSocketOptions) {}

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.safeConnect();
  }

  stop() {
    this.stopped = true;
    this.clearTimers();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.ws) {
      try { this.ws.removeAllListeners(); this.ws.on('error', () => {}); this.ws.terminate(); } catch { /* yok say */ }
    }
    this.ws = null;
    this.setConnected(false, 'durduruldu');
  }

  /** Bağlantıyı yeniler (ör. abonelik listesi büyük ölçüde değiştiğinde). */
  restart() {
    if (this.stopped) return;
    this.stop();
    this.stopped = false;
    this.safeConnect();
  }

  send(msg: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(msg);
  }

  private setConnected(v: boolean, info?: string) {
    if (this.connected !== v || !this.reported) {
      this.connected = v;
      this.reported = true;
      this.o.onState?.(v, info);
    }
  }

  private clearTimers() {
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.idleTimer) clearInterval(this.idleTimer);
    this.pingTimer = null;
    this.idleTimer = null;
  }

  private safeConnect() {
    this.connect().catch((e) => {
      this.o.log?.('error', `Bağlantı kurulamadı: ${(e as Error).message}`);
      this.scheduleReconnect();
    });
  }

  private async connect() {
    if (this.stopped) return;
    let url: string;
    try { url = this.o.url(); } catch (e) { this.o.log?.('error', `Bağlantı adresi oluşturulamadı: ${(e as Error).message}`); return this.scheduleReconnect(); }
    try { await assertHostAllowed(url, 'internal'); } catch (e) {
      this.o.log?.('error', (e as Error).message);
      this.setConnected(false, (e as Error).message);
      return this.scheduleReconnect();
    }
    if (this.stopped) return;
    const ws = new WebSocket(url, { headers: this.o.headers, handshakeTimeout: 15_000, perMessageDeflate: false });
    this.ws = ws;
    ws.on('open', async () => {
      this.attempt = 0;
      this.lastMessageAt = Date.now();
      this.setConnected(true);
      try { await this.o.onOpen?.((m) => this.send(m)); } catch (e) { this.o.log?.('warn', `Açılış mesajı hatası: ${(e as Error).message}`); }
      if (this.o.pingIntervalMs && this.o.pingMessage) {
        this.pingTimer = setInterval(() => {
          const m = typeof this.o.pingMessage === 'function' ? this.o.pingMessage() : this.o.pingMessage!;
          this.send(m);
        }, this.o.pingIntervalMs);
      }
      if (this.o.idleTimeoutMs) {
        this.idleTimer = setInterval(() => {
          if (Date.now() - this.lastMessageAt > this.o.idleTimeoutMs!) {
            this.o.log?.('warn', `Bağlantı ${Math.round(this.o.idleTimeoutMs! / 1000)} sn sessiz kaldı, yenileniyor`);
            try { ws.terminate(); } catch { /* yok say */ }
          }
        }, Math.min(10_000, this.o.idleTimeoutMs));
      }
    });
    ws.on('message', (data, isBinary) => {
      this.lastMessageAt = Date.now();
      try { this.o.onMessage(isBinary ? data.toString() : data.toString()); } catch (e) {
        this.o.log?.('warn', `Mesaj işlenemedi: ${(e as Error).message}`);
      }
    });
    ws.on('ping', () => { this.lastMessageAt = Date.now(); });
    ws.on('error', (err) => { this.o.log?.('warn', `WebSocket hatası: ${err.message}`); });
    ws.on('close', (code, reason) => {
      this.clearTimers();
      this.setConnected(false, `kapandı (${code}${reason?.length ? ` ${reason.toString().slice(0, 80)}` : ''})`);
      if (this.ws === ws) this.ws = null;
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect() {
    if (this.stopped || this.reconnectTimer) return;
    const base = Math.min(this.o.maxBackoffMs ?? 60_000, 1000 * 2 ** Math.min(this.attempt, 6));
    const delay = base / 2 + Math.random() * (base / 2);
    this.attempt++;
    this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; this.safeConnect(); }, delay);
  }
}
