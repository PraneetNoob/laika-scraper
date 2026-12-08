\set ON_ERROR_STOP on
BEGIN;
DO $$ DECLARE inserted boolean; delivery record; BEGIN
  IF has_function_privilege('anon','public.laika_save_case(jsonb,text)','EXECUTE') THEN RAISE EXCEPTION 'Anonymous RPC access must be revoked'; END IF;
  IF has_table_privilege('authenticated','public.laika_mock_cases','SELECT') THEN RAISE EXCEPTION 'Mock cases must not be public'; END IF;
  SELECT laika_save_case('{"id":"sql-test","published_at":"2026-12-09T00:00:00Z","geo":{"city":"Bengaluru"}}','{"case_id":"sql-test"}') INTO inserted;
  IF NOT inserted THEN RAISE EXCEPTION 'First insertion must succeed'; END IF;
  IF laika_save_case('{"id":"sql-test","published_at":"2026-12-09T00:00:00Z","geo":{"city":"Bengaluru"}}','{}') THEN RAISE EXCEPTION 'Duplicate case must not insert'; END IF;
  SELECT * INTO delivery FROM laika_claim_delivery('test-owner',9223372036800000000);
  IF delivery.event_id IS NULL THEN RAISE EXCEPTION 'Outbox must contain the new case'; END IF;
  IF EXISTS(SELECT 1 FROM laika_claim_delivery('other-owner',9223372036800000000)) THEN RAISE EXCEPTION 'Lease must prevent duplicate claim'; END IF;
  PERFORM laika_finish_delivery(delivery.event_id,'test-owner',10,10,NULL);
  IF (laika_status()->>'pending')::int!=0 THEN RAISE EXCEPTION 'Delivery acknowledgement must persist'; END IF;
  IF NOT laika_acquire_worker('first',300000) OR laika_acquire_worker('second',300000) THEN RAISE EXCEPTION 'Worker lock must be exclusive'; END IF;
  PERFORM laika_release_worker('first');
  IF NOT laika_acquire_worker('second',300000) THEN RAISE EXCEPTION 'Released worker lock must be reusable'; END IF;
  IF NOT laika_save_mock_case('{"case_id":"mock-test"}','mock-test') OR laika_save_mock_case('{"case_id":"mock-test"}','mock-test') THEN RAISE EXCEPTION 'Mock receiver must be idempotent'; END IF;
END $$;
ROLLBACK;
