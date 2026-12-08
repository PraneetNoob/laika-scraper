-- Run once in the Supabase SQL editor. Requires a server-side service_role key.
-- No policies grant browser/anonymous access to case data or delivery state.
CREATE TABLE IF NOT EXISTS public.laika_incidents(case_id text PRIMARY KEY, data jsonb NOT NULL, published_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS public.laika_source_state(id text PRIMARY KEY,data jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS public.laika_seen(source text NOT NULL,item_id text NOT NULL,disposition text NOT NULL,seen_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(source,item_id));
CREATE TABLE IF NOT EXISTS public.laika_outbox(event_id text PRIMARY KEY,payload text NOT NULL,created_at bigint NOT NULL,attempts integer NOT NULL DEFAULT 0,next_attempt_at bigint NOT NULL,delivered_at bigint,last_error text,lease_until bigint NOT NULL DEFAULT 0,lease_owner text);
CREATE INDEX IF NOT EXISTS laika_outbox_due ON public.laika_outbox(delivered_at,next_attempt_at,lease_until);
CREATE TABLE IF NOT EXISTS public.laika_health(source text PRIMARY KEY,status text NOT NULL,detail text,checked_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS public.laika_runtime(id text PRIMARY KEY,data jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS public.laika_mock_cases(case_id text PRIMARY KEY,event_id text UNIQUE NOT NULL,payload jsonb NOT NULL,received_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE public.laika_incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.laika_source_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.laika_seen ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.laika_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.laika_health ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.laika_runtime ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.laika_mock_cases ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.laika_save_case(p_data jsonb,p_payload text) RETURNS boolean
LANGUAGE plpgsql SET search_path=public AS $$
DECLARE n integer; t bigint := (extract(epoch FROM clock_timestamp())*1000)::bigint;
BEGIN
  INSERT INTO laika_incidents VALUES(p_data->>'id',p_data,(p_data->>'published_at')::timestamptz) ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n=ROW_COUNT;
  IF n=1 AND p_data->'geo'->>'city'!='OUT_OF_SCOPE' THEN
    INSERT INTO laika_outbox(event_id,payload,created_at,next_attempt_at) VALUES('incident.created:'||(p_data->>'id'),p_payload,t,t);
  END IF;
  RETURN n=1;
END $$;
CREATE OR REPLACE FUNCTION public.laika_claim_delivery(p_owner text,p_now bigint) RETURNS SETOF public.laika_outbox
LANGUAGE sql SET search_path=public AS $$
  UPDATE laika_outbox SET lease_owner=p_owner,lease_until=p_now+60000
  WHERE event_id=(SELECT event_id FROM laika_outbox WHERE delivered_at IS NULL AND next_attempt_at<=p_now AND lease_until<=p_now ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1)
  RETURNING *;
$$;
CREATE OR REPLACE FUNCTION public.laika_finish_delivery(p_id text,p_owner text,p_delivered_at bigint,p_next bigint,p_error text) RETURNS void
LANGUAGE sql SET search_path=public AS $$
  UPDATE laika_outbox SET delivered_at=p_delivered_at,attempts=attempts+1,next_attempt_at=p_next,last_error=p_error,lease_until=0,lease_owner=NULL WHERE event_id=p_id AND lease_owner=p_owner;
$$;
CREATE OR REPLACE FUNCTION public.laika_acquire_worker(p_owner text,p_ttl_ms bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=public AS $$
DECLARE lease jsonb; t bigint := (extract(epoch FROM clock_timestamp())*1000)::bigint;
BEGIN
  INSERT INTO laika_runtime VALUES('lease','{}') ON CONFLICT DO NOTHING;
  SELECT data INTO lease FROM laika_runtime WHERE id='lease' FOR UPDATE;
  IF lease->>'owner' IS DISTINCT FROM p_owner AND COALESCE((lease->>'expires')::bigint,0)>t THEN RETURN false; END IF;
  UPDATE laika_runtime SET data=jsonb_build_object('owner',p_owner,'expires',t+least(p_ttl_ms,300000)) WHERE id='lease';
  RETURN true;
END $$;
CREATE OR REPLACE FUNCTION public.laika_release_worker(p_owner text) RETURNS void
LANGUAGE sql SET search_path=public AS $$ DELETE FROM laika_runtime WHERE id='lease' AND data->>'owner'=p_owner; $$;
CREATE OR REPLACE FUNCTION public.laika_save_mock_case(p_payload jsonb,p_event_id text) RETURNS boolean
LANGUAGE plpgsql SET search_path=public AS $$
DECLARE n integer;
BEGIN
  INSERT INTO laika_mock_cases(case_id,event_id,payload) VALUES(p_payload->>'case_id',p_event_id,p_payload) ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n=ROW_COUNT; RETURN n=1;
END $$;
CREATE OR REPLACE FUNCTION public.laika_status() RETURNS jsonb
LANGUAGE sql SET search_path=public AS $$
  SELECT jsonb_build_object('pending',(SELECT count(*) FROM laika_outbox WHERE delivered_at IS NULL),
    'delivered',(SELECT count(*) FROM laika_outbox WHERE delivered_at IS NOT NULL),
    'worker_last_seen_at',(SELECT data->'time' FROM laika_runtime WHERE id='heartbeat'),
    'sources',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'state',data)) FROM laika_source_state),'[]'::jsonb));
$$;
-- Supabase already has these roles. CI creates dummy roles to test permissions.
REVOKE ALL ON public.laika_incidents,public.laika_source_state,public.laika_seen,public.laika_outbox,public.laika_health,public.laika_runtime,public.laika_mock_cases FROM anon,authenticated;
GRANT ALL ON public.laika_incidents,public.laika_source_state,public.laika_seen,public.laika_outbox,public.laika_health,public.laika_runtime,public.laika_mock_cases TO service_role;
DO $$ DECLARE f record; BEGIN
  FOR f IN SELECT oid::regprocedure signature FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname LIKE 'laika_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated',f.signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role',f.signature);
  END LOOP;
END $$;
