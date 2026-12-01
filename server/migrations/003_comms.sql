-- Communication Hub teslim durumları: mesaj kimliği, sağlayıcı hata kodu ve güncellenme zamanı
alter table notify_deliveries add column if not exists message_id text;
alter table notify_deliveries add column if not exists error_code text;
alter table notify_deliveries add column if not exists request_id text;
alter table notify_deliveries add column if not exists idem_key text;
alter table notify_deliveries add column if not exists updated_at timestamptz;
create index if not exists notify_deliveries_message_idx on notify_deliveries(message_id) where message_id is not null;
create index if not exists notify_deliveries_pending_idx on notify_deliveries(ts) where status in ('queued', 'sent');
