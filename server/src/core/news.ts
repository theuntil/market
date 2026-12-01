import { XMLParser } from 'fast-xml-parser';
import { createHash } from 'node:crypto';
import { BROWSER_HEADERS, fetchJson, httpFetch } from './net';
import { getPath, renderTpl, toMs, type TimeUnit } from './providers/generic';
import type { FieldDef } from './providers/types';

/** Haber kaynakları: RSS, Yahoo, GDELT, Finnhub, Marketaux, NewsAPI, Alpha Vantage, istfin (KAP), özel JSON API. */
export interface NewsItem {
  externalId: string;
  title: string;
  summary?: string;
  url?: string;
  image?: string;
  author?: string;
  publishedAt: number;
  tickers: string[];
  categories?: string[];
  language?: string;
}

export interface NewsSourceTemplate {
  kind: string;
  name: string;
  description: string;
  keyless: boolean;
  credentialFields: FieldDef[];
  configFields: FieldDef[];
  defaultPollSeconds: number;
}

export interface NewsCtx { config: Record<string, any>; credentials: Record<string, string>; yahooSymbols?: string[] }

const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', textNodeName: '#text' });
const text = (v: any): string => (v == null ? '' : typeof v === 'string' ? v : typeof v === 'object' ? String(v['#text'] ?? '') : String(v));
/** Düz metin: önce HTML varlıkları çözülür, sonra etiketler silinir (çözülen etiket de temizlensin diye). */
export function cleanText(s: string) {
  const decoded = s
    .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d{1,6});/g, (_m, n) => { const c = Number(n); return c > 31 && c < 0x10ffff ? String.fromCodePoint(c) : ' '; })
    .replace(/&amp;/g, '&');
  // Etiketler ve kapanmamış etiket başlangıçları silinir; "5 < 6" gibi metinler korunur
  return decoded.replace(/<\/?[a-z!?][^>]*>/gi, ' ').replace(/<(?=[a-z!?/])/gi, ' ').replace(/\s+/g, ' ').trim();
}
const strip = cleanText;

/** Yalnızca http(s) adresleri kabul edilir (javascript: vb. haber bağlantıları sitelerinize ulaşmaz). */
export function httpUrl(u: string | null | undefined): string | null {
  if (!u) return null;
  try {
    const x = new URL(String(u).trim());
    return x.protocol === 'http:' || x.protocol === 'https:' ? x.toString().slice(0, 2000) : null;
  } catch { return null; }
}
const hash = (s: string) => createHash('sha1').update(s).digest('hex');

export function parseFeed(body: string): NewsItem[] {
  const doc = xml.parse(body);
  const out: NewsItem[] = [];
  const channel = doc?.rss?.channel ?? doc?.['rdf:RDF'];
  const items = channel?.item ?? doc?.['rdf:RDF']?.item;
  if (items) {
    for (const it of Array.isArray(items) ? items : [items]) {
      const link = text(it.link);
      const guid = text(it.guid) || link || text(it.title);
      const img = it['media:content']?.['@url'] ?? it['media:thumbnail']?.['@url'] ?? it.enclosure?.['@url'];
      const pub = Date.parse(text(it.pubDate) || text(it['dc:date']));
      out.push({
        externalId: hash(guid),
        title: strip(text(it.title)).slice(0, 500),
        summary: strip(text(it.description)).slice(0, 1500) || undefined,
        url: link || undefined,
        image: typeof img === 'string' ? img : undefined,
        author: text(it.author) || text(it['dc:creator']) || undefined,
        publishedAt: Number.isFinite(pub) ? pub : Date.now(),
        tickers: [],
        categories: (Array.isArray(it.category) ? it.category : it.category ? [it.category] : []).map(text).filter(Boolean).slice(0, 10),
      });
    }
    return out;
  }
  const entries = doc?.feed?.entry;
  if (entries) {
    for (const e of Array.isArray(entries) ? entries : [entries]) {
      const links = Array.isArray(e.link) ? e.link : [e.link];
      const href = links.find((l: any) => !l?.['@rel'] || l['@rel'] === 'alternate')?.['@href'] ?? links[0]?.['@href'];
      const pub = Date.parse(text(e.published) || text(e.updated));
      out.push({
        externalId: hash(text(e.id) || href || text(e.title)),
        title: strip(text(e.title)).slice(0, 500),
        summary: strip(text(e.summary) || text(e.content)).slice(0, 1500) || undefined,
        url: href,
        author: text(e.author?.name) || undefined,
        publishedAt: Number.isFinite(pub) ? pub : Date.now(),
        tickers: [],
      });
    }
  }
  return out;
}

const key = (label = 'API anahtarı'): FieldDef => ({ key: 'apiKey', label, type: 'secret', required: true });

