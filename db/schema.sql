-- PostgreSQL 16+ and PostGIS 3.4+. Local demo uses SQLite instead.
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE TABLE IF NOT EXISTS areas (
  area_id text PRIMARY KEY,
  canonical_name text NOT NULL,
  ward_id text,
  zone_old text,
  corporation_new text,
  geom geometry(MultiPolygon,4326)
);
CREATE INDEX IF NOT EXISTS areas_geom_gist ON areas USING gist(geom);
CREATE TABLE IF NOT EXISTS incidents (
  incident_id uuid PRIMARY KEY,
  species text NOT NULL,
  category text NOT NULL,
  published_at timestamptz NOT NULL,
  area_id text REFERENCES areas,
  geom geography(Point,4326),
  geo_confidence double precision CHECK(geo_confidence BETWEEN 0 AND 1),
  scope text CHECK(scope IN ('Bengaluru','FRINGE','OUT_OF_SCOPE','UNKNOWN')),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','rejected','accepted','resolved')),
  text_redacted text,
  responded_at timestamptz
);
CREATE INDEX IF NOT EXISTS incidents_geom_gist ON incidents USING gist(geom);
CREATE INDEX IF NOT EXISTS incidents_area_time ON incidents(area_id,published_at);
CREATE TABLE IF NOT EXISTS volunteers (
  volunteer_id uuid PRIMARY KEY,
  verified boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT false,
  specialties text[] NOT NULL,
  geom geography(Point,4326)
);
CREATE INDEX IF NOT EXISTS volunteers_geom_gist ON volunteers USING gist(geom);
-- Routing is advisory. Acceptance and authorization belong to the responder service.
CREATE OR REPLACE FUNCTION nearest_responders(target_id uuid, k integer DEFAULT 5)
RETURNS TABLE(volunteer_id uuid, distance_m double precision, search_radius_m integer)
LANGUAGE sql STABLE AS $$
  WITH target AS (
    SELECT * FROM incidents WHERE incident_id=target_id AND status='confirmed'
      AND scope IN ('Bengaluru','FRINGE') AND geo_confidence>=0.7
  ), candidates AS (
    SELECT v.volunteer_id, ST_Distance(v.geom,i.geom) distance_m,
      CASE WHEN ST_DWithin(v.geom,i.geom,2000) THEN 2000
           WHEN ST_DWithin(v.geom,i.geom,5000) THEN 5000 ELSE 10000 END radius
    FROM volunteers v CROSS JOIN target i
    WHERE v.verified AND v.active AND i.category=ANY(v.specialties)
      AND ST_DWithin(v.geom,i.geom,
        CASE WHEN now()-i.published_at<interval '30 minutes' THEN 2000
             WHEN now()-i.published_at<interval '2 hours' THEN 5000 ELSE 10000 END)
  ) SELECT c.volunteer_id,c.distance_m,c.radius FROM candidates c
    ORDER BY c.distance_m LIMIT greatest(0,least(k,50));
$$;
CREATE OR REPLACE VIEW duplicate_candidates AS
  SELECT a.incident_id AS first_id,b.incident_id AS second_id
  FROM incidents a JOIN incidents b ON a.incident_id<b.incident_id
    AND a.species=b.species
    AND abs(extract(epoch FROM a.published_at-b.published_at))<=86400
    AND ST_DWithin(a.geom,b.geom,500);
-- Apply text/image similarity and human confirmation before any merge.
CREATE OR REPLACE VIEW coverage_ledger AS
  SELECT a.area_id,max(i.published_at) last_post_seen_at,
    count(i.incident_id) FILTER(WHERE i.published_at>=now()-interval '30 days') posts_30d,
    count(i.incident_id) FILTER(WHERE i.published_at>=now()-interval '7 days') signals_7d,
    percentile_cont(0.5) WITHIN GROUP(ORDER BY extract(epoch FROM i.responded_at-i.published_at)/60)
      FILTER(WHERE i.responded_at IS NOT NULL) median_response_minutes
  FROM areas a LEFT JOIN incidents i ON i.area_id=a.area_id AND i.status!='rejected'
  GROUP BY a.area_id;
