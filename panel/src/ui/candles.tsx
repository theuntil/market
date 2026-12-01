import { useEffect, useRef } from 'react';
import { createChart, CandlestickSeries, HistogramSeries, ColorType, CrosshairMode, type IChartApi, type UTCTimestamp } from 'lightweight-charts';
import { useIsDark } from '../lib/session';

export interface Bar { t: number; o: number; h: number; l: number; c: number; v: number }

function css(name: string) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }

/** Mum grafiği (TradingView Lightweight Charts, Apache-2.0; atıf logosu açık). */
export function CandleChart({ bars, height = 340, precision = 2 }: { bars: Bar[]; height?: number; precision?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const dark = useIsDark();
  useEffect(() => {
    if (!ref.current) return;
    const up = css('--up'), down = css('--down');
    const chart = createChart(ref.current, {
      height,
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: css('--ink-3') || '#888', fontFamily: 'Manrope Variable, system-ui, sans-serif', fontSize: 11 },
      grid: { vertLines: { color: css('--grid') }, horzLines: { color: css('--grid') } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.08, bottom: 0.22 } },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false },
      crosshair: { mode: CrosshairMode.Normal },
      localization: { locale: 'tr-TR', priceFormatter: (p: number) => p.toLocaleString('tr-TR', { minimumFractionDigits: precision, maximumFractionDigits: precision }) },
    });
    const s = chart.addSeries(CandlestickSeries, { upColor: up, downColor: down, wickUpColor: up, wickDownColor: down, borderVisible: false, priceFormat: { type: 'price', precision, minMove: 1 / 10 ** precision } });
    const vol = chart.addSeries(HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, color: css('--line-strong') });
    chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    s.setData(bars.map((b) => ({ time: Math.floor(b.t / 1000) as UTCTimestamp, open: b.o, high: b.h, low: b.l, close: b.c })));
    const hasVol = bars.some((b) => b.v > 0);
    if (hasVol) vol.setData(bars.map((b) => ({ time: Math.floor(b.t / 1000) as UTCTimestamp, value: b.v, color: b.c >= b.o ? css('--up-soft') : css('--down-soft') })));
    chart.timeScale().fitContent();
    chartRef.current = chart;
    return () => { chart.remove(); chartRef.current = null; };
  }, [bars, height, dark, precision]);
  return <div ref={ref} style={{ height }} className="w-full" />;
}
