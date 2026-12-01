/** Yetki listesi. Panel rol matrisi bu listeden oluşturulur. */
export const PERMISSION_GROUPS = [
  { id: 'dashboard', label: 'Genel Bakış', items: [{ id: 'dashboard.view', label: 'Görüntüle' }] },
  {
    id: 'symbols', label: 'Pariteler', items: [
      { id: 'symbols.view', label: 'Görüntüle' },
      { id: 'symbols.edit', label: 'Ekle / düzenle' },
      { id: 'symbols.delete', label: 'Sil' },
    ],
  },
  {
    id: 'providers', label: 'Sağlayıcılar', items: [
      { id: 'providers.view', label: 'Görüntüle' },
      { id: 'providers.edit', label: 'Ekle / düzenle' },
      { id: 'providers.secrets', label: 'API anahtarlarını değiştir' },
    ],
  },
  {
    id: 'projects', label: 'Projeler', items: [
      { id: 'projects.view', label: 'Görüntüle' },
      { id: 'projects.edit', label: 'Ekle / düzenle' },
      { id: 'projects.keys', label: 'API anahtarı yönet' },
    ],
  },
  { id: 'news', label: 'Haberler', items: [{ id: 'news.view', label: 'Görüntüle' }, { id: 'news.edit', label: 'Yönet' }] },
  { id: 'stats', label: 'İstatistikler', items: [{ id: 'stats.view', label: 'Görüntüle' }] },
  { id: 'logs', label: 'Loglar', items: [{ id: 'logs.view', label: 'Görüntüle' }] },
  { id: 'security', label: 'Güvenlik', items: [{ id: 'security.view', label: 'Görüntüle' }, { id: 'security.edit', label: 'Engelle / ayarla' }] },
  { id: 'notifications', label: 'Bildirimler', items: [{ id: 'notifications.view', label: 'Görüntüle' }, { id: 'notifications.edit', label: 'Yönet' }] },
  { id: 'users', label: 'Kullanıcılar', items: [{ id: 'users.view', label: 'Görüntüle' }, { id: 'users.edit', label: 'Yönet' }, { id: 'roles.edit', label: 'Rolleri yönet' }] },
  { id: 'audit', label: 'Denetim kaydı', items: [{ id: 'audit.view', label: 'Görüntüle' }] },
  { id: 'settings', label: 'Ayarlar', items: [{ id: 'settings.view', label: 'Görüntüle' }, { id: 'settings.edit', label: 'Değiştir' }] },
  { id: 'system', label: 'Sistem', items: [{ id: 'system.manage', label: 'Yedek ve bakım' }] },
] as const;

export const ALL_PERMISSIONS: string[] = PERMISSION_GROUPS.flatMap((g) => g.items.map((i) => i.id));

export function hasPermission(perms: readonly string[], needed: string): boolean {
  return perms.includes('*') || perms.includes(needed);
}

export function sanitizePermissions(perms: string[]): string[] {
  if (perms.includes('*')) return ['*'];
  const valid = new Set(ALL_PERMISSIONS);
  return [...new Set(perms.filter((p) => valid.has(p)))];
}
