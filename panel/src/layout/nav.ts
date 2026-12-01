import { I, type IconData } from '../ui/icons';

export interface NavItem { to: string; label: string; icon: IconData; perm: string; desc?: string }
export interface NavGroup { label: string; items: NavItem[] }

export const NAV: NavGroup[] = [
  { label: '', items: [{ to: '/', label: 'Genel bakış', icon: I.home, perm: 'dashboard.view', desc: 'Canlı durum ve özet' }] },
  {
    label: 'Veri', items: [
      { to: '/pariteler', label: 'Pariteler', icon: I.coins, perm: 'symbols.view', desc: 'Döviz, kripto, borsa ve diğer varlıklar' },
      { to: '/kurlar', label: 'Kurlar', icon: I.dollar, perm: 'symbols.view', desc: 'Dolar, euro, altın, bitcoin kaç TL; çevirici' },
      { to: '/piyasalar', label: 'Piyasalar', icon: I.clock, perm: 'symbols.view', desc: 'Açılış-kapanış saatleri, tatiller, anlık durum' },
      { to: '/gecmis', label: 'Geçmiş veriler', icon: I.archive, perm: 'symbols.view', desc: 'Mum arşivi, eksik geçmiş ve indirme kuyruğu' },
      { to: '/saglayicilar', label: 'Sağlayıcılar', icon: I.plug, perm: 'providers.view', desc: 'Veri kaynakları ve öncelik sırası' },
      { to: '/haberler', label: 'Haberler', icon: I.news, perm: 'news.view', desc: 'Haber kaynakları ve akış' },
    ],
  },
  { label: 'Erişim', items: [{ to: '/projeler', label: 'Projeler', icon: I.key, perm: 'projects.view', desc: 'API anahtarları ve limitler' }] },
  {
    label: 'İzleme', items: [
      { to: '/istatistikler', label: 'İstatistikler', icon: I.analytics, perm: 'stats.view', desc: 'İstekler, veri akışı, depolama' },
      { to: '/sistem', label: 'Sistem durumu', icon: I.server, perm: 'dashboard.view', desc: 'Servisler, kuyruklar, yedekler' },
      { to: '/loglar', label: 'Loglar', icon: I.list, perm: 'logs.view', desc: 'Olay günlüğü (canlı)' },
    ],
  },
  {
    label: 'Güvenlik', items: [
      { to: '/guvenlik', label: 'Engelleme', icon: I.shield, perm: 'security.view', desc: 'IP engelleri ve akıllı koruma' },
      { to: '/denetim', label: 'Denetim kaydı', icon: I.checklist, perm: 'audit.view', desc: 'Kim, ne zaman, neyi değiştirdi' },
    ],
  },
  {
    label: 'Yönetim', items: [
      { to: '/bildirimler', label: 'Bildirimler', icon: I.bell, perm: 'notifications.view', desc: 'Uyarı kuralları ve kişiler' },
      { to: '/kullanicilar', label: 'Kullanıcılar', icon: I.users, perm: 'users.view', desc: 'Panel kullanıcıları ve roller' },
      { to: '/ayarlar', label: 'Ayarlar', icon: I.settings, perm: 'settings.view', desc: 'Genel, güvenlik, depolama, iletişim' },
    ],
  },
];

const byPath = (to: string) => NAV.flatMap((g) => g.items).find((i) => i.to === to)!;
/** Mobil alt sekmeler (geri kalanlar "Menü"de) */
export const TABS: NavItem[] = ['/', '/pariteler', '/saglayicilar', '/projeler'].map(byPath);
