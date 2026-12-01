import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { get, post, ApiError } from '../lib/api';
import { useCan } from '../lib/session';
import { ago, fmtCompact, fmtDate, fmtNum } from '../lib/format';
import { Badge, Button, Card, ErrorState, Group, PageHeader, Row, Skeleton, StatTile, cn } from '../ui/core';
import { Icon, I } from '../ui/icons';

type Counts = { ok: number; partial: number; queued: number; pending: number; failed: number; unsupported: number; rows: number; oldest: string | null; target: number | null };
interface Overview {
  settings: { auto: boolean; keeper: boolean; reconcile: boolean; years1d: number; days1h: number; days1m: number };
  symbols: number; covered5y: number; byRes: Record<'1d' | '1h' | '1m', Counts>;
  queue: { queued: number; running: number; failed24h: number; done24h: number; rows24h: number };
  problems: { symbol_id: number; code: string; name: string; resolution: string; status: string; last_error: string | null; next_check_at: string; first_ts: string | null; attempts: number }[];
}

const RES_LABEL: Record<string, string> = { '1d': 'Günlük', '1h': 'Saatlik', '1m': 'Dakikalık' };
/** Sıra sabittir; renk tek başına anlam taşımaz (yanında sayı ve ad yazar) */
const SEGMENTS: { key: keyof Counts; label: string; cls: string }[] = [
  { key: 'ok', label: 'Tamam', cls: 'bg-up' },
  { key: 'partial', label: 'Kaynak sınırında', cls: 'bg-accent' },
  { key: 'queued', label: 'İndiriliyor', cls: 'bg-accent/45' },
  { key: 'pending', label: 'Sırada', cls: 'bg-ink-3/45' },
  { key: 'failed', label: 'Yeniden denenecek', cls: 'bg-down' },
  { key: 'unsupported', label: 'Kaynak vermiyor', cls: 'bg-ink-3/25' },
];
const STATUS_BADGE: Record<string, { tone: 'bad' | 'muted'; label: string }> = { failed: { tone: 'bad', label: 'Yeniden denenecek' }, unsupported: { tone: 'muted', label: 'Kaynak vermiyor' } };

function depth(res: string, s: Overview['settings']) {
  if (res === '1d') return s.years1d ? `${s.years1d} yıl` : 'kapalı';
  if (res === '1h') return s.days1h ? (s.days1h >= 365 ? `${Math.round(s.days1h / 365)} yıl` : `${s.days1h} gün`) : 'kapalı';
  return s.days1m ? `${s.days1m} gün` : 'kapalı';
}

