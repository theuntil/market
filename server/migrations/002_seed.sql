-- Varsayılan roller ve varlık sınıfları
insert into roles (name, description, permissions, is_system) values
  ('Süper Yönetici', 'Tüm yetkiler. Silinemez.', array['*'], true),
  ('Yönetici', 'Kullanıcı ve rol yönetimi hariç her şey.', array[
    'dashboard.view','symbols.view','symbols.edit','symbols.delete','providers.view','providers.edit','providers.secrets',
    'projects.view','projects.edit','projects.keys','news.view','news.edit','stats.view','logs.view','security.view','security.edit',
    'notifications.view','notifications.edit','users.view','audit.view','settings.view','settings.edit','system.manage'], true),
  ('Editör', 'Parite, sağlayıcı içeriği ve haber yönetimi.', array[
    'dashboard.view','symbols.view','symbols.edit','providers.view','news.view','news.edit','stats.view','logs.view','projects.view'], true),
  ('İzleyici', 'Yalnızca görüntüleme.', array[
    'dashboard.view','symbols.view','providers.view','projects.view','news.view','stats.view','logs.view','security.view','notifications.view','audit.view','settings.view'], true);

insert into asset_classes (id, name, sort, stale_after_seconds, session, timezone) values
  ('crypto',    'Kripto',        1,  90,  '24x7', 'UTC'),
  ('forex',     'Döviz',         2,  300, '7@17:00-24:00,1234@00:00-24:00,5@00:00-17:00', 'America/New_York'),
  ('metal',     'Değerli Metal', 3,  300, '7@18:00-24:00,1234@00:00-17:00,1234@18:00-24:00,5@00:00-17:00', 'America/New_York'),
  ('stock',     'Hisse',         4,  300, '12345@09:30-16:00', 'America/New_York'),
  ('bist',      'Borsa İstanbul',5,  300, '12345@10:00-18:10', 'Europe/Istanbul'),
  ('index',     'Endeks',        6,  300, '12345@09:30-16:00', 'America/New_York'),
  ('commodity', 'Emtia',         7,  600, '7@18:00-24:00,1234@00:00-17:00,1234@18:00-24:00,5@00:00-17:00', 'America/New_York'),
  ('etf',       'ETF',           8,  300, '12345@09:30-16:00', 'America/New_York'),
  ('fund',      'Fon',           9,  86400, '12345@09:00-18:00', 'Europe/Istanbul'),
  ('bond',      'Tahvil/Faiz',   10, 3600, '12345@00:00-24:00', 'UTC'),
  ('futures',   'Vadeli',        11, 600, '7@18:00-24:00,1234@00:00-24:00,5@00:00-17:00', 'America/New_York'),
  ('macro',     'Makro Veri',    12, 2678400, '24x7', 'Europe/Istanbul'),
  ('other',     'Diğer',         13, 600, '24x7', 'UTC');
