-- SQL | 003_timescaledb_hypertable.sql | TimescaleDB 2.15 analytical projection
BEGIN;
CREATE EXTENSION IF NOT EXISTS timescaledb;
CREATE TABLE telemetry_series (
    event_time_utc timestamptz NOT NULL,
    row_id bigint NOT NULL,
    device_id text NOT NULL,
    speed_kmh double precision NOT NULL CHECK (speed_kmh BETWEEN 0 AND 250),
    PRIMARY KEY (event_time_utc,row_id)
);
SELECT create_hypertable('telemetry_series', by_range('event_time_utc', INTERVAL '1 day'));
CREATE INDEX series_track ON telemetry_series(device_id, event_time_utc DESC);
ALTER TABLE telemetry_series SET (
    timescaledb.compress,
    timescaledb.compress_segmentby = 'device_id',
    timescaledb.compress_orderby = 'event_time_utc DESC,row_id'
);
SELECT add_compression_policy('telemetry_series', INTERVAL '14 days');
SELECT add_retention_policy('telemetry_series', INTERVAL '180 days');

-- The partitioned ledger is authoritative. Retention affects only this copy.
CREATE FUNCTION sync_series() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP <> 'INSERT' THEN
        DELETE FROM telemetry_series WHERE event_time_utc=OLD.event_time_utc AND row_id=OLD.row_id;
    END IF;
    IF TG_OP <> 'DELETE' THEN
        INSERT INTO telemetry_series VALUES (NEW.event_time_utc,NEW.row_id,NEW.device_id,NEW.speed_kmh);
    END IF;
    RETURN NULL;
END $$;
CREATE TRIGGER series_writer AFTER INSERT OR UPDATE OR DELETE ON target_telemetry
    FOR EACH ROW EXECUTE FUNCTION sync_series();
INSERT INTO telemetry_series SELECT event_time_utc,row_id,device_id,speed_kmh FROM target_telemetry;

CREATE MATERIALIZED VIEW telemetry_hourly_stats WITH (timescaledb.continuous) AS
SELECT time_bucket(INTERVAL '1 hour',event_time_utc) AS bucket, device_id,
       count(*) AS packets, avg(speed_kmh) AS avg_speed_kmh, max(speed_kmh) AS max_speed_kmh
FROM telemetry_series GROUP BY 1,2 WITH NO DATA;
SELECT add_continuous_aggregate_policy('telemetry_hourly_stats',
    start_offset => INTERVAL '7 days', end_offset => INTERVAL '1 hour',
    schedule_interval => INTERVAL '15 minutes');
COMMIT;
