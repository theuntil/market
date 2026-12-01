import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { get } from '../lib/api';
import { fmtBytes, fmtCompact, fmtNum } from '../lib/format';
import { Card, Logo, PageHeader, Segmented, Skeleton } from '../ui/core';
import { BarList, SplitBar, TimeChart } from '../ui/charts';
import { useProviders } from './symbols';

type Range = '1h' | '24h' | '7d' | '30d';

export default function Stats() {
  const [tab, setTab] = useState<'requests' | 'ingest' | 'storage'>('requests');
  const [range, setRange] = useState<Range>('24h');
  return (
    <>
      <PageHeader title="İstatistikler" subtitle="API kullanımı, veri akışı ve depolama." />
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Segmented tabs value={tab} onChange={setTab} options={[{ value: 'requests', label: 'API istekleri' }, { value: 'ingest', label: 'Veri akışı' }, { value: 'storage', label: 'Depolama' }]} />
        {tab !== 'storage' && <Segmented size="sm" value={range} onChange={setRange} options={[{ value: '1h', label: '1 sa' }, { value: '24h', label: '24 sa' }, { value: '7d', label: '7 gün' }, { value: '30d', label: '30 gün' }]} />}
      </div>
      {tab === 'requests' && <Requests range={range} />}
      {tab === 'ingest' && <Ingest range={range} />}
      {tab === 'storage' && <Storage />}
    </>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return <Card><div className="text-[13px] font-semibold text-ink-2">{label}</div><div className="mt-2 text-[24px] font-extrabold tabular tracking-[-0.02em]">{value}</div>{sub && <div className="mt-1 text-[12.5px] text-ink-3">{sub}</div>}</Card>;
}

function Requests({ range }: { range: Range }) {
  const q = useQuery({ queryKey: ['stats-req', range], queryFn: () => get('/api/stats/requests', { range }), refetchInterval: 30_000 });
  const d = q.data;
  if (!d) return <div className="grid gap-3"><Skeleton className="h-24" /><Skeleton className="h-72" /></div>;
  const errPct = d.totals.requests ? (d.totals.errors / d.totals.requests) * 100 : 0;
  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Tile label="Toplam istek" value={fmtCompact(d.totals.requests)} sub={d.range} />
        <Tile label="Hata oranı" value={`%${fmtNum(errPct, 2)}`} sub={`${fmtNum(d.totals.server)} sunucu hatası`} />
        <Tile label="p95 gecikme" value={d.totals.p95 != null ? `${d.totals.p95} ms` : '—'} sub={`p50 ${d.totals.p50 ?? '—'} ms · p99 ${d.totals.p99 ?? '—'} ms`} />
        <Tile label="Aktarılan veri" value={fmtBytes(d.totals.bytes)} />
      </div>
      <Card><h2 className="mb-3 text-[16px] font-bold">İstekler ve hatalar</h2><TimeChart data={d.series} series={[{ key: 'requests', label: 'İstek' }, { key: 'errors', label: '4xx/5xx', slot: 7 }]} height={240} /></Card>
      <Card><h2 className="mb-3 text-[16px] font-bold">Gecikme (p95, ms)</h2><TimeChart data={d.series} series={[{ key: 'p95', label: 'p95', slot: 6 }]} height={180} kind="line" /></Card>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card><h2 className="mb-4 text-[16px] font-bold">Projeler</h2><BarList items={d.projects.map((p: any) => ({ key: p.project_id, label: <span className="flex items-center gap-2">{!p.anonymous && <Logo name={p.name} light={p.logo_light} color={p.color} size={20} />}{p.name}</span>, value: p.requests, sub: p.errors ? `${fmtNum(p.errors)} hata` : undefined }))} /></Card>
        <Card><h2 className="mb-4 text-[16px] font-bold">Uç noktalar</h2><BarList slot={1} items={d.endpoints.map((e: any) => ({ key: e.endpoint, label: <span className="font-mono text-[12.5px]">{e.endpoint}</span>, value: e.requests, sub: e.p95 ? `p95 ${e.p95} ms` : undefined }))} /></Card>
      </div>
      <Card><h2 className="mb-4 text-[16px] font-bold">Yanıt kodları</h2><SplitBar parts={d.statuses.map((s: any) => ({ label: s.status, value: s.requests, color: s.status.startsWith('2') ? 'var(--up)' : s.status.startsWith('3') ? 'var(--s1)' : s.status.startsWith('4') ? 'var(--warn)' : 'var(--down)' }))} /></Card>
    </div>
  );
}

