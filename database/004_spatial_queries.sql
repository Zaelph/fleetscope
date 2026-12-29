-- SQL | 004_spatial_queries.sql | PostgreSQL 16 + PostGIS, one consistent audit snapshot
BEGIN ISOLATION LEVEL REPEATABLE READ;
SET LOCAL TIME ZONE 'UTC';

SELECT t.row_id, z.zone_id, z.name, z.limit_kmh
FROM target_telemetry t JOIN geofences z ON ST_Covers(z.boundary,t.position::geometry)
ORDER BY t.row_id,z.zone_id LIMIT 100;

-- Closest point in a local metric CRS for central/eastern Tatarstan.
SELECT t.row_id, r.route_id,
       ST_Transform(ST_ClosestPoint(m.line,m.pt),4326) AS closest,
       ST_LineLocatePoint(m.line,m.pt) AS fraction,
       ST_Distance(t.position,r.path::geography) AS distance_m
FROM target_telemetry t JOIN routes r ON ST_DWithin(t.position,r.path::geography,500)
CROSS JOIN LATERAL (SELECT ST_Transform(r.path,32639) AS line,
                            ST_Transform(t.position::geometry,32639) AS pt) m
ORDER BY t.row_id,r.route_id LIMIT 100;

SELECT device_id, event_time_utc::date AS utc_day,
       ST_MakeLine(position::geometry ORDER BY event_time_utc,row_id) AS track
FROM target_telemetry GROUP BY 1,2 HAVING count(*)>1 ORDER BY 1,2 LIMIT 100;

CREATE TEMP VIEW audit_source AS
SELECT DISTINCT ON (device_id,boot_epoch,seq_no) *
FROM legacy_normalized ORDER BY device_id,boot_epoch,seq_no,row_id;
CREATE TEMP VIEW audit_target AS
SELECT row_id,device_id,boot_epoch,seq_no,event_time_utc,lat,lon,speed_kmh,NULL::text AS reason
FROM target_telemetry
UNION ALL
SELECT row_id,device_id,boot_epoch,seq_no,NULL,NULL,NULL,NULL,reason FROM target_quarantine;

WITH counts AS (
    SELECT (SELECT count(*) FROM legacy_gps_raw) AS source_total,
           (SELECT count(*) FROM audit_source) AS distinct_keys,
           (SELECT count(*) FROM target_telemetry) AS valid,
           (SELECT count(*) FROM target_quarantine) AS quarantined
)
SELECT source_total,source_total-distinct_keys AS deduped,valid,quarantined,
       distinct_keys=valid+quarantined AS ok FROM counts;

WITH s AS (SELECT row_id,device_id,boot_epoch,seq_no,reason FROM audit_source),
     t AS (SELECT row_id,device_id,boot_epoch,seq_no,reason FROM audit_target)
SELECT 'missing_in_target' AS issue, x.* FROM (TABLE s EXCEPT TABLE t) x
UNION ALL
SELECT 'extra_in_target', x.* FROM (TABLE t EXCEPT TABLE s) x ORDER BY 2;

CREATE TEMP VIEW audit_points AS
SELECT 'source' AS side,row_id,device_id,event_time_utc,lat,lon,speed_kmh FROM audit_source WHERE reason IS NULL
UNION ALL
SELECT 'target',row_id,device_id,event_time_utc,lat,lon,speed_kmh FROM target_telemetry;

WITH canonical AS (
    SELECT side,(row_id-1)/10000 AS batch,row_id,
           octet_length(device_id)||':'||device_id||'|'||
           to_char(event_time_utc,'YYYY-MM-DD"T"HH24:MI:SS"Z"')||'|'||
           round(lat::text::numeric,6)||'|'||round(lon::text::numeric,6)||'|'||
           round(speed_kmh::text::numeric,2)||E'\n' AS payload
    FROM audit_points
), hashes AS (
    SELECT side,batch,encode(sha256(convert_to(string_agg(payload,'' ORDER BY row_id),'UTF8')),'hex') AS digest
    FROM canonical GROUP BY side,batch
)
SELECT batch,max(digest) FILTER (WHERE side='source') AS source_sha256,
       max(digest) FILTER (WHERE side='target') AS target_sha256,
       count(*)=2 AND min(digest)=max(digest) AS ok
FROM hashes GROUP BY batch ORDER BY batch;

WITH track AS (
    SELECT side,device_id,speed_kmh,ST_SetSRID(ST_MakePoint(lon,lat),4326) AS pt,
           lag(ST_SetSRID(ST_MakePoint(lon,lat),4326))
           OVER (PARTITION BY side,device_id ORDER BY event_time_utc,row_id) AS prev
    FROM audit_points
)
SELECT side,count(DISTINCT device_id) AS vehicles,avg(speed_kmh) AS mean_speed_kmh,
       coalesce(sum(ST_DistanceSphere(prev,pt)),0)/1000 AS distance_km
FROM track GROUP BY side ORDER BY side;

SELECT s.row_id, ST_DistanceSphere(ST_SetSRID(ST_MakePoint(s.lon,s.lat),4326),
                                   t.position::geometry) AS delta_m
FROM audit_source s JOIN target_telemetry t USING(row_id)
WHERE s.reason IS NULL AND NOT ST_DWithin(t.position,
          ST_SetSRID(ST_MakePoint(s.lon,s.lat),4326)::geography,0.5,false)
ORDER BY delta_m DESC,s.row_id;
ROLLBACK;