export const NEWS_TEMPLATES: NewsSourceTemplate[] = [
  { kind: 'rss', name: 'RSS / Atom akışı', description: 'Herhangi bir haber sitesinin RSS veya Atom akışı.', keyless: true, credentialFields: [], configFields: [{ key: 'url', label: 'Akış adresi', type: 'url', required: true, placeholder: 'https://site.com/rss' }], defaultPollSeconds: 600 },
  {
    kind: 'yahoo', name: 'Yahoo Finance haberleri', description: 'Yahoo\'nun sembol bazlı haber akışları. Yahoo kaynağı eşlenmiş paritelerin haberleri otomatik alınır.', keyless: true, credentialFields: [],
    configFields: [
      { key: 'symbols', label: 'Yahoo sembolleri', type: 'text', placeholder: 'AAPL, THYAO.IS (boş: eşlenmiş paritelerden ilk 40)' },
      { key: 'region', label: 'Bölge', type: 'text', default: 'US' },
      { key: 'lang', label: 'Dil', type: 'text', default: 'en-US' },
    ],
    defaultPollSeconds: 900,
  },
  {
    kind: 'gdelt', name: 'GDELT', description: 'Dünya genelinde haber taraması; ücretsiz, anahtarsız. Türkçe kaynaklar dahil.', keyless: true, credentialFields: [],
    configFields: [{ key: 'query', label: 'Arama', type: 'text', default: '(borsa OR dolar OR altın OR enflasyon) sourcelang:turkish', required: true }, { key: 'max', label: 'En fazla haber', type: 'number', default: 50 }],
    defaultPollSeconds: 900,
  },
  { kind: 'finnhub', name: 'Finnhub haberleri', description: 'Genel piyasa, forex ve kripto haberleri.', keyless: false, credentialFields: [key()], configFields: [{ key: 'category', label: 'Kategori', type: 'select', default: 'general', options: [{ value: 'general', label: 'Genel' }, { value: 'forex', label: 'Forex' }, { value: 'crypto', label: 'Kripto' }, { value: 'merger', label: 'Birleşmeler' }] }], defaultPollSeconds: 600 },
  { kind: 'marketaux', name: 'Marketaux', description: 'Sembol eşlemeli finans haberleri; ücretsiz plan mevcut.', keyless: false, credentialFields: [key('API token')], configFields: [{ key: 'language', label: 'Dil', type: 'text', default: 'tr,en' }, { key: 'countries', label: 'Ülkeler', type: 'text', default: 'tr,us' }], defaultPollSeconds: 900 },
  { kind: 'newsapi', name: 'NewsAPI', description: 'Binlerce kaynaktan arama. Ücretsiz plan yalnızca geliştirme içindir.', keyless: false, credentialFields: [key()], configFields: [{ key: 'q', label: 'Arama', type: 'text', default: 'borsa OR ekonomi', required: true }, { key: 'language', label: 'Dil', type: 'text', default: 'tr' }], defaultPollSeconds: 1800 },
  { kind: 'alphavantage', name: 'Alpha Vantage haber & duygu', description: 'Sembol bazlı haber ve duygu analizi.', keyless: false, credentialFields: [key()], configFields: [{ key: 'tickers', label: 'Semboller', type: 'text', placeholder: 'AAPL,CRYPTO:BTC,FOREX:USD' }, { key: 'topics', label: 'Konular', type: 'text', placeholder: 'financial_markets' }], defaultPollSeconds: 3600 },
  { kind: 'istfin', name: 'istfin KAP bildirimleri', description: 'Borsa İstanbul KAP bildirimleri ve şirket haberleri.', keyless: false, credentialFields: [key()], configFields: [{ key: 'types', label: 'Türler', type: 'text', placeholder: 'boş: hepsi' }], defaultPollSeconds: 300 },
  {
    kind: 'json', name: 'Özel haber API (JSON)', description: 'Kendi haber API\'nizi veya herhangi bir JSON servisi alan eşlemesiyle bağlayın.', keyless: false,
    credentialFields: [{ key: 'apiKey', label: 'API anahtarı', type: 'secret', help: 'Adres/başlıklarda {cred.apiKey}' }],
    configFields: [
      { key: 'url', label: 'Adres', type: 'url', required: true, placeholder: 'https://haber.site.com/api/latest?key={cred.apiKey}' },
      { key: 'headers', label: 'Başlıklar (JSON)', type: 'textarea', placeholder: '{"Authorization":"Bearer {cred.apiKey}"}' },
      { key: 'list', label: 'Liste yolu', type: 'text', default: 'data' },
      { key: 'id', label: 'Kimlik alanı', type: 'text', default: 'id' },
      { key: 'title', label: 'Başlık alanı', type: 'text', default: 'title' },
      { key: 'summary', label: 'Özet alanı', type: 'text', default: 'summary' },
      { key: 'link', label: 'Bağlantı alanı', type: 'text', default: 'url' },
      { key: 'image', label: 'Görsel alanı', type: 'text', default: 'image' },
      { key: 'date', label: 'Tarih alanı', type: 'text', default: 'publishedAt' },
      { key: 'dateUnit', label: 'Tarih biçimi', type: 'select', default: 'iso', options: [{ value: 'iso', label: 'ISO metin' }, { value: 's', label: 'Unix saniye' }, { value: 'ms', label: 'Unix milisaniye' }] },
      { key: 'symbols', label: 'Sembol listesi alanı', type: 'text', default: 'symbols' },
    ],
    defaultPollSeconds: 300,
  },
  { kind: 'push', name: 'Gönderilen haberler (push)', description: 'Haber API\'niz haberleri bize gönderir: POST /v1/ingest/news (Bearer belirteç).', keyless: false, credentialFields: [{ key: 'token', label: 'Gönderim belirteci', type: 'secret', required: true }], configFields: [], defaultPollSeconds: 0 },
];

