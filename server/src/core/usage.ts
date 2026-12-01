/** İstek gecikme histogramı kova sınırları (ms). */
export const LAT_BUCKETS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, Infinity];

export function bucketIndex(ms: number): number {
  for (let i = 0; i < LAT_BUCKETS.length; i++) if (ms <= LAT_BUCKETS[i]) return i;
  return LAT_BUCKETS.length - 1;
}

/** Histogramdan yaklaşık yüzdelik (kova üst sınırı). */
export function percentile(hist: number[], q: number): number | null {
  const total = hist.reduce((a, b) => a + (b || 0), 0);
  if (!total) return null;
  const target = total * q;
  let acc = 0;
  for (let i = 0; i < hist.length; i++) {
    acc += hist[i] || 0;
    if (acc >= target) return Number.isFinite(LAT_BUCKETS[i]) ? LAT_BUCKETS[i] : 10000;
  }
  return 10000;
}

export const ANON_PROJECT = '00000000-0000-0000-0000-000000000000';
