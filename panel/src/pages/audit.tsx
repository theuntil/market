import { useEffect, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { get } from '../lib/api';
import { fmtDateTimeSec, initials, hashColor } from '../lib/format';
import { Badge, Button, Empty, PageHeader, Select, SkeletonList, TextInput } from '../ui/core';
import { I } from '../ui/icons';

const AREA: Record<string, string> = {
  auth: 'Giriş', me: 'Profil', user: 'Kullanıcı', role: 'Rol', symbol: 'Parite', symbols: 'Parite', provider: 'Sağlayıcı', providers: 'Sağlayıcı', project: 'Proje', key: 'API anahtarı',
  news: 'Haber', notify: 'Bildirim', security: 'Güvenlik', settings: 'Ayarlar', system: 'Sistem', backup: 'Yedek', incident: 'Sorun', asset_class: 'Varlık sınıfı', upload: 'Dosya',
};

/** "provider.update" → "Sağlayıcı · güncellendi" gibi okunur metin. */
const VERB: Record<string, string> = {
  create: 'oluşturuldu', update: 'güncellendi', delete: 'silindi', login: 'giriş yaptı', logout: 'çıkış yaptı', login_failed: 'hatalı giriş', password_change: 'şifre değiştirildi',
  password_reset: 'şifre sıfırlandı', '2fa_enable': '2 adımlı doğrulama açıldı', '2fa_disable': '2 adımlı doğrulama kapatıldı', reset_2fa: '2 adımlı doğrulama sıfırlandı',
  reset_link: 'sıfırlama bağlantısı gönderildi', reset_temp: 'geçici şifre verildi', revoke_sessions: 'oturumlar kapatıldı', credentials: 'anahtarlar değiştirildi', rotate: 'yenilendi',
  revoke: 'iptal edildi', block: 'engellendi', unblock: 'engel kaldırıldı', order: 'sıra değiştirildi', sources: 'kaynaklar değiştirildi', backfill: 'geçmiş doldurma başlatıldı',
  bulk: 'toplu işlem', import: 'içe aktarıldı', test: 'test edildi', starter: 'hazır kurulum', run: 'çalıştırıldı', resolve: 'kapatıldı',
};

function describe(action: string) {
  const [area, ...rest] = action.split('.');
  const verb = rest.join('.');
  const v = VERB[verb] ?? VERB[verb.split('_').pop() ?? ''] ?? verb.replace(/_/g, ' ');
  return { area: AREA[area] ?? area, verb: v };
}

export default function Audit() {
  const [q, setQ] = useState('');
  const [deb, setDeb] = useState('');
  const [area, setArea] = useState('');
  useEffect(() => { const t = setTimeout(() => setDeb(q), 350); return () => clearTimeout(t); }, [q]);
  const list = useInfiniteQuery({
    queryKey: ['audit', deb, area],
    queryFn: ({ pageParam }) => get<any[]>('/api/audit', { q: deb || undefined, action: area || undefined, before: pageParam, limit: 60 }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.length === 60 ? last[last.length - 1].ts : undefined),
  });
  const rows = list.data?.pages.flat() ?? [];
  return (
    <>
      <PageHeader title="Denetim kaydı" subtitle="Paneldeki her değişiklik kimin, ne zaman, hangi IP'den yaptığıyla birlikte saklanır. Ayrıntı için kayda dokunun." />
      <div className="mb-4 flex flex-col gap-2 sm:flex-row">
        <TextInput leading={I.search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Kişi, işlem veya kayıt adı" className="sm:flex-1" />
        <Select value={area} onChange={setArea} className="sm:w-52" options={[{ value: '', label: 'Tüm alanlar' }, ...['auth', 'user', 'role', 'symbol', 'provider', 'project', 'key', 'news', 'notify', 'security', 'settings', 'system'].map((k) => ({ value: k, label: AREA[k] }))]} />
      </div>
      {list.isLoading ? <SkeletonList rows={8} /> : !rows.length ? <Empty icon={I.checklist} title="Kayıt yok" /> : (
        <div className="overflow-hidden rounded-[var(--radius-group)] bg-surface divide-y divide-line">
          {rows.map((r) => <AuditRow key={r.id} r={r} />)}
        </div>
      )}
      {list.hasNextPage && <div className="mt-4 flex justify-center"><Button variant="secondary" loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>Daha eski kayıtlar</Button></div>}
    </>
  );
}

function AuditRow({ r }: { r: any }) {
  const [open, setOpen] = useState(false);
  const d = describe(r.action);
  const who = r.user_email ?? 'Sistem';
  const hasMore = r.changes || r.meta;
  return (
    <button type="button" onClick={() => hasMore && setOpen(!open)} className="flex w-full gap-3 px-4 py-3 text-left">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[12px] font-bold text-white" style={{ background: r.user_email ? hashColor(r.user_email) : 'var(--ink-3)' }}>{r.user_email ? initials(r.user_email.split('@')[0]) : '⚙'}</span>
      <div className="min-w-0 flex-1">
        <div className="text-[14px] leading-snug"><span className="font-semibold">{who}</span> <span className="text-ink-2">·</span> <Badge>{d.area}</Badge> {r.target_name && <span className="font-semibold">{r.target_name}</span>} <span className="text-ink-2">{d.verb}</span></div>
        <div className="mt-0.5 text-[12px] text-ink-3"><span className="tabular">{fmtDateTimeSec(r.ts)}</span>{r.ip && <span className="ml-2 font-mono">{r.ip}</span>}</div>
        {open && (
          <div className="mt-2 flex flex-col gap-2">
            {r.changes && <ChangeList changes={r.changes} />}
            {r.meta && <pre className="max-h-48 overflow-auto rounded-lg bg-surface-2 p-2.5 font-mono text-[11.5px]">{JSON.stringify(r.meta, null, 2)}</pre>}
            {r.user_agent && <div className="truncate text-[11.5px] text-ink-3">{r.user_agent}</div>}
          </div>
        )}
      </div>
    </button>
  );
}

function ChangeList({ changes }: { changes: any }) {
  if (typeof changes !== 'object' || Array.isArray(changes)) return <pre className="rounded-lg bg-surface-2 p-2.5 font-mono text-[11.5px]">{JSON.stringify(changes, null, 2)}</pre>;
  const entries = Object.entries(changes);
  const isDiff = entries.every(([, v]) => v && typeof v === 'object' && ('from' in (v as any) || 'to' in (v as any)));
  if (!isDiff) return <pre className="max-h-48 overflow-auto rounded-lg bg-surface-2 p-2.5 font-mono text-[11.5px]">{JSON.stringify(changes, null, 2)}</pre>;
  const show = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  return (
    <div className="overflow-hidden rounded-lg bg-surface-2 text-[12.5px]">
      {entries.map(([k, v]: [string, any]) => (
        <div key={k} className="grid grid-cols-[110px_1fr] gap-2 border-b border-line px-3 py-1.5 last:border-0">
          <span className="font-mono text-ink-3">{k}</span>
          <span className="min-w-0 break-words"><span className="text-down line-through decoration-1">{show(v.from)}</span> <span className="text-ink-3">→</span> <span className="text-up">{show(v.to)}</span></span>
        </div>
      ))}
    </div>
  );
}