export default function History() {
  const can = useCan();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['history-overview'], queryFn: () => get<Overview>('/api/history/overview'), refetchInterval: 10_000 });
  const check = useMutation({
    mutationFn: () => post('/api/history/check', {}),
    onSuccess: () => { toast.success('Tüm pariteler yeniden kontrol ediliyor'); setTimeout(() => void qc.invalidateQueries({ queryKey: ['history-overview'] }), 4000); },
    onError: (e: ApiError) => toast.error(e.message),
  });
  const d = q.data;

  return (
    <>
      <PageHeader title="Geçmiş veriler"
        subtitle="Tüm pariteler için günlük, saatlik ve dakikalık mum arşivi. Eksik geçmiş ve kesinti boşlukları kendiliğinden tamamlanır."
        actions={can('symbols.edit') && <Button icon={I.sync} loading={check.isPending} onClick={() => check.mutate()}>Eksikleri şimdi tamamla</Button>} />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !d ? <div className="flex flex-col gap-4"><Skeleton className="h-28" /><Skeleton className="h-64" /></div> : (
        <div className="flex flex-col gap-8">
          {!d.settings.keeper && (
            <Card className="flex items-start gap-3 bg-warn-soft">
              <Icon icon={I.warn} size={20} className="mt-0.5 shrink-0 text-warn" />
              <div className="text-[14px] leading-relaxed">Geçmiş koruyucu kapalı; eksik geçmiş kendiliğinden tamamlanmaz. <Link to="/ayarlar?bolum=veri" className="font-semibold text-accent-text">Ayarlardan açın</Link>.</div>
            </Card>
          )}
          <section className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            <StatTile icon={I.coins} label="Aktif parite" value={fmtNum(d.symbols)} sub="Her biri için 3 çözünürlük" />
            <StatTile icon={I.archive} label="En az 5 yıllık günlük veri" value={`${fmtNum(d.covered5y)}/${fmtNum(d.symbols)}`} sub="Kaynağın verebildiği kadar olanlar dahil" tone={d.covered5y >= d.symbols ? 'good' : undefined} />
            <StatTile icon={I.download} label="İndirme kuyruğu" value={fmtNum(d.queue.queued + d.queue.running)} sub={`${d.queue.running} iş çalışıyor`} />
            <StatTile icon={I.candle} label="Son 24 saat" value={`${fmtCompact(d.queue.rows24h)} mum`} sub={`${fmtNum(d.queue.done24h)} iş tamamlandı${d.queue.failed24h ? ` · ${d.queue.failed24h} hata` : ''}`} tone={d.queue.failed24h ? 'warn' : undefined} />
          </section>

          <section className="grid grid-cols-1 gap-3 lg:grid-cols-3" aria-label="Çözünürlüklere göre durum">
            {(['1d', '1h', '1m'] as const).map((r) => {
              const c = d.byRes[r];
              const total = SEGMENTS.reduce((a, s) => a + (Number(c[s.key]) || 0), 0);
              return (
                <Card key={r} className="flex flex-col gap-4">
                  <div className="flex items-baseline justify-between gap-2">
                    <h2 className="text-[16px] font-bold">{RES_LABEL[r]} mumlar</h2>
                    <span className="text-[13px] text-ink-3">Hedef: {depth(r, d.settings)}</span>
                  </div>
                  <div className="flex h-2.5 w-full gap-[2px] overflow-hidden rounded-full bg-surface-2" role="img" aria-label={SEGMENTS.map((s) => `${s.label}: ${c[s.key]}`).join(', ')}>
                    {total > 0 && SEGMENTS.map((s) => (Number(c[s.key]) > 0 ? <span key={s.key} className={cn('h-full', s.cls)} style={{ width: `${(Number(c[s.key]) / total) * 100}%` }} /> : null))}
                  </div>
                  <ul className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[12.5px]">
                    {SEGMENTS.map((s) => (
                      <li key={s.key} className="flex items-center gap-1.5 text-ink-2"><span className={cn('h-2 w-2 shrink-0 rounded-full', s.cls)} /><span className="truncate">{s.label}</span><span className="ml-auto tabular font-semibold text-ink">{fmtNum(Number(c[s.key]) || 0)}</span></li>
                    ))}
                  </ul>
                  <div className="flex justify-between border-t border-line pt-3 text-[12.5px] text-ink-2">
                    <span>{fmtCompact(c.rows)} mum</span>
                    <span>{c.oldest ? `En eski: ${fmtDate(c.oldest)}` : 'Henüz kayıt yok'}</span>
                  </div>
                </Card>
              );
            })}
          </section>

          <Group title="Dikkat isteyenler" footer="Hatalı olanlar artan aralıklarla (15 dk → 3 gün) yeniden denenir. 'Kaynak vermiyor' çoğunlukla günlük kur veren kaynaklarda (ör. TCMB) dakikalık/saatlik veri için normaldir.">
            {!d.problems.length ? <div className="px-4 py-6 text-center text-[14px] text-ink-2">Sorun yok; tüm pariteler hedefe ulaşmış ya da sırada.</div> : d.problems.map((p) => {
              const b = STATUS_BADGE[p.status] ?? { tone: 'muted' as const, label: p.status };
              return (
                <Row key={`${p.symbol_id}-${p.resolution}`} to={`/pariteler/${p.symbol_id}?tab=data`} chevron
                  title={<span className="flex items-center gap-2"><span className="font-bold">{p.code}</span><span className="text-[13px] font-semibold text-ink-2">{RES_LABEL[p.resolution]}</span></span>}
                  subtitle={`${p.last_error ?? p.name}${p.status === 'failed' ? ` · sonraki deneme ${ago(p.next_check_at)}` : ''}`}
                  trailing={<Badge tone={b.tone}>{b.label}</Badge>} />
              );
            })}
          </Group>
        </div>
      )}
    </>
  );
}
