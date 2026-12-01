/**
 * Acil durum ve bakım komutları. Sunucuda, çalışan bir konteynerin içinde kullanılır:
 *
 *   docker exec -it <admin-konteyneri> node dist/cli.js <komut> [argümanlar]
 *
 * Komutlar Türkçe çıktı verir ve yalnızca DATABASE_URL, REDIS_URL, MASTER_KEY ortam değişkenlerine ihtiyaç duyar.
 */
process.env.MC_SERVICE = 'cli';
process.env.LOG_LEVEL ??= 'warn';

import { db, migrate, waitForDb, closeDb } from './core/db';
import { K, redis } from './core/redis';
import { randomCode } from './core/crypto';
import { normalizeIp } from './core/ip';
import { liftBlock } from './core/blocks';
import { getSettings, updateSettings } from './core/settings';
import { clearLoginLocks, hashPassword } from './admin/auth';
import { ensureSetupToken } from './admin/routes/auth';
import { audit } from './admin/audit';
import { sweepOrphanFiles } from './worker/maintenance';

const HELP = `MarketCore komut satırı

Kullanım: node dist/cli.js <komut> [argümanlar]

  reset-admin <e-posta>     Geçici şifre verir, iki adımlı doğrulamayı ve kilidi kaldırır, oturumları kapatır
  unblock <ip>              IP adresinin tüm aktif engellerini kaldırır (sunucu engeli varsa IP API'den de)
  clear-admin-allowlist     Panel IP kısıtlamasını kaldırır (kendinizi dışarıda bıraktıysanız)
  disable-2fa-requirement   "İki adımlı doğrulama zorunlu" ayarını kapatır
  setup-code                İlk kurulum kodunu gösterir (henüz kullanıcı yoksa)
  migrate                   Veritabanı migrasyonlarını uygular
  status                    Servislerin ve verinin kısa durumunu gösterir
  clean-files               Hiçbir yerde kullanılmayan yüklemeleri (eski logolar) siler
  help                      Bu yardımı gösterir
`;

const out = (s = '') => process.stdout.write(`${s}\n`);
const fail = (s: string): never => { process.stderr.write(`Hata: ${s}\n`); process.exit(1); };

async function resetAdmin(email?: string) {
  if (!email) fail('E-posta adresi gerekli: reset-admin kisi@alanadi.com');
  const sql = db();
  const [u] = await sql<any[]>`select id, email, name from users where email = ${email!.toLowerCase()}`;
  if (!u) fail(`${email} adresli kullanıcı bulunamadı`);
  const temp = `${randomCode(4)}-${randomCode(4)}-${randomCode(4)}`.toLowerCase() + '!A1';
  await sql`update users set password_hash = ${await hashPassword(temp)}, must_change_password = true, failed_logins = 0, locked_until = null,
    totp_enabled = false, totp_secret_enc = null, recovery_codes = '{}', status = 'active' where id = ${u.id}`;
  const r = await sql`update sessions set revoked_at = now() where user_id = ${u.id} and revoked_at is null`;
  await clearLoginLocks(u.id);
  await audit(null, 'user.cli_reset', { type: 'user', id: u.id, name: u.email }, null, { sessions: r.count });
  out(`${u.name} <${u.email}> sıfırlandı.`);
  out(`Geçici şifre: ${temp}`);
  out('İlk girişte yeni şifre belirlenmesi ve (zorunluysa) iki adımlı doğrulamanın yeniden kurulması istenecek.');
}

async function unblock(ipArg?: string) {
  const ip = normalizeIp(ipArg);
  if (!ip) fail('Geçerli bir IP adresi girin: unblock 203.0.113.10');
  const rows = await db()<{ id: string }[]>`select id from ip_blocks where ip = ${ip!} and lifted_at is null`;
  for (const b of rows) await liftBlock(b.id, null, 'Komut satırından kaldırıldı');
  // Kayıt dışı kalmış bir anahtar varsa da temizle
  await redis().srem(K.blockSet, ip!);
  await redis().del(K.ipBlock(ip!));
  await redis().publish(K.security, JSON.stringify({ t: 'unblock', ip }));
  out(rows.length ? `${ip} için ${rows.length} engel kaldırıldı.` : `${ip} için aktif engel kaydı yoktu; önbellek temizlendi.`);
}

