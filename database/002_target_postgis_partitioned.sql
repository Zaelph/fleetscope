-- SQL | 002_target_postgis_partitioned.sql | PostgreSQL 16 + PostGIS 3.4
BEGIN;
CREATE EXTENSION IF NOT EXISTS postgis;
SET LOCAL TIME ZONE 'UTC';

-- A partitioned UNIQUE must include the partition key. Bind each identity
-- to exactly one timestamp (or to a rejected row) in a global registry.
CREATE TABLE target_keys (
    row_id bigint PRIMARY KEY CHECK (row_id > 0),
    device_id text NOT NULL,
    boot_epoch bigint NOT NULL,
    seq_no bigint NOT NULL,
    event_time_utc timestamptz,
    rejected boolean GENERATED ALWAYS AS (event_time_utc IS NULL) STORED,
    UNIQUE (device_id, boot_epoch, seq_no),
    UNIQUE (row_id, device_id, boot_epoch, seq_no, event_time_utc),
    UNIQUE (row_id, device_id, boot_epoch, seq_no, rejected)
);
CREATE TABLE target_telemetry (
    row_id bigint NOT NULL,
    device_id text NOT NULL,
    boot_epoch bigint NOT NULL,
    seq_no bigint NOT NULL,
    event_time_utc timestamptz NOT NULL CHECK (isfinite(event_time_utc)),
    lat double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
    lon double precision NOT NULL CHECK (lon BETWEEN -180 AND 180),
    speed_kmh double precision NOT NULL CHECK (speed_kmh BETWEEN 0 AND 250),
    position geography(Point,4326) GENERATED ALWAYS AS
        (ST_SetSRID(ST_MakePoint(lon,lat),4326)::geography) STORED,
    PRIMARY KEY (event_time_utc, row_id),
    FOREIGN KEY (row_id, device_id, boot_epoch, seq_no, event_time_utc)
      REFERENCES target_keys(row_id, device_id, boot_epoch, seq_no, event_time_utc)
) PARTITION BY RANGE (event_time_utc);
CREATE INDEX telemetry_gist ON target_telemetry USING gist(position);
CREATE INDEX telemetry_brin ON target_telemetry USING brin(event_time_utc);
CREATE INDEX telemetry_track ON target_telemetry(device_id, event_time_utc DESC, row_id DESC)
    INCLUDE (speed_kmh);

CREATE FUNCTION ensure_telemetry_day(d date) RETURNS void LANGUAGE plpgsql
SET timezone = 'UTC' SET search_path = public, pg_catalog AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(17713, d - DATE '2000-01-01');
    EXECUTE format('CREATE TABLE IF NOT EXISTS %I PARTITION OF target_telemetry
                    FOR VALUES FROM (%L) TO (%L)',
                    'telemetry_'||to_char(d,'YYYYMMDD'), d::timestamptz, (d+1)::timestamptz);
END $$;
SELECT ensure_telemetry_day(current_date + i) FROM generate_series(0,6) AS i;

CREATE TABLE target_quarantine (
    row_id bigint PRIMARY KEY,
    device_id text NOT NULL,
    boot_epoch bigint NOT NULL,
    seq_no bigint NOT NULL,
    reason text NOT NULL CHECK (reason IN ('INVALID_TIME','OUT_OF_RANGE','INVALID_COORD','INVALID_SPEED')),
    rejected boolean GENERATED ALWAYS AS (true) STORED,
    FOREIGN KEY (row_id, device_id, boot_epoch, seq_no, rejected)
        REFERENCES target_keys(row_id, device_id, boot_epoch, seq_no, rejected)
);
CREATE TABLE geofences (
    zone_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL UNIQUE,
    kind text NOT NULL CHECK (kind IN ('hub','industrial','speed','restricted')),
    limit_kmh smallint CHECK (limit_kmh > 0),
    boundary geometry(Polygon,4326) NOT NULL CHECK (ST_IsValid(boundary) AND NOT ST_IsEmpty(boundary)),
    CHECK ((kind='speed') = (limit_kmh IS NOT NULL))
);
CREATE INDEX geofences_gist ON geofences USING gist(boundary);
CREATE TABLE routes (
    route_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    path geometry(LineString,4326) NOT NULL CHECK (ST_IsValid(path) AND NOT ST_IsEmpty(path))
);
CREATE INDEX routes_gist ON routes USING gist((path::geography));

-- Invoke once per transaction. Source is a frozen, row_id-ordered snapshot.
CREATE FUNCTION migrate_batch(batch_size integer DEFAULT 10000) RETURNS bigint
LANGUAGE plpgsql SET timezone = 'UTC' AS $$
DECLARE
    lo bigint;
    hi bigint;
    d date;
BEGIN
    IF batch_size IS NULL OR batch_size < 1 THEN RAISE EXCEPTION 'invalid batch_size'; END IF;
    SELECT last_row_id INTO STRICT lo FROM migration_checkpoints WHERE job='legacy' FOR UPDATE;
    SELECT max(row_id) INTO hi FROM
        (SELECT row_id FROM legacy_gps_raw WHERE row_id>lo ORDER BY row_id LIMIT batch_size) s;
    IF hi IS NULL THEN RETURN NULL; END IF;
    FOR d IN SELECT DISTINCT event_time_utc::date FROM legacy_normalized
             WHERE row_id>lo AND row_id<=hi AND reason IS NULL ORDER BY 1 LOOP
        PERFORM ensure_telemetry_day(d);
    END LOOP;
    WITH batch AS MATERIALIZED (
        SELECT DISTINCT ON (device_id,boot_epoch,seq_no) *
        FROM legacy_normalized WHERE row_id>lo AND row_id<=hi
        ORDER BY device_id,boot_epoch,seq_no,row_id
    ), claimed AS (
        INSERT INTO target_keys(row_id,device_id,boot_epoch,seq_no,event_time_utc)
        SELECT row_id,device_id,boot_epoch,seq_no,
               CASE WHEN reason IS NULL THEN event_time_utc END FROM batch
        ON CONFLICT(device_id,boot_epoch,seq_no) DO NOTHING RETURNING row_id
    ), quarantined AS (
        INSERT INTO target_quarantine(row_id,device_id,boot_epoch,seq_no,reason)
        SELECT row_id,device_id,boot_epoch,seq_no,reason
        FROM batch JOIN claimed USING(row_id) WHERE reason IS NOT NULL
    )
    INSERT INTO target_telemetry(row_id,device_id,boot_epoch,seq_no,event_time_utc,lat,lon,speed_kmh)
    SELECT row_id,device_id,boot_epoch,seq_no,event_time_utc,lat,lon,speed_kmh
    FROM batch JOIN claimed USING(row_id) WHERE reason IS NULL ORDER BY event_time_utc,row_id;
    UPDATE migration_checkpoints SET last_row_id=hi WHERE job='legacy';
    RETURN hi;
END $$;
COMMIT;
