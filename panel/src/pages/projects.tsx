import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { get, post, ApiError } from '../lib/api';
import { useCan } from '../lib/session';
import { ago, fmtCompact } from '../lib/format';
import { Badge, Button, Empty, ErrorState, Field, Logo, PageHeader, SkeletonList, Status, TextArea, TextInput } from '../ui/core';
import { I } from '../ui/icons';
import { Sheet, SecretReveal } from '../ui/sheet';

export default function Projects() {
  const can = useCan();
  const nav = useNavigate();
  const q = useQuery({ queryKey: ['projects'], queryFn: () => get<any[]>('/api/projects'), refetchInterval: 15_000 });
  const [creating, setCreating] = useState(false);
  return (
    <>
      <PageHeader title="Projeler" subtitle="Verilerinizi kullanan siteler ve uygulamalar. Her projenin kendi anahtarları ve limitleri vardır."
        actions={can('projects.edit') && <Button icon={I.add} onClick={() => setCreating(true)}>Proje ekle</Button>} />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.isLoading ? <SkeletonList rows={4} /> : !q.data?.length ? (
        <Empty icon={I.key} title="Henüz proje yok" text="TradingView benzeri platformunuz, haber siteleriniz ve mobil uygulamalarınız için birer proje oluşturun." action={can('projects.edit') && <Button icon={I.add} onClick={() => setCreating(true)}>Proje ekle</Button>} />
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {q.data.map((p) => (
            <button key={p.id} type="button" onClick={() => nav(`/projeler/${p.id}`)} className="flex flex-col gap-4 rounded-[var(--radius-card)] bg-surface p-5 text-left transition-colors hover:bg-surface/70">
              <div className="flex items-center gap-3">
                <Logo name={p.name} light={p.logo_light} dark={p.logo_dark} color={p.color} size={46} rounded="xl" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[16px] font-bold">{p.name}</div>
                  <div className="truncate text-[13px] text-ink-2">{p.website || p.description || 'Açıklama yok'}</div>
                </div>
                {p.status === 'paused' ? <Badge tone="warn">Duraklatıldı</Badge> : <Status tone="good" label="Aktif" />}
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div><div className="text-[12px] font-semibold text-ink-3">Bugün</div><div className="text-[17px] font-bold tabular">{fmtCompact(Number(p.requests_today))}</div></div>
                <div><div className="text-[12px] font-semibold text-ink-3">Son 1 saat</div><div className="text-[17px] font-bold tabular">{fmtCompact(Number(p.requests_hour))}</div></div>
                <div><div className="text-[12px] font-semibold text-ink-3">Anahtar</div><div className="text-[17px] font-bold tabular">{p.keys}</div></div>
              </div>
              <div className="text-[12.5px] text-ink-3">{p.last_used_at ? `Son kullanım ${ago(p.last_used_at)}` : 'Henüz kullanılmadı'}</div>
            </button>
          ))}
        </div>
      )}
      <NewProjectSheet open={creating} onClose={() => setCreating(false)} />
    </>
  );
}

function NewProjectSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const [name, setName] = useState('');
  const [website, setWebsite] = useState('');
  const [description, setDescription] = useState('');
  const [key, setKey] = useState<{ key: string; id: string } | null>(null);
  const create = useMutation({
    mutationFn: () => post('/api/projects', { name, website: website || null, description }),
    onSuccess: (r: any) => { void qc.invalidateQueries({ queryKey: ['projects'] }); toast.success(`${name} oluşturuldu`); if (r.key) setKey({ key: r.key, id: r.id }); else { onClose(); nav(`/projeler/${r.id}`); } },
    onError: (e: ApiError) => toast.error(e.message),
  });
  return (
    <>
      <Sheet open={open && !key} onOpenChange={(v) => !v && onClose()} title="Yeni proje" description="Proje oluşturulunca tüm yetkilere sahip bir gizli anahtar üretilir. Limitleri ve diğer anahtarları proje sayfasından yönetirsiniz."
        footer={<><Button variant="secondary" onClick={onClose}>Vazgeç</Button><Button disabled={name.trim().length < 2} loading={create.isPending} onClick={() => create.mutate()}>Oluştur</Button></>}>
        <div className="flex flex-col gap-4">
          <Field label="Proje adı"><TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="Ör. Grafik platformu, Ekonomi haber sitesi" autoFocus /></Field>
          <Field label="Web sitesi" optional error={(create.error as ApiError | null)?.fields?.website}><TextInput value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://" inputMode="url" /></Field>
          <Field label="Açıklama" optional><TextArea value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        </div>
      </Sheet>
      <SecretReveal open={!!key} title="API anahtarınız" secret={key?.key ?? null} onClose={() => { const id = key?.id; setKey(null); onClose(); setName(''); setWebsite(''); setDescription(''); if (id) nav(`/projeler/${id}`); }}
        note="Bu anahtar sunucu tarafında kullanılmak içindir (gizli). Tarayıcıda veya mobil uygulamada kullanacaksanız proje sayfasından izinli sitelere bağlı herkese açık anahtar oluşturun." />
    </>
  );
}
