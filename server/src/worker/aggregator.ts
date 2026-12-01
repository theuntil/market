import { db } from '../core/db';
import { upsertBarsLive, type LiveBar } from '../core/candles';
import { floorTo, type BaseRes } from '../core/time';
import { logger } from '../core/logger';

/**
 * Canlı mum birleştirici: gelen her fiyatla 1m / 1h / 1d mumlarını günceller ve 2 sn'de bir toplu yazar.
 * Servis yeniden başlarsa açık mumun önceki hali veritabanından okunup birleştirilir (açılış/en yüksek/hacim kaybolmaz).
 */
interface Bar { t: number; o: number; h: number; l: number; c: number; v: number; dirty: boolean; merged: boolean }
const BASES: BaseRes[] = ['1m', '1h', '1d'];

export interface DayInfo { open: number; high: number; low: number; volume: number; prevClose: number | null; dayStart: number }

export class Aggregator {
  private bars = new Map<number, Record<BaseRes, Bar | null>>();
  private prevClose = new Map<number, number>();
  private timer: NodeJS.Timeout | null = null;
  private flushing = false;

  start() {
    this.timer = setInterval(() => void this.flush(), 2000);
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.flush();
  }

  /** Başlangıçta önceki kapanışları yükler (değişim % hesabı için). */
  async loadPrevCloses(symbolIds: number[], tzOf: (id: number) => string) {
    if (!symbolIds.length) return;
    const rows = await db()<{ symbol_id: number; ts: Date; o: number; h: number; l: number; c: number; v: number }[]>`
      select x.symbol_id, x.ts, x.o, x.h, x.l, x.c, x.v from unnest(${symbolIds}::int[]) as s(id)
      cross join lateral (select symbol_id, ts, o, h, l, c, v from candles_1d where symbol_id = s.id order by ts desc limit 2) x`;
    type Row = (typeof rows)[number];
    const bySym = new Map<number, Row[]>();
    for (const r of rows) { if (!bySym.has(r.symbol_id)) bySym.set(r.symbol_id, []); bySym.get(r.symbol_id)!.push(r); }
    for (const [id, list] of bySym) {
      const today = floorTo(Date.now(), '1d', tzOf(id));
      const sorted = list.sort((a, b) => +b.ts - +a.ts);
      const prev = sorted.find((r) => +r.ts < today);
      if (prev) this.prevClose.set(id, prev.c);
    }
  }

  getPrevClose(id: number) { return this.prevClose.get(id) ?? null; }

  day(id: number): DayInfo | null {
    const b = this.bars.get(id)?.['1d'];
    if (!b) return null;
    return { open: b.o, high: b.h, low: b.l, volume: b.v, prevClose: this.prevClose.get(id) ?? null, dayStart: b.t };
  }

  current(id: number, base: BaseRes) {
    const b = this.bars.get(id)?.[base];
    return b ? { t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v } : null;
  }

  update(id: number, price: number, volume: number, ts: number, tz: string) {
    let rec = this.bars.get(id);
    if (!rec) { rec = { '1m': null, '1h': null, '1d': null }; this.bars.set(id, rec); }
    for (const base of BASES) {
      const bucket = floorTo(ts, base, base === '1d' ? tz : 'UTC');
      const cur = rec[base];
      if (!cur || bucket > cur.t) {
        if (cur && base === '1d') this.prevClose.set(id, cur.c);
        const nb: Bar = { t: bucket, o: price, h: price, l: price, c: price, v: volume, dirty: true, merged: false };
        rec[base] = nb;
        void this.mergeFromDb(id, base, nb);
      } else if (bucket === cur.t) {
        if (price > cur.h) cur.h = price;
        if (price < cur.l) cur.l = price;
        cur.c = price;
        cur.v += volume;
        cur.dirty = true;
      }
      // bucket < cur.t: geç gelen fiyat; canlı mumu bozmaz (geçmiş onarımı düzeltir)
    }
  }

  private async mergeFromDb(id: number, base: BaseRes, bar: Bar) {
    try {
      const table = base === '1m' ? 'candles_1m' : base === '1h' ? 'candles_1h' : 'candles_1d';
      const rows = await db()<{ o: number; h: number; l: number; v: number }[]>`select o, h, l, v from ${db()(table)} where symbol_id = ${id} and ts = ${new Date(bar.t)}`;
      const r = rows[0];
      if (r) {
        bar.o = r.o;
        bar.h = Math.max(bar.h, r.h);
        bar.l = Math.min(bar.l, r.l);
        bar.v += r.v;
        bar.dirty = true;
      }
    } catch (err) {
      logger.warn({ err: (err as Error).message }, 'Mum birleştirme okuması başarısız');
    } finally {
      bar.merged = true;
    }
  }

  async flush() {
    if (this.flushing) return;
    this.flushing = true;
    try {
      for (const base of BASES) {
        const out: LiveBar[] = [];
        for (const [id, rec] of this.bars) {
          const b = rec[base];
          if (b && b.dirty && b.merged) { out.push({ symbolId: id, t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }); b.dirty = false; }
        }
        if (out.length) await upsertBarsLive(base, out);
      }
    } catch (err) {
      logger.error({ err: (err as Error).message }, 'Mum yazımı başarısız');
    } finally {
      this.flushing = false;
    }
  }

  forget(id: number) { this.bars.delete(id); this.prevClose.delete(id); }
}