function Ingest({ range }: { range: Range }) {
  const q = useQuery({ queryKey: ['stats-ingest', range], queryFn: () => get('/api/stats/ingest', { range }), refetchInterval: 30_000 });
  const providers = useProviders();
  const d = q.data;
  const top = useMemo(() => (d?.providers ?? []).slice(0, 6), [d]);
  if (!d) return <div className="grid gap-3"><Skeleton className="h-24" /><Skeleton className="h-72" /></div>;
  const sum = (k: string) => d.series.reduce((a: number, s: any) => a + (s[k] ?? 0), 0);
  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Tile label="Gelen fiyat" value={fmtCompact(sum('ticks'))} sub={d.range} />
        <Tile label="Yayınlanan" value={fmtCompact(sum('published'))} sub="Aktif kaynaktan geçen" />
        <Tile label="Kaynak değişimi" value={fmtNum(sum('failovers'))} sub="Yedeğe geçiş ve dönüş" />
        <Tile label="Reddedilen" value={fmtNum(sum('rejected'))} sub="Şüpheli sıçrama" />
      </div>
      <Card><h2 className="mb-3 text-[16px] font-bold">Fiyat akışı</h2><TimeChart data={d.series} series={[{ key: 'ticks', label: 'Gelen' }, { key: 'published', label: 'Yayınlanan', slot: 2 }]} height={240} kind="line" /></Card>
      <Card><h2 className="mb-3 text-[16px] font-bold">Sağlayıcılara göre</h2>
        <TimeChart data={d.providerSeries} series={top.map((p: any, i: number) => ({ key: `p${p.id}`, label: p.name, slot: i }))} height={240} kind="line" />
      </Card>
      <Card><h2 className="mb-4 text-[16px] font-bold">Sağlayıcı performansı</h2>
        <div className="flex flex-col divide-y divide-line">
          {d.providers.map((p: any) => {
            const pr = providers.data?.find((x) => x.id === p.id);
            return (
              <div key={p.id} className="flex items-center gap-3 py-2.5">
                <Logo name={p.name} light={pr?.logo_light} dark={pr?.logo_dark} color={pr?.template?.color} size={32} rounded="xl" />
                <div className="min-w-0 flex-1 text-[14.5px] font-semibold">{p.name}</div>
                <div className="w-24 text-right text-[13px] tabular"><div className="font-semibold">{fmtCompact(p.ticks)}</div><div className="text-ink-3">fiyat</div></div>
                <div className="w-20 text-right text-[13px] tabular"><div className="font-semibold">{fmtNum(p.errors)}</div><div className="text-ink-3">hata</div></div>
                <div className="hidden w-20 text-right text-[13px] tabular sm:block"><div className="font-semibold">{p.latency ?? '—'} ms</div><div className="text-ink-3">gecikme</div></div>
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}

function Storage() {
  const q = useQuery({ queryKey: ['stats-storage'], queryFn: () => get('/api/stats/storage'), refetchInterval: 60_000 });
  const d = q.data;
  if (!d) return <Skeleton className="h-72" />;
  const used = d.disk ? d.disk.total - d.disk.free : 0;
  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Tile label="Veritabanı" value={fmtBytes(d.database.size)} sub={d.database.timescale ? 'TimescaleDB sıkıştırmalı' : String(d.database.version).match(/PostgreSQL [\d.]+/)?.[0] ?? d.database.version} />
        <Tile label="Redis bellek" value={fmtBytes(d.redis.used)} sub={`En yüksek ${fmtBytes(d.redis.peak)}`} />
        <Tile label="Disk" value={d.disk ? `%${fmtNum((used / d.disk.total) * 100)}` : '—'} sub={d.disk ? `${fmtBytes(d.disk.free)} boş` : undefined} />
        <Tile label="Yerel dosyalar" value={fmtBytes(d.local.bytes)} sub={`${fmtNum(d.local.files)} dosya`} />
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card><h2 className="mb-4 text-[16px] font-bold">Mum kayıtları</h2><BarList items={[{ label: 'Dakikalık (1m)', value: d.candles.candles_1m }, { label: 'Saatlik (1h)', value: d.candles.candles_1h }, { label: 'Günlük (1d)', value: d.candles.candles_1d }]} format={(v) => fmtCompact(v)} /></Card>
        <Card><h2 className="mb-4 text-[16px] font-bold">Tablo boyutları</h2><BarList slot={2} items={d.database.tables.slice(0, 10).map((t: any) => ({ key: t.name, label: <span className="font-mono text-[12.5px]">{t.name}</span>, value: t.size }))} format={(v) => fmtBytes(v)} /></Card>
      </div>
    </div>
  );
}
