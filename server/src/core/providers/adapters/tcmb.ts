import { XMLParser } from 'fast-xml-parser';
import { BROWSER_HEADERS } from '../../net';
import { num, sleep } from '../http';
import type { Bar, CatalogItem, ProviderAdapter, ProviderTemplate, RawTick } from '../types';
import { ProviderError } from '../types';

const FIELDS = ['ForexBuying', 'ForexSelling', 'BanknoteBuying', 'BanknoteSelling'] as const;
const TCMB_CODES = ['USD', 'AUD', 'DKK', 'EUR', 'GBP', 'CHF', 'SEK', 'CAD', 'KWD', 'NOK', 'SAR', 'JPY', 'BGN', 'RON', 'RUB', 'CNY', 'PKR', 'QAR', 'KRW', 'AZN', 'AED', 'KZT', 'XDR'];
const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@' });

interface Rate { code: string; name: string; unit: number; values: Partial<Record<(typeof FIELDS)[number], number>> }

function parseBulletin(xml: string): { date: string; rates: Rate[] } {
  if (!xml.includes('Tarih_Date')) throw new ProviderError('TCMB bülteni okunamadı (tatil/hafta sonu olabilir)', 'not_found');
  const doc = parser.parse(xml);
  const root = doc.Tarih_Date;
  const list = Array.isArray(root.Currency) ? root.Currency : [root.Currency];
  const rates: Rate[] = list.map((c: any) => {
    const unit = num(c.Unit) || 1;
    const values: Rate['values'] = {};
    for (const f of FIELDS) {
      const v = num(c[f]);
      if (v > 0) values[f] = v / unit; // JPY tuzağı: 100 birim üzerinden yayımlanır
    }
    return { code: c['@CurrencyCode'] || c['@Kod'], name: c.Isim || c.CurrencyName, unit, values };
  });
  return { date: root['@Date'] as string, rates };
}

/** "11/27/2026" → 15:30 İstanbul (12:30 UTC) */
function bulletinTime(us: string): number {
  const [m, d, y] = us.split('/').map(Number);
  return Date.UTC(y, m - 1, d, 12, 30);
}

function splitSymbol(s: string): { code: string; field: (typeof FIELDS)[number] } {
  const [code, field] = s.toUpperCase().split(':');
  const f = (FIELDS.find((x) => x.toUpperCase() === field) ?? 'ForexSelling') as (typeof FIELDS)[number];
  return { code, field: f };
}

export const tcmbTemplate: ProviderTemplate = {
  kind: 'tcmb',
  name: 'TCMB Günlük Kurlar',
  description: 'Merkez Bankası günlük gösterge kurları (today.xml). Anahtarsız; iş günlerinde ~15:30\'da güncellenir. JPY 100 birim düzeltmesi otomatik.',
  website: 'https://www.tcmb.gov.tr',
  docsUrl: 'https://www.tcmb.gov.tr/kurlar/today.xml',
  categories: ['forex'],
  pricing: 'free',
  keyless: true,
  verified: true,
  color: '#C8102E',
  credentialFields: [],
  configFields: [
    { key: 'field', label: 'Varsayılan kur tipi', type: 'select', default: 'ForexSelling', options: [
      { value: 'ForexSelling', label: 'Döviz satış' }, { value: 'ForexBuying', label: 'Döviz alış' },
      { value: 'BanknoteSelling', label: 'Efektif satış' }, { value: 'BanknoteBuying', label: 'Efektif alış' },
    ] },
  ],
  defaults: { mode: 'fallback', pollSeconds: 900, rate: { perSecond: 2, perMinute: 60 } },
  capabilities: { quotes: true, stream: false, candles: ['1d'], search: true, catalog: true },
  maxHistoryDays: { '1d': 3650 },
  symbolHint: 'USD',
  symbolHelp: 'Para birimi kodu (karşılığı TL): USD, EUR, JPY. Kur tipi için USD:ForexBuying',
  autoMap: (s) => (s.assetClass === 'forex' && s.quote === 'TRY' && TCMB_CODES.includes(s.base) ? s.base : null),
  create(ctx): ProviderAdapter {
    const defField = (FIELDS as readonly string[]).includes(ctx.config.field) ? ctx.config.field : 'ForexSelling';
    const headers = { ...BROWSER_HEADERS, Accept: 'application/xml,text/xml' };
    async function bulletin(url: string) { return parseBulletin(await ctx.http.text(url, { headers })); }

    return {
      async fetchQuotes(symbols) {
        const b = await bulletin('https://www.tcmb.gov.tr/kurlar/today.xml');
        const t = bulletinTime(b.date);
        const out: RawTick[] = [];
        for (const s of symbols) {
          const { code, field } = s.includes(':') ? splitSymbol(s) : { code: s.toUpperCase(), field: defField as (typeof FIELDS)[number] };
          const r = b.rates.find((x) => x.code === code);
          const v = r?.values[field];
          if (v && v > 0) out.push({ s, p: v, b: r?.values.ForexBuying, a: r?.values.ForexSelling, t });
        }
        return out;
      },
      async fetchBars(symbol, res, fromMs, toMs) {
        if (res !== '1d') return [];
        const { code, field } = symbol.includes(':') ? splitSymbol(symbol) : { code: symbol.toUpperCase(), field: defField as (typeof FIELDS)[number] };
        const out: Bar[] = [];
        const start = Math.max(fromMs, toMs - 400 * 86400_000);
        for (let d = Math.floor(start / 86400_000) * 86400_000; d <= toMs; d += 86400_000) {
          const dt = new Date(d);
          const dow = dt.getUTCDay();
          if (dow === 0 || dow === 6) continue;
          const yyyy = dt.getUTCFullYear(), mm = String(dt.getUTCMonth() + 1).padStart(2, '0'), dd = String(dt.getUTCDate()).padStart(2, '0');
          try {
            const b = await bulletin(`https://www.tcmb.gov.tr/kurlar/${yyyy}${mm}/${dd}${mm}${yyyy}.xml`);
            const v = b.rates.find((x) => x.code === code)?.values[field];
            if (v) out.push({ t: d, o: v, h: v, l: v, c: v, v: 0 });
          } catch (e) {
            if ((e as ProviderError).code !== 'not_found') throw e;
          }
          await sleep(50);
        }
        return out;
      },
      async listSymbols(): Promise<CatalogItem[]> {
        const b = await bulletin('https://www.tcmb.gov.tr/kurlar/today.xml');
        return b.rates.filter((r) => r.code).map((r) => ({ symbol: r.code, name: `${r.name} / TL`, base: r.code, quote: 'TRY', assetClass: 'forex', exchange: 'TCMB', currency: 'TRY', precision: 4 }));
      },
      async search(q) {
        const Q = q.toUpperCase();
        return (await this.listSymbols!()).filter((x) => x.symbol.includes(Q) || (x.name ?? '').toUpperCase().includes(Q));
      },
    };
  },
};
