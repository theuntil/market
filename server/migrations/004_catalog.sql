-- Birleşik sağlayıcı kataloğu
-- Sağlayıcıların sembol listeleri tek tabloda toplanır. Parite eklerken aranır, kaynaklar buradan
-- otomatik bağlanır; kullanıcının sağlayıcıdaki sembol adını bilmesi gerekmez.
create table if not exists catalog_items (
  provider_id smallint not null references providers(id) on delete cascade,
  provider_symbol text not null,
  code text not null,
  name text not null default '',
  asset_class text not null default 'other',
  base text not null default '',
  quote text not null default '',
  exchange text not null default '',
  country text not null default '',
  precision smallint,
  -- list: sağlayıcının tam listesinden; search: aramada bulundu (listesi olmayan sağlayıcılar)
  origin text not null default 'list' check (origin in ('list', 'search')),
  seen_at timestamptz not null default now(),
  primary key (provider_id, provider_symbol)
);
create index if not exists catalog_items_code_idx on catalog_items (code);
create index if not exists catalog_items_code_trgm on catalog_items using gin (code gin_trgm_ops);
create index if not exists catalog_items_name_trgm on catalog_items using gin (name gin_trgm_ops);

-- Sağlayıcı başına son katalog eşitlemesi
create table if not exists catalog_sync (
  provider_id smallint primary key references providers(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'running', 'ok', 'error', 'unsupported')),
  items int not null default 0,
  attached int not null default 0,
  error text,
  requested_at timestamptz,
  synced_at timestamptz,
  duration_ms int
);
