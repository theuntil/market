import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { del, get, post, ApiError } from '../lib/api';
import { useCan } from '../lib/session';
import { clockOf, marketHint, useMarkets, useNow, type MarketHoliday, type MarketInfo } from '../lib/markets';
import { Badge, Button, Card, ErrorState, Field, Group, PageHeader, Row, Select, Skeleton, TextInput, cn } from '../ui/core';
import { Icon, I } from '../ui/icons';
import { Sheet, useConfirm } from '../ui/sheet';
import { MarketPill, SessionBar } from '../ui/market';

const dayFmt = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long', year: 'numeric', weekday: 'long', timeZone: 'UTC' });
const shortDay = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'short', weekday: 'short', timeZone: 'UTC' });
const fmtCivil = (d: string, short = false) => (short ? shortDay : dayFmt).format(new Date(`${d}T00:00:00Z`));
const TYPE_LABEL: Record<string, string> = { exchange: 'Borsa', otc: 'Tezgâh üstü', crypto: 'Kripto', reference: 'Resmî kur' };

/** Aynı programa sahip ardışık günleri birleştirir: "Pazartesi – Cuma" */
function groupWeek(week: { day: number; name: string; sessions: { kind: string; from: string; to: string }[] }[]) {
  const out: { label: string; sessions: { kind: string; from: string; to: string }[] }[] = [];
  let start = 0;
  for (let i = 1; i <= week.length; i++) {
    if (i < week.length && JSON.stringify(week[i].sessions) === JSON.stringify(week[start].sessions)) continue;
    const a = week[start].name, b = week[i - 1].name;
    out.push({ label: i - 1 === start ? a : i - 1 === start + 1 ? `${a}, ${b}` : `${a} – ${b}`, sessions: week[start].sessions });
    start = i;
  }
  return out;
}

function regularToday(m: MarketInfo) {
  const regs = m.today.sessions.filter((s) => s.kind === 'regular');
  if (!regs.length) return null;
  return { tr: regs.map((r) => `${clockOf(r.from)}–${clockOf(r.to)}`).join(', '), local: regs.map((r) => r.local).join(', ') };
}

export default function Markets() {
  const q = useMarkets();
  const now = useNow(15_000);
  const [params, setParams] = useSearchParams();
  const selected = params.get('p');
  const items = q.data?.items ?? [];
  const open = items.filter((m) => m.status === 'open');

  return (
    <>
      <PageHeader title="Piyasalar" subtitle="Borsaların açılış ve kapanış saatleri, tatiller ve anlık durum. Saatler Türkiye saatiyle gösterilir." />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : (
        <div className="flex flex-col gap-6">
          {(q.data?.warnings ?? []).map((w, i) => (
            <Card key={i} className="flex items-start gap-3 bg-warn-soft">
              <Icon icon={I.warn} size={20} className="mt-0.5 shrink-0 text-warn" />
              <div className="text-[14px] leading-relaxed"><b>{items.find((m) => m.id === w.market)?.name ?? w.market}:</b> {w.message}</div>
            </Card>
          ))}
          {items.length > 0 && (
            <p className="px-1 text-[14px] text-ink-2">
              {open.length ? <>Şu an açık: <span className="font-semibold text-ink">{open.map((m) => m.short).join(', ')}</span></> : 'Şu an açık piyasa yok.'}
            </p>
          )}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {q.isLoading ? Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-[190px] rounded-[var(--radius-card)]" />) :
              items.map((m) => <MarketCard key={m.id} m={m} now={now} onOpen={() => setParams({ p: m.id })} />)}
          </div>
          {(q.data?.custom ?? 0) > 0 && <p className="px-1 text-[13px] text-ink-3">{q.data!.custom} parite kendi özel seansını kullanıyor (parite ayarlarında "İşlem seansı" girilmiş).</p>}
        </div>
      )}
      <MarketSheet id={selected} onClose={() => setParams({}, { replace: true })} />
    </>
  );
}

function MarketCard({ m, now, onOpen }: { m: MarketInfo; now: number; onOpen: () => void }) {
  const reg = regularToday(m);
  const next = m.upcoming?.[0];
  const sameTz = m.timezone === 'Europe/Istanbul' || m.type === 'crypto';
  return (
    <button type="button" onClick={onOpen} className="flex flex-col gap-3 rounded-[var(--radius-card)] bg-surface p-5 text-left transition-colors hover:bg-surface/70 focus-visible:outline-2 focus-visible:outline-accent">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate text-[16px] font-bold">{m.name}</div>
          <div className="text-[12.5px] text-ink-3">{TYPE_LABEL[m.type] ?? m.type}{m.symbols ? ` · ${m.symbols} parite` : ''}</div>
        </div>
        <MarketPill m={m} />
      </div>
      <div className="text-[13.5px] font-semibold text-ink-2">{marketHint(m, now)}</div>
      <SessionBar m={m} now={now} />
      <div className="flex flex-col gap-0.5 text-[12.5px] text-ink-2">
        {m.type === 'crypto' ? <span>Hafta sonu dahil kesintisiz</span> : reg ? (
          <span>Bugün {reg.tr}{!sameTz && <span className="text-ink-3"> · yerel {reg.local}</span>}</span>
        ) : <span>{m.today.holiday ? m.today.holiday.name : 'Bugün işlem yok'}</span>}
        {next && <span className="text-ink-3">Sonraki: {fmtCivil(next.day, true)} · {next.name}</span>}
      </div>
    </button>
  );
}

function MarketSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const can = useCan();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const q = useQuery({ queryKey: ['market', id], queryFn: () => get<any>(`/api/markets/${id}`), enabled: !!id });
  const m = q.data;
  const [form, setForm] = useState<{ day: string; kind: 'closed' | 'early' | 'open'; close_time: string; name: string }>({ day: '', kind: 'closed', close_time: '13:00', name: '' });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['market', id] }); void qc.invalidateQueries({ queryKey: ['markets'] }); };
  const add = useMutation({
    mutationFn: () => post(`/api/markets/${id}/holidays`, { ...form, close_time: form.kind === 'early' ? form.close_time : null }),
    onSuccess: () => { toast.success('Özel gün kaydedildi'); setForm((f) => ({ ...f, day: '', name: '' })); refresh(); },
    onError: (e: ApiError) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: (day: string) => del(`/api/markets/${id}/holidays/${day}`),
    onSuccess: () => { toast.success('Özel gün silindi'); refresh(); },
    onError: (e: ApiError) => toast.error(e.message),
  });
  const holidays: MarketHoliday[] = m?.holidays ?? [];
  const today = new Date().toISOString().slice(0, 10);
  const editable = can('symbols.edit') && m && m.type !== 'crypto';

  return (
    <Sheet open={!!id} onOpenChange={(o) => !o && onClose()} title={m?.name ?? 'Piyasa'} description={m ? `${m.timezone} saat dilimi · ${TYPE_LABEL[m.type] ?? m.type}` : undefined} size="lg">
      {!m ? <Skeleton className="h-64" /> : (
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-2">
            <MarketPill m={m} />
            <div className="text-[14px] text-ink-2">{marketHint(m, Date.now())}</div>
            {m.note && <p className="text-[13.5px] leading-relaxed text-ink-2">{m.note}</p>}
          </div>
          <Group title="Haftalık program" footer={`Saatler piyasanın yerel saatidir (${m.timezone}). Tatil ve yarım günler aşağıda.`} flush>
            {groupWeek(m.week).map((d) => (
              <Row key={d.label} title={d.label} trailing={<span className="text-right text-[13.5px] tabular text-ink-2">
                {d.sessions.length ? d.sessions.map((s, i) => (
                  <span key={i} className={cn('block', s.kind !== 'regular' && 'text-ink-3')}>{s.from}–{s.to}{s.kind === 'pre' ? ` · ${m.labels?.pre ?? 'seans öncesi'}` : s.kind === 'post' ? ` · ${m.labels?.post ?? 'seans sonrası'}` : ''}</span>
                )) : 'Kapalı'}
              </span>} />
            ))}
          </Group>
          <Group title="Tatiller ve yarım günler" footer={m.holidayCoverage === 'none' ? 'Bu piyasanın tatilleri yerleşik değildir; aşağıdan ekleyebilirsiniz.' : 'Yerleşik takvim kurallarla hesaplanır; özel günler bunların üzerine yazar.'}>
            {!holidays.length ? <div className="px-4 py-6 text-center text-[14px] text-ink-2">Önümüzdeki 12 ayda tatil yok.</div> : holidays.map((h) => (
              <Row key={h.day} title={<span className="flex items-center gap-2">{h.name}{h.custom && <Badge tone="info">Özel</Badge>}</span>}
                subtitle={<span className={cn(h.day < today && 'text-ink-3')}>{fmtCivil(h.day)}{h.kind === 'early' ? ` · erken kapanış${h.close ? ` ${h.close}` : ''}` : ' · kapalı'}</span>}
                trailing={h.custom && editable ? <Button size="sm" variant="plain" icon={I.trash} aria-label="Sil" onClick={async () => { if (await confirm({ title: 'Özel gün silinsin mi?', message: `${fmtCivil(h.day)} için eklenen kayıt silinir; varsa yerleşik takvim geçerli olur.`, confirmText: 'Sil', danger: true })) remove.mutate(h.day); }} /> : undefined} />
            ))}
          </Group>
          {editable && (
            <Group title="Özel gün ekle" footer="Ör. yeni yılın dini bayramları, olağanüstü kapanış ya da yerleşik bir tatilin iptali (açık). Değişiklik tüm servislere anında yansır.">
              <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2">
                <Field label="Tarih"><TextInput type="date" value={form.day} onChange={(e) => setForm({ ...form, day: e.target.value })} /></Field>
                <Field label="Tür"><Select value={form.kind} onChange={(x) => setForm({ ...form, kind: x })} options={[{ value: 'closed', label: 'Tatil (kapalı)' }, { value: 'early', label: 'Erken kapanış' }, { value: 'open', label: 'Açık (yerleşik tatili iptal et)' }]} /></Field>
                {form.kind === 'early' && <Field label="Kapanış saati" hint={`Yerel saat (${m.timezone})`}><TextInput type="time" value={form.close_time} onChange={(e) => setForm({ ...form, close_time: e.target.value })} /></Field>}
                <Field label="Açıklama" optional className={form.kind === 'early' ? '' : 'sm:col-span-2'}><TextInput value={form.name} maxLength={120} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Ör. Ramazan Bayramı 1. gün" /></Field>
              </div>
              <div className="flex justify-end px-4 pb-4"><Button icon={I.add} loading={add.isPending} disabled={!form.day} onClick={() => add.mutate()}>Kaydet</Button></div>
            </Group>
          )}
        </div>
      )}
    </Sheet>
  );
}
