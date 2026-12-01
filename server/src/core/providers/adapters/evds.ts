import { BROWSER_HEADERS } from '../../net';
import { num, sleep } from '../http';
import type { Bar, CatalogItem, ProviderAdapter, ProviderTemplate, RawTick } from '../types';
import { ProviderError } from '../types';

/**
 * TCMB EVDS v3. Kurallar (proje dokümanından):
 * - Parametreler yol içinde, "?" yok: .../igmevdsms-dis/series=...&startDate=gg-aa-yyyy&...
 * - Anahtar "key" HTTP başlığında; tarayıcı benzeri başlıklar + aynı çerez oturumu.
 * - 200 OK ile HTML dönebilir → içerik türü kontrolü.
 * - Arşiv kodlar sessizce boş döner; "(Arşiv)" gruplar filtrelenir.
 * - Çağrı başına 1000 gözlem; aralık parçalanır. Başlangıç frekansın ilk günü olmalı.
 * - JSON alan adlarında nokta alt çizgi olur; değerler metin.
 */
function ddmmyyyy(ms: number) {
  const d = new Date(ms);
  return `${String(d.getUTCDate()).padStart(2, '0')}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${d.getUTCFullYear()}`;
}

/** EVDS tarih alanı: "04-09-2026" (günlük), "2026-9" (aylık), "2026-Q3" (çeyrek), "2026" (yıllık) */
export function parseEvdsDate(s: string): number | null {
  if (!s) return null;
  let m = s.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (m) return Date.UTC(+m[3], +m[2] - 1, +m[1]);
  m = s.match(/^(\d{4})-(\d{1,2})$/);
  if (m) return Date.UTC(+m[1], +m[2] - 1, 1);
  m = s.match(/^(\d{4})-Q([1-4])$/i);
  if (m) return Date.UTC(+m[1], (+m[2] - 1) * 3, 1);
  m = s.match(/^(\d{4})$/);
  if (m) return Date.UTC(+m[1], 0, 1);
  return null;
}

function pick(obj: any, ...keys: string[]) {
  for (const k of keys) {
    if (obj?.[k] !== undefined) return obj[k];
    const found = Object.keys(obj ?? {}).find((x) => x.toLowerCase() === k.toLowerCase());
    if (found) return obj[found];
  }
  return undefined;
}