export function getNewsTemplate(kind: string) { return NEWS_TEMPLATES.find((t) => t.kind === kind); }

const gdeltTime = (s: string) => { const m = s.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : Date.parse(s); };

export async function fetchNews(kind: string, ctx: NewsCtx): Promise<NewsItem[]> {
  const c = ctx.config;
  const k = ctx.credentials.apiKey;
  switch (kind) {
    case 'rss': {
      if (!c.url) throw new Error('Akış adresi girilmemiş');
      const res = await httpFetch(String(c.url), { guard: true, headers: { ...BROWSER_HEADERS, accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml' }, timeoutMs: 20_000, maxBytes: 5 * 1024 * 1024 });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return parseFeed(res.text());
    }
    case 'yahoo': {
      const explicit = String(c.symbols ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      const symbols = (explicit.length ? explicit : ctx.yahooSymbols ?? []).slice(0, 40);
      const out: NewsItem[] = [];
      for (const s of symbols) {
        try {
          const res = await httpFetch(`https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(s)}&region=${encodeURIComponent(c.region || 'US')}&lang=${encodeURIComponent(c.lang || 'en-US')}`, { headers: BROWSER_HEADERS, timeoutMs: 15_000 });
          if (!res.ok) continue;
          for (const it of parseFeed(res.text())) out.push({ ...it, tickers: [s] });
        } catch { /* tek sembol hatası diğerlerini durdurmaz */ }
      }
      return out;
    }
    case 'gdelt': {
      const data = await fetchJson<any>(`https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(c.query || 'borsa')}&mode=artlist&format=json&maxrecords=${Math.min(250, Number(c.max) || 50)}&sort=datedesc`, { timeoutMs: 25_000 });
      return (data?.articles ?? []).map((a: any) => ({ externalId: hash(a.url), title: strip(a.title ?? ''), url: a.url, image: a.socialimage || undefined, author: a.domain, publishedAt: gdeltTime(a.seendate ?? ''), tickers: [], language: a.language }));
    }
    case 'finnhub': {
      const data = await fetchJson<any[]>(`https://finnhub.io/api/v1/news?category=${encodeURIComponent(c.category || 'general')}&token=${encodeURIComponent(k)}`);
      return (data ?? []).map((a) => ({ externalId: String(a.id ?? hash(a.url)), title: a.headline, summary: a.summary, url: a.url, image: a.image || undefined, author: a.source, publishedAt: (a.datetime ?? 0) * 1000, tickers: String(a.related ?? '').split(',').filter(Boolean) }));
    }
    case 'marketaux': {
      const data = await fetchJson<any>(`https://api.marketaux.com/v1/news/all?api_token=${encodeURIComponent(k)}&language=${encodeURIComponent(c.language || 'tr,en')}&countries=${encodeURIComponent(c.countries || 'tr,us')}&limit=50`);
      return (data?.data ?? []).map((a: any) => ({ externalId: a.uuid, title: a.title, summary: a.description || a.snippet, url: a.url, image: a.image_url || undefined, author: a.source, publishedAt: Date.parse(a.published_at), tickers: (a.entities ?? []).map((e: any) => e.symbol).filter(Boolean), language: a.language }));
    }
    case 'newsapi': {
      const data = await fetchJson<any>(`https://newsapi.org/v2/everything?q=${encodeURIComponent(c.q || 'borsa')}&language=${encodeURIComponent(c.language || 'tr')}&sortBy=publishedAt&pageSize=50`, { headers: { 'X-Api-Key': k } });
      return (data?.articles ?? []).map((a: any) => ({ externalId: hash(a.url), title: a.title, summary: a.description, url: a.url, image: a.urlToImage || undefined, author: a.source?.name || a.author, publishedAt: Date.parse(a.publishedAt), tickers: [] }));
    }
    case 'alphavantage': {
      const q = [c.tickers ? `&tickers=${encodeURIComponent(c.tickers)}` : '', c.topics ? `&topics=${encodeURIComponent(c.topics)}` : ''].join('');
      const data = await fetchJson<any>(`https://www.alphavantage.co/query?function=NEWS_SENTIMENT&limit=50${q}&apikey=${encodeURIComponent(k)}`);
      const t = (s: string) => { const m = s.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : Date.now(); };
      return (data?.feed ?? []).map((a: any) => ({ externalId: hash(a.url), title: a.title, summary: a.summary, url: a.url, image: a.banner_image || undefined, author: a.source, publishedAt: t(a.time_published ?? ''), tickers: (a.ticker_sentiment ?? []).map((x: any) => x.ticker) }));
    }
    case 'istfin': {
      const data = await fetchJson<any>(`https://api.istfin.com/v1/news?limit=50${c.types ? `&types=${encodeURIComponent(c.types)}` : ''}`, { headers: { Authorization: `Bearer ${k}` } });
      return (data?.data ?? []).map((a: any) => ({ externalId: String(a.id), title: a.title, summary: a.summary ?? undefined, url: a.url ?? undefined, publishedAt: Date.parse(a.publishedAt), tickers: a.symbols ?? [], categories: a.type ? [a.type] : [] }));
    }
    case 'json': {
      if (!c.url) throw new Error('Adres girilmemiş');
      const vars: Record<string, string> = {};
      for (const [kk, v] of Object.entries(ctx.credentials)) vars[`cred.${kk}`] = v;
      let headers: Record<string, string> = {};
      if (c.headers) {
        try { headers = Object.fromEntries(Object.entries<string>(JSON.parse(c.headers)).map(([hk, hv]) => [hk, renderTpl(String(hv), vars, false)])); } catch { throw new Error('Başlıklar geçerli JSON değil'); }
      }
      const data = await fetchJson<any>(renderTpl(String(c.url), vars, true), { guard: true, headers, timeoutMs: 20_000 });
      const list = getPath(data, c.list || '');
      return (Array.isArray(list) ? list : []).map((a: any) => {
        const id = String(getPath(a, c.id || 'id') ?? getPath(a, c.link || 'url') ?? '');
        const syms = getPath(a, c.symbols || 'symbols');
        return {
          externalId: id ? hash(id) : hash(JSON.stringify(a).slice(0, 500)),
          title: strip(String(getPath(a, c.title || 'title') ?? '')),
          summary: strip(String(getPath(a, c.summary || 'summary') ?? '')) || undefined,
          url: getPath(a, c.link || 'url') ?? undefined,
          image: getPath(a, c.image || 'image') ?? undefined,
          publishedAt: toMs(getPath(a, c.date || 'publishedAt'), (c.dateUnit || 'iso') as TimeUnit),
          tickers: Array.isArray(syms) ? syms.map(String) : typeof syms === 'string' ? syms.split(',').map((s) => s.trim()) : [],
        };
      }).filter((x: NewsItem) => x.title);
    }
    default:
      return [];
  }
}

/** Metin içinde sembol eşleştirici: kodlar ve anahtar kelimeler (Türkçe büyük/küçük harf duyarlı). */
export class SymbolMatcher {
  private terms = new Map<string, number[]>();
  private maxWords = 1;
  constructor(symbols: { id: number; code: string; keywords: string[] }[]) {
    for (const s of symbols) {
      const list = new Set<string>();
      if (s.code.length >= 4 && /[A-Z]/.test(s.code)) list.add(s.code);
      for (const k of s.keywords) if (k.trim().length >= 2) list.add(k.trim());
      for (const t of list) {
        const norm = SymbolMatcher.norm(t);
        this.maxWords = Math.max(this.maxWords, norm.split(' ').length);
        if (!this.terms.has(norm)) this.terms.set(norm, []);
        this.terms.get(norm)!.push(s.id);
      }
    }
  }
  static norm(s: string) { return s.toLocaleLowerCase('tr-TR').replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); }
  match(textIn: string): number[] {
    const words = SymbolMatcher.norm(textIn).split(' ').filter(Boolean);
    const found = new Set<number>();
    for (let i = 0; i < words.length; i++) {
      let phrase = '';
      for (let n = 0; n < this.maxWords && i + n < words.length; n++) {
        phrase = n ? `${phrase} ${words[i + n]}` : words[i];
        const ids = this.terms.get(phrase);
        if (ids) ids.forEach((id) => found.add(id));
      }
    }
    return [...found];
  }
}
