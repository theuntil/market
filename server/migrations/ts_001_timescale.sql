-- Yalnızca TimescaleDB eklentisi mevcutsa çalışır (ts_ önekli dosyalar).
create extension if not exists timescaledb;

select create_hypertable('candles_1m', by_range('ts', interval '7 days'), if_not_exists => true, migrate_data => true);
select create_hypertable('candles_1h', by_range('ts', interval '180 days'), if_not_exists => true, migrate_data => true);
select create_hypertable('candles_1d', by_range('ts', interval '3650 days'), if_not_exists => true, migrate_data => true);
select create_hypertable('ticks', by_range('ts', interval '1 day'), if_not_exists => true, migrate_data => true);
select create_hypertable('event_logs', by_range('ts', interval '7 days'), if_not_exists => true, migrate_data => true);
select create_hypertable('usage_minutely', by_range('ts', interval '7 days'), if_not_exists => true, migrate_data => true);
select create_hypertable('metrics_minutely', by_range('ts', interval '7 days'), if_not_exists => true, migrate_data => true);
select create_hypertable('security_events', by_range('ts', interval '7 days'), if_not_exists => true, migrate_data => true);

alter table candles_1m set (timescaledb.compress, timescaledb.compress_segmentby = 'symbol_id', timescaledb.compress_orderby = 'ts desc');
alter table candles_1h set (timescaledb.compress, timescaledb.compress_segmentby = 'symbol_id', timescaledb.compress_orderby = 'ts desc');
alter table ticks set (timescaledb.compress, timescaledb.compress_segmentby = 'symbol_id', timescaledb.compress_orderby = 'ts desc');
alter table usage_minutely set (timescaledb.compress, timescaledb.compress_segmentby = 'project_id', timescaledb.compress_orderby = 'ts desc');
alter table metrics_minutely set (timescaledb.compress, timescaledb.compress_segmentby = 'name', timescaledb.compress_orderby = 'ts desc');
alter table event_logs set (timescaledb.compress, timescaledb.compress_orderby = 'ts desc');

select add_compression_policy('candles_1m', interval '14 days', if_not_exists => true);
select add_compression_policy('candles_1h', interval '180 days', if_not_exists => true);
select add_compression_policy('ticks', interval '1 day', if_not_exists => true);
select add_compression_policy('usage_minutely', interval '7 days', if_not_exists => true);
select add_compression_policy('metrics_minutely', interval '7 days', if_not_exists => true);
select add_compression_policy('event_logs', interval '7 days', if_not_exists => true);