async function clearAllowlist() {
  const s = await getSettings('security');
  if (!s.adminIpAllowlist.length) return out('Panel IP kısıtlaması zaten kapalı.');
  await updateSettings('security', { adminIpAllowlist: [] }, null);
  await audit(null, 'settings.cli_clear_allowlist', { type: 'settings', id: 'security' }, { adminIpAllowlist: { from: s.adminIpAllowlist, to: [] } });
  out(`Panel IP kısıtlaması kaldırıldı (${s.adminIpAllowlist.length} kayıt silindi).`);
}

async function disable2faRequirement() {
  await updateSettings('security', { require2fa: false }, null);
  await audit(null, 'settings.cli_disable_2fa_requirement', { type: 'settings', id: 'security' });
  out('"İki adımlı doğrulama zorunlu" ayarı kapatıldı.');
}

async function setupCode() {
  const token = await ensureSetupToken();
  out(token ? `İlk kurulum kodu: ${token}` : 'Kurulum tamamlanmış; en az bir kullanıcı var. Kurulum kodu kullanılamaz.');
}

async function status() {
  const sql = db();
  const [c] = await sql<any[]>`select (select count(*)::int from users) as users, (select count(*)::int from symbols where is_active) as symbols,
    (select count(*)::int from providers where enabled) as providers, (select count(*)::int from projects) as projects,
    (select count(*)::int from ip_blocks where lifted_at is null) as blocks, pg_size_pretty(pg_database_size(current_database())) as size`;
  out(`Kullanıcı: ${c.users} · Aktif parite: ${c.symbols} · Açık sağlayıcı: ${c.providers} · Proje: ${c.projects} · Aktif engel: ${c.blocks} · Veritabanı: ${c.size}`);
  const keys: string[] = [];
  let cursor = '0';
  do {
    const [next, batch] = await redis().scan(cursor, 'MATCH', K.heartbeatPattern, 'COUNT', 200);
    cursor = next;
    keys.push(...batch);
  } while (cursor !== '0');
  const now = Date.now();
  const beats = keys.length ? (await redis().mget(...keys)).filter(Boolean).map((v) => JSON.parse(v!)) : [];
  if (!beats.length) out('  Çalışan servis sinyali yok.');
  for (const h of beats) {
    const age = Math.round((now - h.at) / 1000);
    out(`  ${String(h.svc).padEnd(8)} ${String(h.instance ?? '').padEnd(28)} ${age < 15 ? 'çalışıyor' : `${age} sn önce görüldü`}${h.leader ? ' (lider)' : ''}`);
  }
}

async function main() {
  const [cmd, arg] = process.argv.slice(2);
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') { out(HELP); return; }
  await waitForDb();
  switch (cmd) {
    case 'reset-admin': await resetAdmin(arg); break;
    case 'unblock': await unblock(arg); break;
    case 'clear-admin-allowlist': await clearAllowlist(); break;
    case 'disable-2fa-requirement': await disable2faRequirement(); break;
    case 'setup-code': await setupCode(); break;
    case 'migrate': await migrate(); out('Migrasyonlar uygulandı.'); break;
    case 'status': await status(); break;
    case 'clean-files': { const r = await sweepOrphanFiles(); out(`${r.files} kullanılmayan dosya silindi (${(r.bytes / 1024 / 1024).toFixed(1)} MB).`); break; }
    default: fail(`Bilinmeyen komut: ${cmd}\n\n${HELP}`);
  }
}

main()
  .then(async () => { await closeDb().catch(() => {}); redis().disconnect(); process.exit(0); })
  .catch((e) => fail((e as Error).message));
