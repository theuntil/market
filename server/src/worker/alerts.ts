import { statfs } from 'node:fs/promises';
import { db } from '../core/db';
import { K, createSubscriber, redis } from '../core/redis';
import { ALERT_CHANNEL, type AlertEvent } from '../core/alerts';
import { enqueue } from '../core/queues';
import { config } from '../core/config';
import { logger } from '../core/logger';

interface Rule { id: string; name: string; event_type: string; params: any; channels: string[]; contact_ids: string[]; subject: string; enabled: boolean; cooldown_minutes: number; notify_recovery: boolean }
interface Firing { subject: string; title: string; text: string; details?: Record<string, unknown> }

/**
 * Uyarı motoru: koşul kurallarını 30 sn'de bir değerlendirir, olay kurallarını anında işler.
 * Açılan her durum bir "olay kaydı" (incident) olur; düzelince kapanır ve istenirse "düzeldi" mesajı gider.
 */
export class AlertRunner {
  private timer: NodeJS.Timeout | null = null;
  private sub = createSubscriber();

  async start() {
    await this.sub.subscribe(ALERT_CHANNEL);
    this.sub.on('message', (_c, msg) => { try { void this.onEvent(JSON.parse(msg)); } catch { /* yok say */ } });
    this.timer = setInterval(() => void this.evaluate().catch((e) => logger.error({ err: e }, 'Uyarı değerlendirme hatası')), 30_000);
    setTimeout(() => void this.evaluate().catch(() => {}), 15_000);
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    await this.sub.quit().catch(() => {});
  }

  private async rules(type?: string): Promise<Rule[]> {
    return type
      ? db()<Rule[]>`select * from notify_rules where enabled and event_type = ${type}`
      : db()<Rule[]>`select * from notify_rules where enabled`;
  }

  private async onEvent(ev: AlertEvent) {
    const rules = await this.rules(ev.type);
    for (const r of rules) {
      const p = r.params ?? {};
      if (ev.type === 'ip_blocked' && p.level === 'server' && ev.match?.level !== 'server') continue;
      if (ev.type === 'project_limit' && p.projectId && p.projectId !== ev.match?.projectId) continue;
      const key = `${r.id}:${ev.key}`;
      const [inc] = await db()<{ id: string }[]>`insert into incidents (key, type, severity, title, details, resolved_at) values (${key}, ${ev.type}, 'info', ${ev.title}, ${db().json((ev.details ?? {}) as any)}, now()) returning id`;
      if (await this.inCooldown(r, key)) continue;
      await this.notify(r, inc.id, 'fire', ev.title, ev.text, key);
    }
  }

  private async inCooldown(r: Rule, key: string) {
    const k = `mc:alertcd:${key}`;
    const ok = await redis().set(k, '1', 'EX', Math.max(60, r.cooldown_minutes * 60), 'NX');
    return ok !== 'OK';
  }

  private async notify(r: Rule, incidentId: string, kind: 'fire' | 'recover', subject: string, text: string, key: string) {
    await enqueue('notify', kind, { ruleId: r.id, incidentId, kind, subject, text }, { jobId: `${kind}-${key}-${Date.now()}`, attempts: 4, backoff: { type: 'exponential', delay: 20_000 } });
  }

