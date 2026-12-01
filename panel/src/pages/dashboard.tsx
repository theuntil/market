import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { get } from '../lib/api';
import { useSession } from '../lib/session';
import { ago, fmtCompact, fmtNum } from '../lib/format';
import { Card, Empty, ErrorState, Group, Logo, PageHeader, Row, Segmented, Skeleton, StatTile, Status, cn } from '../ui/core';
import { Icon, I } from '../ui/icons';
import { Change, Price } from '../ui/media';
import { SplitBar, TimeChart } from '../ui/charts';
import { PriceHero, Sparkline } from '../ui/pricechart';
import { freshest, useLiveQuotes, type LiveNews } from '../lib/live';
import { marketHint, useMarkets, useNow } from '../lib/markets';
import { MarketPill, SessionBar } from '../ui/market';

function greeting() {
  const h = new Date().getHours();
  return h < 6 ? 'İyi geceler' : h < 12 ? 'Günaydın' : h < 18 ? 'İyi günler' : 'İyi akşamlar';
}

export default function Dashboard() {
  const { state } = useSession();
  const q = useQuery({ queryKey: ['overview'], queryFn: () => get('/api/stats/overview'), refetchInterval: 5000 });
  const d = q.data;
  const problems = d ? (d.incidentsOpen ?? 0) + (d.providers?.error ?? 0) + (d.symbols?.stale ?? 0 ? 1 : 0) : 0;
  const first = state?.session?.user.name?.split(' ')[0];
  const watch: any[] = d?.watch ?? [];
  const [pick, setPick] = useState<string>(() => { try { return localStorage.getItem('mc.dash.pick') ?? ''; } catch { return ''; } });
  const hero = watch.find((x) => x.code === pick) ?? watch[0];
  const [moverTab, setMoverTab] = useState<'up' | 'down'>('up');
  const movers: any[] = d?.movers?.[moverTab] ?? [];
  const [news, setNews] = useState<LiveNews[]>([]);
  const live = useLiveQuotes([...watch.map((x) => x.code), ...(d?.movers?.up ?? []).map((x: any) => x.code), ...(d?.movers?.down ?? []).map((x: any) => x.code)],
    (n) => setNews((x) => [n, ...x.filter((y) => y.id !== n.id)].slice(0, 100)));
  const choose = (code: string) => { setPick(code); try { localStorage.setItem('mc.dash.pick', code); } catch { /* yok say */ } };

  return (
    <>
      <PageHeader
        title={`${greeting()}${first ? `, ${first}` : ''}`}
        subtitle={!d ? 'Durum yükleniyor…' : problems === 0 ? 'Her şey yolunda: tüm sağlayıcılar ve pariteler veri alıyor.' : `${problems} konu dikkat istiyor. Aşağıdaki listelere göz atın.`}
      />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : (
        <div className="flex flex-col gap-8">
          {/* Piyasa: seçili paritenin canlı grafiği + günün hareketleri */}
          <section aria-label="Piyasa" className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
            {!d ? <Skeleton className="h-[392px] rounded-[var(--radius-card)]" /> : !hero ? (
              <Card><Empty icon={I.coins} title="Henüz parite yok" text="Pariteler sayfasından sağlayıcıların listelerinde arayıp tek tıkla ekleyin." action={<Link to="/pariteler?ekle=1" className="font-semibold text-accent-text">Parite ekle</Link>} /></Card>
            ) : (
              <PriceHero key={hero.id} symbolId={hero.id} precision={hero.price_precision ?? 2} live={freshest(hero.quote, live[hero.code])} height={230}
                market={hero.market} liveNews={news.filter((n) => n.symbols.includes(hero.code))}
                defaultRange={hero.asset_class === 'crypto' || hero.asset_class === 'forex' || hero.asset_class === 'metal' ? '1D' : '1M'}
                title={
                  <div className="mb-1 flex flex-col gap-3">
                    <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
                      {watch.map((w) => (
                        <button key={w.code} type="button" onClick={() => choose(w.code)} className={cn('shrink-0 rounded-full px-3 py-1.5 text-[13px] font-semibold transition-colors', w.code === hero.code ? 'bg-ink text-bg' : 'bg-surface-2 text-ink-2 hover:text-ink')}>{w.code}</button>
                      ))}
                    </div>
                    <Link to={`/pariteler/${hero.id}`} className="flex items-center gap-2.5">
                      <Logo name={hero.code} light={hero.logo_light} dark={hero.logo_dark} color={hero.color} size={32} />
                      <div className="min-w-0"><div className="truncate text-[15px] font-bold">{hero.code}</div><div className="truncate text-[12.5px] text-ink-2">{hero.name}</div></div>
                    </Link>
                  </div>
                } />
            )}
            <Card padded={false} className="flex flex-col">
              <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-3 pt-5">
                <h2 className="whitespace-nowrap text-[16px] font-bold">Günün hareketleri</h2>
                <Segmented size="sm" value={moverTab} onChange={(v) => setMoverTab(v as 'up' | 'down')} options={[{ value: 'up', label: 'Yükselenler' }, { value: 'down', label: 'Düşenler' }]} label="Hareket yönü" />
              </div>
              {!d ? <div className="px-5 pb-5"><Skeleton className="h-56" /></div> : !movers.length ? (
                <div className="flex flex-1 items-center justify-center px-5 pb-6 text-center text-[13.5px] text-ink-2">Günlük değişim hesaplanınca burada görünür.</div>
              ) : (
                <div className="divide-y divide-line">
                  {movers.map((m: any) => {
                    const qq = freshest(m.quote, live[m.code]);
                    return (
                      <Link key={m.code} to={`/pariteler/${m.id}`} className="flex items-center gap-3 px-5 py-2.5 transition-colors hover:bg-surface-2/60">
                        <Logo name={m.code} light={m.logo_light} dark={m.logo_dark} color={m.color} size={34} />
                        <div className="min-w-0 flex-1"><div className="truncate text-[14.5px] font-bold">{m.code}</div><div className="truncate text-[12.5px] text-ink-2">{m.name}</div></div>
                        <div className="text-right"><div className="text-[14.5px] font-bold"><Price value={qq?.p ?? null} precision={m.price_precision ?? 2} /></div><Change pct={qq?.chp} className="text-[12.5px]" /></div>
                      </Link>
                    );
                  })}
                </div>
              )}
            </Card>
          </section>

          <MarketsStrip />

          {/* Takip listesi: canlı fiyat ve son 24 saat */}
          <section aria-label="Canlı fiyatlar">
            <div className="mb-3 flex items-center justify-between px-1">
              <h2 className="flex items-center gap-2 text-[17px] font-bold"><span className="h-2 w-2 rounded-full bg-up pulse-dot" />Canlı fiyatlar</h2>
              <div className="flex items-center gap-4">
                <Link to="/kurlar" className="text-[14px] font-semibold text-accent-text">Kurlar</Link>
                <Link to="/pariteler" className="text-[14px] font-semibold text-accent-text">Tüm pariteler</Link>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {!d ? Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-[76px] rounded-[var(--radius-group)]" />) :
                watch.map((s: any) => {
                  const qq = freshest(s.quote, live[s.code]);
                  return (
                    <Link key={s.code} to={`/pariteler/${s.id}`} className="flex items-center gap-3 rounded-[var(--radius-group)] bg-surface px-4 py-3.5 transition-colors hover:bg-surface/70">
                      <Logo name={s.code} light={s.logo_light} dark={s.logo_dark} color={s.color} size={40} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[15px] font-bold">{s.code}</div>
                        <div className="truncate text-[12.5px] text-ink-2">{s.name}</div>
                      </div>
                      <Sparkline values={s.spark ?? []} width={64} height={28} className="hidden sm:block" />
                      <div className="min-w-[92px] text-right">
                        <div className="text-[16px] font-bold"><Price value={qq?.p ?? null} precision={s.price_precision ?? (qq?.p != null && qq.p < 10 ? 4 : 2)} /></div>
                        <Change pct={qq?.chp} className="text-[12.5px]" />
                      </div>
                    </Link>
                  );
                })}
            </div>
          </section>

          <section className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            <Link to="/istatistikler"><StatTile icon={I.api} label="İstek (24 saat)" value={d ? fmtCompact(d.requests.last24h) : '—'} sub={d ? `Son 1 saat ${fmtCompact(d.requests.last1h)} · p95 ${d.requests.p95 ?? '—'} ms` : ' '} /></Link>
            <Link to="/istatistikler"><StatTile icon={I.zap} label="Veri akışı" value={d ? `${fmtNum(d.ingest.ticksPerSec)}/sn` : '—'} sub={d ? `${fmtNum(d.ws.connections)} canlı bağlantı` : ' '} /></Link>
            <Link to="/pariteler?status=live"><StatTile icon={I.coins} label="Canlı pariteler" value={d ? `${fmtNum(d.symbols.live + (d.symbols.closed ?? 0))}/${fmtNum(d.symbols.active)}` : '—'} sub={d ? (d.symbols.stale ? `${d.symbols.stale} pariteye veri gelmiyor` : 'Hepsi veri alıyor') : ' '} tone={d?.symbols.stale ? 'bad' : undefined} /></Link>
            <Link to="/saglayicilar"><StatTile icon={I.plug} label="Sağlayıcılar" value={d ? `${d.providers.healthy}/${d.providers.enabled}` : '—'} sub={d ? (d.providers.error ? `${d.providers.error} sağlayıcıda hata` : 'Sağlıklı çalışıyor') : ' '} tone={d?.providers.error ? 'bad' : undefined} /></Link>
          </section>

          <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card>
              <div className="mb-4 flex items-baseline justify-between"><h2 className="text-[16px] font-bold">API istekleri</h2><span className="text-[12.5px] text-ink-3">Son 24 saat, saatlik</span></div>
              {d ? <TimeChart data={d.requests.series.map((x: any) => ({ t: x.t, v: x.v }))} series={[{ key: 'v', label: 'İstek' }]} height={190} /> : <Skeleton className="h-[190px]" />}
            </Card>
            <Card>
              <div className="mb-4 flex items-baseline justify-between"><h2 className="text-[16px] font-bold">Gelen fiyat güncellemeleri</h2><span className="text-[12.5px] text-ink-3">Son 24 saat, saatlik</span></div>
              {d ? <TimeChart data={d.ingest.series.map((x: any) => ({ t: x.t, v: Number(x.v) }))} series={[{ key: 'v', label: 'Fiyat', slot: 2 }]} height={190} /> : <Skeleton className="h-[190px]" />}
            </Card>
          </section>

          <Card>
            <div className="mb-4 flex items-baseline justify-between"><h2 className="text-[16px] font-bold">Parite durumları</h2><Link to="/pariteler" className="text-[13.5px] font-semibold text-accent-text">Ayrıntı</Link></div>
            {d ? <SplitBar parts={[
              { label: 'Canlı', value: d.symbols.live ?? 0, color: 'var(--up)' },
              { label: 'Piyasa kapalı', value: d.symbols.closed ?? 0, color: 'var(--s1)' },
              { label: 'Bekleniyor', value: d.symbols.waiting ?? 0, color: 'var(--warn)' },
              { label: 'Veri gelmiyor', value: d.symbols.stale ?? 0, color: 'var(--down)' },
              { label: 'Pasif', value: d.symbols.inactive ?? 0, color: 'var(--ink-3)' },
            ]} /> : <Skeleton className="h-10" />}
          </Card>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Group title="Açık sorunlar" action={<Link to="/bildirimler" className="text-[13.5px] font-semibold text-accent-text">Bildirimler</Link>}>
              {!d ? <div className="p-4"><Skeleton className="h-10" /></div> : d.incidents.length === 0 ? (
                <Row leading={<span className="flex h-9 w-9 items-center justify-center rounded-full bg-up-soft text-up"><Icon icon={I.checkCircle} size={20} /></span>} title="Açık sorun yok" subtitle="Uyarı kurallarınız şu an tetiklenmiyor." />
              ) : d.incidents.map((i: any) => (
                <Row key={i.id} to="/bildirimler" leading={<span className={cn('flex h-9 w-9 items-center justify-center rounded-full', i.severity === 'critical' ? 'bg-down-soft text-down' : 'bg-warn-soft text-warn')}><Icon icon={I.warn} size={19} /></span>} title={i.title} subtitle={`${ago(i.started_at)} başladı`} />
              ))}
            </Group>
            <Group title="Son uyarılar" action={<Link to="/loglar?level=warn" className="text-[13.5px] font-semibold text-accent-text">Loglar</Link>}>
              {!d ? <div className="p-4"><Skeleton className="h-10" /></div> : d.events.length === 0 ? (
                <Row title="Uyarı yok" subtitle="Son kayıtlarda hata veya uyarı bulunmuyor." />
              ) : d.events.map((e: any, i: number) => (
                <Row key={i} title={<span className="font-medium">{e.message}</span>} subtitle={ago(e.ts)} leading={<Status tone={e.level === 'error' ? 'bad' : 'warn'} label="" />} />
              ))}
            </Group>
          </div>

          <section className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            <Link to="/projeler"><StatTile icon={I.key} label="Aktif proje" value={d ? fmtNum(d.projects) : '—'} sub={d ? `${fmtNum(d.keys)} aktif anahtar` : ' '} /></Link>
            <Link to="/guvenlik"><StatTile icon={I.shield} label="Aktif engel" value={d ? fmtNum(d.blocks) : '—'} sub="IP engelleri" /></Link>
            <Link to="/haberler"><StatTile icon={I.news} label="Haber (24 saat)" value={d ? fmtNum(d.news24) : '—'} sub="Yeni eklenen" /></Link>
            <Link to="/bildirimler"><StatTile icon={I.bell} label="Açık sorun" value={d ? fmtNum(d.incidentsOpen) : '—'} sub="Uyarı kurallarından" tone={d?.incidentsOpen ? 'warn' : undefined} /></Link>
          </section>
        </div>
      )}
    </>
  );
}

