-- SQL | 001_legacy_schema.sql | PostgreSQL 16
BEGIN;
SET LOCAL TIME ZONE 'UTC';
CREATE TABLE legacy_gps_raw (
    row_id bigint PRIMARY KEY CHECK (row_id > 0),
    device_id text NOT NULL,
    boot_epoch bigint NOT NULL,
    seq_no bigint NOT NULL,
    event_local text NOT NULL,
    lat_raw text NOT NULL,
    lon_raw text NOT NULL,
    speed_raw text NOT NULL
);
CREATE INDEX legacy_packet_idx ON legacy_gps_raw(device_id, boot_epoch, seq_no, row_id);
CREATE TABLE migration_checkpoints (
    job text PRIMARY KEY,
    last_row_id bigint NOT NULL CHECK (last_row_id >= 0)
);
INSERT INTO migration_checkpoints VALUES ('legacy', 0);

CREATE FUNCTION legacy_number(raw text) RETURNS double precision
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
    SELECT CASE WHEN raw ~ '^[+-]?[0-9]+([.,][0-9]+)?$'
                 AND pg_input_is_valid(replace(raw, ',', '.'), 'double precision')
                THEN replace(raw, ',', '.')::double precision END
$$;

CREATE VIEW legacy_normalized AS
WITH parsed AS (
    SELECT row_id, device_id, boot_epoch, seq_no,
           CASE WHEN event_local ~ '^[0-9]{2}\.[0-9]{2}\.[0-9]{4} ([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]$'
                THEN substr(event_local,7,4)||'-'||substr(event_local,4,2)||'-'||
                     left(event_local,2)||substr(event_local,11) END AS stamp,
           legacy_number(lat_raw) AS lat, legacy_number(lon_raw) AS lon,
           legacy_number(speed_raw) AS speed_kmh
    FROM legacy_gps_raw
), typed AS (
    SELECT *, CASE WHEN pg_input_is_valid(stamp, 'timestamp')
                   THEN stamp::timestamp AT TIME ZONE INTERVAL '+03:00' END AS event_time_utc
    FROM parsed
)
SELECT row_id, device_id, boot_epoch, seq_no, event_time_utc, lat, lon, speed_kmh,
       CASE WHEN event_time_utc IS NULL THEN 'INVALID_TIME'
            WHEN event_time_utc < '2020-01-01 00:00:00+00'::timestamptz OR
                 event_time_utc >= '2030-01-01 00:00:00+00'::timestamptz THEN 'OUT_OF_RANGE'
            WHEN lat IS NULL OR lon IS NULL OR abs(lat)>90 OR abs(lon)>180 THEN 'INVALID_COORD'
            WHEN speed_kmh IS NULL OR speed_kmh NOT BETWEEN 0 AND 250 THEN 'INVALID_SPEED'
       END AS reason
FROM typed;
COMMIT;