  async evaluate() {
    const rules = await this.rules();
    const conditional = rules.filter((r) => ['provider_down', 'symbol_stale', 'api_errors', 'disk_usage'].includes(r.event_type));
    if (!conditional.length) return;
    const pstat = await redis().hgetall(K.providerStatus);
    const sstat = await redis().hgetall(K.symbolStatus);
    const providers = await db()<{ id: number; name: string; enabled: boolean; kind: string }[]>`select id, name, enabled, kind from providers`;
    const symbols = await db()<{ id: number; code: string; asset_class: string; is_active: boolean }[]>`select id, code, asset_class, is_active from symbols`;
    const now = Date.now();

    for (const r of conditional) {
      const p = r.params ?? {};
      const firing: Firing[] = [];
      if (r.event_type === 'provider_down') {
        const minutes = Number(p.minutes) || 5;
        for (const pr of providers) {
          if (!pr.enabled || (p.providerId && Number(p.providerId) !== pr.id)) continue;
          const s = pstat[String(pr.id)] ? JSON.parse(pstat[String(pr.id)]) : null;
          if (!s) continue;
          // Gönderimli botlar (kendi sunucunuzdaki botlar) eşlenmiş sembolü varsa izlenir
          const hasWork = pr.kind === 'push' ? (s.targets ?? 0) > 0 : (s.stream ?? 0) + (s.poll ?? 0) > 0;
          // Servis yeni başladıysa süre başlangıçtan sayılır (yeniden başlatmada yanlış alarm olmasın)
          const since = Math.max(s.lastOkAt ?? 0, s.startedAt ?? 0);
          const silentFor = now - since;
          if (hasWork && silentFor > minutes * 60_000) {
            const what = s.lastOkAt ? `${Math.round((now - s.lastOkAt) / 60_000)} dakikadır veri vermiyor` : 'başlatıldığından beri hiç veri veremedi';
            firing.push({ subject: `p${pr.id}`, title: `${pr.name} çalışmıyor`, text: `${pr.name} sağlayıcısı ${what}.\nSon hata: ${s.lastError ?? '—'}` });
          }
        }
      } else if (r.event_type === 'symbol_stale') {
        const minutes = Number(p.minutes) || 15;
        const stale: string[] = [];
        for (const sy of symbols) {
          if (!sy.is_active || (p.assetClass && sy.asset_class !== p.assetClass) || (p.symbolId && Number(p.symbolId) !== sy.id)) continue;
          const s = sstat[String(sy.id)] ? JSON.parse(sstat[String(sy.id)]) : null;
          if (s?.status === 'stale' && s.staleSince && now - s.staleSince > minutes * 60_000) stale.push(sy.code);
        }
        if (stale.length >= (Number(p.minCount) || 1)) {
          firing.push({ subject: p.symbolId ? `s${p.symbolId}` : `class:${p.assetClass ?? 'all'}`, title: `${stale.length} pariteye veri gelmiyor`, text: `${minutes} dakikadan uzun süredir veri alamayan pariteler:\n${stale.slice(0, 40).join(', ')}${stale.length > 40 ? ` ve ${stale.length - 40} tane daha` : ''}` });
        }
      } else if (r.event_type === 'api_errors') {
        const minutes = Number(p.minutes) || 5;
        const [row] = await db()<{ total: number; errors: number }[]>`select coalesce(sum(count),0)::int as total, coalesce(sum(count) filter (where status_class = 5),0)::int as errors from usage_minutely where ts > now() - make_interval(mins => ${minutes})`;
        const pct = row.total ? (row.errors / row.total) * 100 : 0;
        if (row.total >= 20 && pct >= (Number(p.percent) || 5)) firing.push({ subject: 'api', title: `API hata oranı %${pct.toFixed(1)}`, text: `Son ${minutes} dakikada ${row.total} isteğin ${row.errors} tanesi sunucu hatasıyla döndü.` });
      } else if (r.event_type === 'disk_usage') {
        try {
          const st = await statfs(config().DATA_DIR);
          const pct = (1 - st.bavail / st.blocks) * 100;
          if (pct >= (Number(p.percent) || 85)) firing.push({ subject: 'disk', title: `Disk %${pct.toFixed(0)} dolu`, text: `Veri diski (${config().DATA_DIR}) %${pct.toFixed(1)} dolu. Saklama sürelerini kısaltmayı veya disk eklemeyi düşünün.` });
        } catch { /* disk okunamadı */ }
      }
      await this.reconcile(r, firing);
    }
  }

  private async reconcile(r: Rule, firing: Firing[]) {
    const sql = db();
    const open = await sql<{ id: string; key: string; title: string }[]>`select id, key, title from incidents where resolved_at is null and key like ${r.id + ':%'}`;
    const openKeys = new Map(open.map((o) => [o.key, o]));
    const firingKeys = new Set<string>();
    for (const f of firing) {
      const key = `${r.id}:${f.subject}`;
      firingKeys.add(key);
      const existing = openKeys.get(key);
      if (existing) {
        await sql`update incidents set last_seen_at = now(), title = ${f.title}, details = ${sql.json({ text: f.text })} where id = ${existing.id}`;
        continue;
      }
      const [inc] = await sql<{ id: string }[]>`insert into incidents (key, type, severity, title, details) values (${key}, ${r.event_type}, 'warning', ${f.title}, ${sql.json({ text: f.text })}) on conflict do nothing returning id`;
      if (inc && !(await this.inCooldown(r, key))) await this.notify(r, inc.id, 'fire', f.title, f.text, key);
    }
    for (const [key, inc] of openKeys) {
      if (firingKeys.has(key)) continue;
      await sql`update incidents set resolved_at = now() where id = ${inc.id}`;
      if (r.notify_recovery) await this.notify(r, inc.id, 'recover', `Düzeldi: ${inc.title}`, `"${inc.title}" durumu sona erdi.`, `${key}:rec`);
    }
  }
}
