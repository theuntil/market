import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { lastBarBefore, queryCandles } from '../core/candles';
import { udfSessionInfo } from '../core/markets';
import { newsEvents } from '../core/news-timeline';
import { parseResolution, parseSession, UDF_RESOLUTIONS } from '../core/time';
import { state, type SymbolMeta } from './state';
import { ApiError, authenticate } from './auth';

/**
 * TradingView Charting Library / Advanced Charts "UDF" veri akışı uyumluluğu.
 * Datafeed adresi: https://api.alanadiniz.com/udf/k/<herkese_açık_anahtar>
 */
const TYPE_NAMES: Record<string, string> = { crypto: 'crypto', forex: 'forex', metal: 'commodity', commodity: 'commodity', stock: 'stock', bist: 'stock', index: 'index', etf: 'fund', fund: 'fund', bond: 'bond', futures: 'futures', macro: 'economic', other: 'other' };

/** "12345@09:30-16:00" → "0930-1600:23456" (TradingView: 1=Pazar ... 7=Cumartesi) */
export function toUdfSession(spec: string): string {
  const segs = parseSession(spec);
  if (segs === 'always') return '24x7';
  return segs.map((s) => {
    const hhmm = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}${String(m % 60).padStart(2, '0')}`;
    const days = [...s.days].sort().map((d) => (d % 7) + 1).join('');
    const to = s.to >= 1440 ? '0000' : hhmm(s.to);
    return `${hhmm(s.from)}-${to}:${days}`;
  }).join('|');
}

function symInfo(s: SymbolMeta) {
  // Piyasa takviminden seans, tatil (session_holidays) ve erken kapanış (corrections) bilgisi
  const ses = s.mkt.kind === 'custom' ? { session: toUdfSession(s.session), timezone: s.timezone || 'Etc/UTC', session_holidays: '', corrections: '' } : udfSessionInfo(s.mkt);
  return {
    name: s.code, ticker: s.code, description: s.name, type: TYPE_NAMES[s.asset_class] ?? 'other', session: ses.session, exchange: s.exchange || 'MC',
    session_holidays: ses.session_holidays || undefined, corrections: ses.corrections || undefined,
    listed_exchange: s.exchange || 'MC', timezone: ses.timezone, format: 'price', minmov: 1, pricescale: 10 ** Math.min(10, s.price_precision),
    has_intraday: true, has_seconds: false, has_daily: true, has_weekly_and_monthly: true, intraday_multipliers: ['1', '3', '5', '15', '30', '45', '60', '120', '180', '240'],
    supported_resolutions: UDF_RESOLUTIONS, volume_precision: s.volume_precision, data_status: 'streaming', currency_code: s.currency || undefined,
    logo_urls: s.logo_light ? [s.logo_light] : undefined,
  };
}

async function auth(req: FastifyRequest, reply: FastifyReply) {
  const key = await authenticate(req, reply, 'udf');
  if (key.type === 'public') reply.header('access-control-allow-origin', (req.headers.origin as string) ?? '*');
  return key;
}

export default async function udfRoutes(app: FastifyInstance) {
  for (const prefix of ['/udf', '/udf/k/:key']) {
    app.get(`${prefix}/config`, async (req, reply) => {
      await auth(req, reply);
      const exchanges = [...new Set([...state.symbols.values()].map((s) => s.exchange).filter(Boolean))].sort();
      return {
        supported_resolutions: UDF_RESOLUTIONS, supports_group_request: false, supports_marks: true, supports_search: true, supports_timescale_marks: true, supports_time: true,
        exchanges: [{ value: '', name: 'Tümü', desc: '' }, ...exchanges.map((e) => ({ value: e, name: e, desc: e }))],
        symbols_types: [{ name: 'Tümü', value: '' }, ...state.classes.map((c) => ({ name: c.name, value: c.id }))],
      };
    });

    app.get(`${prefix}/time`, async (req, reply) => {
      await auth(req, reply);
      reply.type('text/plain');
      return String(Math.floor(Date.now() / 1000));
    });

    app.get(`${prefix}/symbols`, async (req, reply) => {
      const key = await auth(req, reply);
      const code = String((req.query as any).symbol ?? '').split(':').pop()!.toUpperCase();
      const s = state.symbols.get(code);
      if (!state.symbolVisible(s, key)) return { s: 'error', errmsg: 'Parite bulunamadı' };
      return symInfo(s);
    });

    app.get(`${prefix}/search`, async (req, reply) => {
      const key = await auth(req, reply);
      const q = req.query as any;
      const term = String(q.query ?? '').toLocaleUpperCase('tr-TR');
      const limit = Math.min(100, Number(q.limit) || 30);
      return [...state.symbols.values()]
        .filter((s) => state.symbolVisible(s, key) && (!q.type || s.asset_class === q.type) && (!q.exchange || s.exchange === q.exchange) && (!term || s.code.includes(term) || s.name.toLocaleUpperCase('tr-TR').includes(term)))
        .slice(0, limit)
        .map((s) => ({ symbol: s.code, full_name: s.code, description: s.name, exchange: s.exchange || 'MC', ticker: s.code, type: TYPE_NAMES[s.asset_class] ?? 'other' }));
    });

    // Haber işaretleri: grafikte mumun üstünde (marks) ve zaman ekseninde (timescale_marks)
    const markArgs = async (req: FastifyRequest, reply: FastifyReply) => {
      const key = await auth(req, reply);
      const q = req.query as any;
      const code = String(q.symbol ?? '').split(':').pop()!.toUpperCase();
      const s = state.symbols.get(code);
      if (!state.symbolVisible(s, key) || !key.scopes.includes('news')) return null;
      const res = parseResolution(String(q.resolution ?? 'D')) ?? parseResolution('1d')!;
      const to = (Number(q.to) || Math.floor(Date.now() / 1000)) * 1000;
      const from = Math.max(to - 3660 * 86_400_000, (Number(q.from) || 0) * 1000);
      return { s, res, events: await newsEvents(s.id, res, from, to, s.timezone, { primary: true, limit: 1000, perBucket: 8 }) };
    };
    const esc = (t: string) => t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
    const hhmm = (ms: number, tz: string) => new Date(ms).toLocaleString('tr-TR', { timeZone: tz, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

    app.get(`${prefix}/marks`, async (req, reply) => {
      const a = await markArgs(req, reply);
      if (!a) return [];
      return a.events.map((e) => ({
        id: `n${e.t}`, time: Math.floor(e.t / 1000), color: { border: '#1E5EFF', background: '#2F6BFF' }, label: e.count > 9 ? '+' : String(e.count),
        labelFontColor: '#FFFFFF', minSize: 18,
        text: e.items.map((it) => `<b>${esc(it.source)}</b> · ${esc(hhmm(it.publishedAt, a.s.timezone))}<br>${esc(it.title)}`).join('<br><br>') + (e.count > e.items.length ? `<br><br>+${e.count - e.items.length} haber daha` : ''),
      }));
    });

    app.get(`${prefix}/timescale_marks`, async (req, reply) => {
      const a = await markArgs(req, reply);
      if (!a) return [];
      return a.events.map((e) => ({
        id: `t${e.t}`, time: Math.floor(e.t / 1000), color: '#2F6BFF', label: 'H', shape: 'circle',
        tooltip: [...e.items.map((it) => `${it.source} · ${hhmm(it.publishedAt, a.s.timezone)} — ${it.title}`), ...(e.count > e.items.length ? [`+${e.count - e.items.length} haber daha`] : [])],
      }));
    });

    app.get(`${prefix}/history`, async (req, reply) => {
      const key = await auth(req, reply);
      const q = req.query as any;
      const code = String(q.symbol ?? '').split(':').pop()!.toUpperCase();
      const s = state.symbols.get(code);
      if (!state.symbolVisible(s, key)) return { s: 'error', errmsg: 'Parite bulunamadı' };
      const res = parseResolution(String(q.resolution ?? 'D'));
      if (!res) throw new ApiError(400, 'BAD_RESOLUTION', 'Geçersiz çözünürlük');
      const to = Number(q.to) * 1000 || Date.now();
      const countback = Number(q.countback) || 0;
      const from = countback ? null : Number(q.from) * 1000 || null;
      const limit = Math.min(state.api.maxCandles, countback || 5000);
      const bars = await queryCandles(s.id, res, from, to, limit, s.timezone);
      if (!bars.length) {
        // TradingView: aralıkta veri yoksa (kapalı piyasa, tatil) en yakın eski mumun zamanı bildirilir, grafik oraya kayar
        const prev = await lastBarBefore(s.id, res.base, from ?? to);
        return prev != null ? { s: 'no_data', nextTime: Math.floor(prev / 1000) } : { s: 'no_data' };
      }
      return {
        s: 'ok',
        t: bars.map((b) => Math.floor(b.t / 1000)), o: bars.map((b) => b.o), h: bars.map((b) => b.h), l: bars.map((b) => b.l), c: bars.map((b) => b.c), v: bars.map((b) => b.v),
      };
    });
  }
}
