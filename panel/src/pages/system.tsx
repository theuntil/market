import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { downloadFile, get, post, ApiError } from '../lib/api';
import { useCan } from '../lib/session';
import { ago, duration, fmtBytes, fmtDateTime, fmtNum } from '../lib/format';
import { Badge, Button, Card, Group, PageHeader, Row, Skeleton, Status } from '../ui/core';
import { Icon, I } from '../ui/icons';

const SVC: Record<string, string> = { admin: 'Yönetim paneli', gateway: 'Dış API', worker: 'Veri motoru' };
const QUEUE: Record<string, string> = { backfill: 'Geçmiş doldurma', ipapi: 'IP engelleme senkronu', notify: 'Bildirim gönderimi', maintenance: 'Bakım ve yedek' };

export default function System() {
  const can = useCan();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['system'], queryFn: () => get('/api/system/status'), refetchInterval: 5000 });
  const backups = useQuery({ queryKey: ['backups'], queryFn: () => get<any[]>('/api/system/backups'), enabled: can('system.manage'), refetchInterval: 15_000 });
  const backup = useMutation({ mutationFn: () => post('/api/system/backup'), onSuccess: () => { toast.success('Yedekleme başlatıldı'); setTimeout(() => void qc.invalidateQueries({ queryKey: ['backups'] }), 2000); }, onError: (e: ApiError) => e.code !== 'SUDO_CANCELLED' && toast.error(e.message) });
  const retry = useMutation({ mutationFn: (name: string) => post(`/api/system/queues/${name}/retry`), onSuccess: (r: any) => toast.success(`${r.count} iş yeniden denenecek`), onError: (e: ApiError) => toast.error(e.message) });
  const d = q.data;
  const worker = d?.services.find((s: any) => s.svc === 'worker' && s.leader);
  return (
    <>
      <PageHeader title="Sistem durumu" subtitle="Servisler, iş kuyrukları, veritabanı ve yedekler. 5 saniyede bir yenilenir." />
      {!d ? <Skeleton className="h-72" /> : (
        <div className="flex flex-col gap-7">
          {!worker && <div className="flex gap-3 rounded-2xl bg-down-soft p-4 text-[14px]"><Icon icon={I.alert} size={20} className="text-down shrink-0" /><div><b className="text-down">Veri motoru çalışmıyor.</b> Canlı fiyatlar güncellenmiyor. Dokploy'da worker servisinin loglarını kontrol edin.</div></div>}
          <Group title="Servisler">
            {d.services.map((s: any) => (
              <Row key={`${s.svc}-${s.instance}`} leading={<span className="flex h-10 w-10 items-center justify-center rounded-full bg-surface-2 text-ink-2"><Icon icon={s.svc === 'worker' ? I.cpu : s.svc === 'gateway' ? I.api : I.computer} size={20} /></span>}
                title={<span className="flex items-center gap-2">{SVC[s.svc] ?? s.svc}{s.leader && <Badge tone="info">Lider</Badge>}</span>}
                subtitle={`${s.instance} · ${duration((Date.now() - s.startedAt) / 1000)} çalışıyor · ${s.rssMb} MB${s.wsConnections != null ? ` · ${fmtNum(s.wsConnections)} bağlantı` : ''}${s.engine ? ` · ${fmtNum(s.engine.ticksPerSec)} fiyat/sn` : ''}`}
                trailing={<Status tone={Date.now() - s.at < 15_000 ? 'good' : 'bad'} label={Date.now() - s.at < 15_000 ? 'Çalışıyor' : ago(s.at)} pulse />} />
            ))}
          </Group>
          <Group title="İş kuyrukları">
            {Object.entries(d.queues).map(([name, c]: [string, any]) => (
              <Row key={name} title={QUEUE[name] ?? name} subtitle={c ? `${fmtNum(c.waiting)} sırada · ${fmtNum(c.active)} çalışıyor · ${fmtNum(c.delayed)} ertelendi · ${fmtNum(c.completed)} tamamlandı` : 'Okunamadı'}
                trailing={c?.failed ? <span className="flex items-center gap-2"><Badge tone="bad">{c.failed} başarısız</Badge>{can('system.manage') && <Button size="sm" variant="secondary" onClick={() => retry.mutate(name)}>Tekrar dene</Button>}</span> : <Status tone="good" label="Temiz" />} />
            ))}
          </Group>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <Card><div className="flex items-center gap-2 text-[13px] font-semibold text-ink-2"><Icon icon={I.database} size={17} />PostgreSQL</div><div className="mt-2 text-[22px] font-extrabold">{fmtBytes(d.database.size)}</div><div className="text-[12.5px] text-ink-3">{String(d.database.version).match(/PostgreSQL [\d.]+/)?.[0] ?? d.database.version} · {d.database.connections} bağlantı · {d.database.timescale ? 'TimescaleDB açık' : 'TimescaleDB yok'}</div></Card>
            <Card><div className="flex items-center gap-2 text-[13px] font-semibold text-ink-2"><Icon icon={I.zap} size={17} />Redis</div><div className="mt-2 text-[22px] font-extrabold">{fmtBytes(d.redis.usedMemory)}</div><div className="text-[12.5px] text-ink-3">Sürüm {d.redis.version} · {d.redis.clients} istemci · {duration(d.redis.uptime)}</div></Card>
            <Card><div className="flex items-center gap-2 text-[13px] font-semibold text-ink-2"><Icon icon={I.disk} size={17} />Disk</div><div className="mt-2 text-[22px] font-extrabold">{d.disk ? `${fmtBytes(d.disk.free)} boş` : '—'}</div><div className="text-[12.5px] text-ink-3">{d.disk ? `${fmtBytes(d.disk.total)} toplam · ${d.disk.path}` : ''}</div></Card>
          </div>
          {can('system.manage') && (
            <Group title="Yedekler" action={<Button size="sm" variant="ghost" icon={I.archive} loading={backup.isPending} onClick={() => backup.mutate()}>Şimdi yedekle</Button>}
              footer="Günlük yedek saati ve saklama süresi Ayarlar → Yedekleme bölümündedir. R2 gizli bucket tanımlıysa yedekler oraya yazılır.">
              {!backups.data?.length ? <div className="px-4 py-6 text-center text-[14px] text-ink-2">Henüz yedek yok.</div> : backups.data.map((b) => (
                <Row key={b.id} title={fmtDateTime(b.started_at)} subtitle={b.status === 'done' ? `${fmtBytes(Number(b.size))} · ${b.driver === 'r2' ? 'Cloudflare R2' : 'Yerel disk'}` : b.error ?? 'Çalışıyor…'}
                  trailing={b.status === 'done' ? <Button size="sm" variant="ghost" icon={I.download} onClick={() => downloadFile(`/api/system/backups/${b.id}/download`, String(b.key).split('/').pop() ?? 'yedek.dump').catch((e) => toast.error(e.message))}>İndir</Button> : <Status tone={b.status === 'failed' ? 'bad' : 'info'} label={b.status === 'failed' ? 'Başarısız' : 'Çalışıyor'} />} />
              ))}
            </Group>
          )}
        </div>
      )}
    </>
  );
}