/** Piyasa saatleri: başlıca borsaların anlık durumu ve geri sayım */
function MarketsStrip() {
  const q = useMarkets();
  const now = useNow();
  const items = (q.data?.items ?? []).filter((m) => m.symbols > 0 || ['BIST', 'NYSE', 'FX', 'CRYPTO'].includes(m.id)).slice(0, 8);
  if (q.isLoading) return <Skeleton className="h-[120px] rounded-[var(--radius-group)]" />;
  if (!items.length) return null;
  return (
    <section aria-label="Piyasalar">
      <div className="mb-3 flex items-center justify-between px-1">
        <h2 className="text-[17px] font-bold">Piyasalar</h2>
        <Link to="/piyasalar" className="text-[14px] font-semibold text-accent-text">Tüm saatler</Link>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {items.map((m) => (
          <Link key={m.id} to={`/piyasalar?p=${m.id}`} className="flex flex-col gap-2.5 rounded-[var(--radius-group)] bg-surface px-4 py-3.5 transition-colors hover:bg-surface/70">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-[15px] font-bold">{m.short}</span>
              <MarketPill m={m} size="sm" />
            </div>
            <SessionBar m={m} now={now} compact />
            <span className="truncate text-[12.5px] text-ink-2">{marketHint(m, now)}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}
