\set ON_ERROR_STOP on
BEGIN;
INSERT INTO areas(area_id,canonical_name) VALUES('test','Synthetic test area');
INSERT INTO incidents(incident_id,species,category,published_at,area_id,geom,geo_confidence,scope,status)
VALUES('00000000-0000-0000-0000-000000000001','dogs','general_rescue',now(),'test',ST_GeogFromText('SRID=4326;POINT(77.6266 12.9345)'),0.9,'Bengaluru','confirmed');
INSERT INTO volunteers VALUES('00000000-0000-0000-0000-000000000002',true,true,ARRAY['general_rescue'],ST_GeogFromText('SRID=4326;POINT(77.627 12.935)'));
DO $$ BEGIN
  IF (SELECT count(*) FROM nearest_responders('00000000-0000-0000-0000-000000000001')) != 1 THEN
    RAISE EXCEPTION 'Expected one nearby verified responder';
  END IF;
END $$;
ROLLBACK;