export const evdsTemplate: ProviderTemplate = {
  kind: 'evds',
  name: 'TCMB EVDS',
  description: 'Merkez Bankası Elektronik Veri Dağıtım Sistemi (v3). Döviz, faiz, enflasyon ve binlerce makro seri. Ücretsiz API anahtarı gerekir.',
  website: 'https://evds3.tcmb.gov.tr',
  docsUrl: 'https://evds3.tcmb.gov.tr',
  categories: ['forex', 'macro', 'bond'],
  pricing: 'free',
  keyless: false,
  verified: true,
  color: '#0B4F9C',
  credentialFields: [{ key: 'apiKey', label: 'API anahtarı', type: 'secret', required: true, help: 'evds3.tcmb.gov.tr → Benim Sayfam → Profilim → API KEY KOPYALA' }],
  configFields: [
    { key: 'baseUrl', label: 'Taban adres', type: 'url', default: 'https://evds3.tcmb.gov.tr/igmevdsms-dis/' },
  ],
  defaults: { mode: 'fallback', pollSeconds: 3600, rate: { perSecond: 1, perMinute: 30 } },
  capabilities: { quotes: true, stream: false, candles: ['1d'], search: true, catalog: true },
  maxHistoryDays: { '1d': 36500 },
  symbolHint: 'TP.DK.USD.S.YTL',
  symbolHelp: 'EVDS seri kodu. Arşiv kodları (ör. TP.DK.USD.A) veri döndürmez; .YTL ekli güncel kodları kullanın.',
  autoMap: (s) => (s.assetClass === 'forex' && s.quote === 'TRY' && /^[A-Z]{3}$/.test(s.base) ? `TP.DK.${s.base}.S.YTL` : null),
  create(ctx): ProviderAdapter {
    const base = String(ctx.config.baseUrl || 'https://evds3.tcmb.gov.tr/igmevdsms-dis/').replace(/\/?$/, '/');
    let cookie = '';
    const key = ctx.credentials.apiKey;

    async function call(path: string): Promise<any> {
      if (!key) throw new ProviderError('EVDS API anahtarı girilmemiş', 'auth');
      const res = await ctx.http.request(base + path, {
        headers: {
          ...BROWSER_HEADERS,
          key,
          Accept: 'application/json, text/plain, */*',
          Referer: 'https://evds3.tcmb.gov.tr/',
          Origin: 'https://evds3.tcmb.gov.tr',
          ...(cookie ? { Cookie: cookie } : {}),
        },
      });
      const setCookie = res.headers.get('set-cookie');
      if (setCookie) cookie = setCookie.split(/,(?=[^;]+=)/).map((c) => c.split(';')[0]).join('; ');
      const text = res.text();
      if (/text\/html/i.test(res.contentType) || /^\s*</.test(text)) throw new ProviderError('EVDS JSON yerine HTML döndürdü (geçit koruması). Biraz sonra tekrar denenecek.', 'network');
      try { return JSON.parse(text); } catch { throw new ProviderError(`EVDS geçersiz yanıt: ${text.slice(0, 120)}`, 'parse'); }
    }

    async function series(code: string, fromMs: number, toMs: number) {
      const out: { t: number; v: number }[] = [];
      // 1000 gözlem sınırı: günlük seride ~3 yıllık parçalar
      const span = 3 * 365 * 86400_000;
      for (let start = fromMs; start <= toMs; start += span) {
        const end = Math.min(toMs, start + span - 86400_000);
        const data = await call(`series=${encodeURIComponent(code)}&startDate=${ddmmyyyy(start)}&endDate=${ddmmyyyy(end)}&type=json`);
        const field = code.replace(/\./g, '_');
        for (const it of data?.items ?? []) {
          const t = parseEvdsDate(String(pick(it, 'Tarih') ?? ''));
          const v = num(pick(it, field));
          if (t != null && Number.isFinite(v)) out.push({ t, v });
        }
        await sleep(200);
      }
      return out;
    }

    return {
      async fetchQuotes(symbols) {
        const out: RawTick[] = [];
        const to = Date.now();
        const from = to - 40 * 86400_000;
        for (const s of symbols) {
          try {
            const rows = await series(s, Date.UTC(new Date(from).getUTCFullYear(), new Date(from).getUTCMonth(), 1), to);
            const last = rows.at(-1);
            if (last) out.push({ s, p: last.v, t: last.t + 12.5 * 3600_000 });
            else ctx.log('warn', `${s}: son 40 günde veri yok (arşiv kod olabilir)`);
          } catch (e) { ctx.log('warn', `${s}: ${(e as Error).message}`); }
        }
        return out;
      },
      async fetchBars(symbol, res, fromMs, toMs) {
        if (res !== '1d') return [];
        const d = new Date(fromMs);
        const aligned = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); // ay başı: frekansın ilk günü kuralı
        const rows = await series(symbol, aligned, toMs);
        return rows.filter((r) => r.t >= aligned).map((r): Bar => ({ t: r.t, o: r.v, h: r.v, l: r.v, c: r.v, v: 0 }));
      },
      async search(q) {
        const Q = q.toLocaleUpperCase('tr-TR');
        if (/^TP\./i.test(q)) {
          const data = await call(`serieList/type=json&code=${encodeURIComponent(q)}`);
          return (Array.isArray(data) ? data : []).map((x: any) => ({ symbol: pick(x, 'SERIE_CODE'), name: pick(x, 'SERIE_NAME'), assetClass: 'macro', exchange: 'EVDS' }));
        }
        const groups = await this.listSymbols!();
        return groups.filter((g) => g.symbol.toUpperCase().includes(Q) || (g.name ?? '').toLocaleUpperCase('tr-TR').includes(Q)).slice(0, 50);
      },
      /** Katalog: veri grupları (arşiv olanlar hariç). Seri listesi için grup kodu ile arama yapılır. */
      async listSymbols(): Promise<CatalogItem[]> {
        const data = await call('datagroups/mode=0&type=json');
        return (Array.isArray(data) ? data : [])
          .filter((g: any) => !String(pick(g, 'DATAGROUP_NAME') ?? '').includes('(Arşiv)'))
          .map((g: any) => ({ symbol: String(pick(g, 'DATAGROUP_CODE')), name: String(pick(g, 'DATAGROUP_NAME') ?? ''), type: 'datagroup', assetClass: 'macro', exchange: 'EVDS' }));
      },
    };
  },
};
