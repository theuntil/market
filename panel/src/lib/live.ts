import { useEffect, useRef, useState } from 'react';

/** Veri motorunun yayınladığı canlı fiyat. */
export interface LiveQuote {
  s: string; p: number; b?: number | null; a?: number | null; t: number;
  o?: number | null; h?: number | null; l?: number | null; v?: number | null;
  pc?: number | null; ch?: number | null; chp?: number | null; src?: string | null;
}

/**
 * Canlı fiyatlar (Server-Sent Events): verilen paritelerin fiyatı değiştikçe güncellenir.
 * Bağlantı koparsa tarayıcı kendiliğinden yeniden bağlanır; sekme gizliyken akış duraklatılır.
 */
/** Pariteyle eşleşen yeni haber (grafik işaretleri için) */
export interface LiveNews { id: number; title: string; url: string | null; image: string | null; source: string; publishedAt: number; symbols: string[] }

export function useLiveQuotes(codes: string[], onNews?: (n: LiveNews) => void): Record<string, LiveQuote> {
  const newsRef = useRef(onNews);
  newsRef.current = onNews;
  const wantNews = !!onNews;
  const key = [...new Set(codes.filter(Boolean).map((c) => c.toUpperCase()))].sort().slice(0, 100).join(',');
  const [quotes, setQuotes] = useState<Record<string, LiveQuote>>({});
  const buf = useRef<Record<string, LiveQuote>>({});
  const frame = useRef<number | null>(null);
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || document.visibilityState !== 'hidden');

  useEffect(() => {
    const on = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);

  useEffect(() => {
    if (!key || !visible || typeof EventSource === 'undefined') return;
    const es = new EventSource(`/api/live?codes=${encodeURIComponent(key)}${wantNews ? '&news=1' : ''}`);
    if (wantNews) es.addEventListener('news', (e) => {
      try { const n = JSON.parse((e as MessageEvent).data) as LiveNews; if (n?.id && n.title) newsRef.current?.(n); } catch { /* yok say */ }
    });
    es.onmessage = (e) => {
      try {
        const q = JSON.parse(e.data) as LiveQuote;
        if (!q?.s || !(q.p > 0)) return;
        buf.current[q.s] = q;
        // Aynı karede gelen güncellemeler tek seferde çizilir
        if (frame.current == null) {
          frame.current = requestAnimationFrame(() => {
            frame.current = null;
            const next = buf.current;
            buf.current = {};
            setQuotes((prev) => ({ ...prev, ...next }));
          });
        }
      } catch { /* yok say */ }
    };
    return () => {
      es.close();
      if (frame.current != null) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, [key, visible, wantNews]);

  return quotes;
}

/** Sunucudan gelen anlık görüntü ile canlı güncellemeyi birleştirir (daha yeni olan kazanır). */
export function freshest<T extends { t?: number | null } | null | undefined>(snapshot: T, live: LiveQuote | undefined): T | LiveQuote | undefined {
  if (!live) return snapshot ?? undefined;
  if (!snapshot || !snapshot.t || live.t >= snapshot.t) return live;
  return snapshot;
}
