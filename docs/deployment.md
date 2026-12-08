# Continuous collection and hosting

## Local mock: no backend or credentials needed

```sh
npm ci
npm run worker:once
npm run worker:loop
```

`--once` polls due sources, attempts queued deliveries, reports counts and exits. `--loop` checks due sources and backend retries every five seconds until SIGTERM/SIGINT. Per-source limits still apply: the two news feeds are polled at most every five minutes. The worker starts its own loopback-only mock receiver when `LAIKA_INGEST_URL` is empty. The mock logs source links and stores redacted cases in `var/mock/cases.sqlite`; queue/checkpoints live in `var/laika.sqlite`.

Run `npm run status` for backlog and source health. The local review app also exposes `/api/worker`. Suspended sources stay stopped on 400/401/403/404/409. Fix their settings/permissions and clear that source's `suspended` flag in its state table to resume; do not work around platform blocks. Temporary failures back off and retain checkpoints.

## GitHub Actions with Supabase Free

1. Create a Supabase project in your own account. Open its SQL editor and run [`db/supabase.sql`](../db/supabase.sql).
2. Open the repository's **Settings → Secrets and variables → Actions**. Add `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` as repository **secrets**. Use a server-side service-role key, never the anonymous/public client key. Do not paste credentials into chat or commit `.env`.
3. Leave `LAIKA_INGEST_URL` empty initially. The scheduled worker runs its local signed mock receiver, backed by Supabase's `laika_mock_cases` table. This persists mock cases across jobs. Later add `LAIKA_INGEST_URL` and `LAIKA_INGEST_SECRET` as secrets to switch to your real backend.
4. In **Actions → Continuous collection**, run the workflow manually once. Verify it succeeds and check `laika_mock_cases`, `laika_source_state`, `laika_health` and `laika_outbox` in Supabase.
5. Set the repository **variable** `LAIKA_SCHEDULE_ENABLED` to `true`. This enables the five-minute schedule. Leave it unset/false to keep scheduled collection disabled. A missing Supabase configuration makes manual runs fail visibly; it never silently falls back to ephemeral state.

The repository ships the schedule disabled until storage is provisioned. No Supabase project is created by cloning or pushing this repository. Service-role credentials bypass Row Level Security: keep them server-side. Tables and RPCs are denied to anonymous/authenticated browser roles by the SQL migration. Supabase state includes source checkpoints, deduplication IDs, case records, an atomic transactional outbox, receiver mock cases, delivery leases and a single-worker lease.

GitHub concurrency and database leases prevent ordinary overlaps. There is no GitHub cache/artifact used as the state database. Every scheduled run reuses Supabase state, including during backend outages. Source links can appear in workflow logs; case descriptions and request signatures/secrets are not printed.

GitHub scheduled Actions have a **minimum five-minute interval and can be delayed or dropped under load**. Public repositories can also have schedules disabled after inactivity. This is best-effort hackathon polling, not an emergency-service uptime promise. The news publishers may publish late, and rolling feeds may omit posts before a delayed worker sees them. [GitHub scheduling documentation](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule).

Supabase Free currently has a **500 MB database limit** and can pause low-activity projects. Monitor database size, egress, workflow failures and oldest pending delivery; a free project is not an unlimited 24/7 service. No records are auto-deleted to hide backlog. Define a reviewed retention policy before sustained use. [Supabase billing](https://supabase.com/docs/guides/platform/billing-on-supabase), [project pausing](https://supabase.com/docs/guides/platform/free-project-pausing).

## Render / Railway / a server

The Dockerfile runs `node src/worker.js --loop` as a non-root user. No public port is needed by the worker. Use a background worker on Render, or a continuously running Docker service on Railway. Set the same environment variables through the provider's secret settings.

For portable Supabase state, set `LAIKA_STATE_DRIVER=supabase`, `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. The durable mock still works without a backend URL. For SQLite, mount a persistent volume at `/app/var`; container-local ephemeral storage will lose checkpoints and queued cases on redeploy. Keep one replica per database. Docker Compose has `restart: unless-stopped` and a named state volume:

```sh
# Create .env locally from .env.example; do not commit it.
docker compose up -d --build
docker compose logs -f collector
```

Hosting is not provisioned by the Dockerfile. Render persistent disks require an eligible paid service; check the host's current pricing and worker availability. [Render workers](https://render.com/docs/background-workers), [persistent disks](https://render.com/docs/disks).

## Source coverage and original links

Enabled and live-checked:

- [The Hindu Bengaluru RSS](https://www.thehindu.com/news/cities/bangalore/feeder/default.rss).
- [Deccan Herald RSS](https://www.deccanherald.com/stories.rss).

These are supplemental news signals. The per-case `source_url` points to the actual article/post, not merely the feed. There is no guarantee that news feeds contain an emergency report quickly or at all.

English news sources use English-only animal/situation matching and require an animal in the headline. The national Deccan Herald feed additionally requires Bengaluru/Bangalore in the headline or original URL. This prevents false matches such as Hindi `bail` in English crime news and distant incidents with a Bengaluru newsroom dateline. It can miss oblique headlines; bot intake and local rescue feeds are needed for broader coverage.

Optional adapters implemented but disabled until configured:

- **Telegram:** set `TELEGRAM_BOT_TOKEN`, use a dedicated bot with no other `getUpdates` consumer/webhook, add the bot only to authorized chats, set `allowed_chat_ids`, then enable `volunteer_telegram`. Public channel messages have `t.me` permalinks; private shared messages have no public link. Receives text/captions delivered to the bot only; no scraping of arbitrary channels and no image-only OCR. Telegram retains bot updates for at most 24 hours, so lengthy outages can cause gaps. [Official API](https://core.telegram.org/bots/api#getupdates).
- **Reddit:** obtain approved API access, set `REDDIT_CLIENT_ID` and `REDDIT_CLIENT_SECRET`, then enable `reddit_bangalore`. The adapter uses OAuth, refreshes app tokens, reads `/r/bangalore/new` and persists pagination. It does not scrape HTML or bypass blocks. Listing limits/platform outages can leave gaps; deleted/removed posts are skipped. [Official API policy](https://support.reddithelp.com/hc/en-us/articles/16160319875092-Reddit-Data-API-Wiki).

In GitHub once mode these adapters are checked at scheduled-job cadence, even if their configured interval is shorter. Loop mode can use the configured five-second Telegram / sixty-second Reddit interval. More approved RSS/Atom feeds can be added to `config/sources.yml` without code changes. Restart loop mode after adding credential environment variables. There is no Facebook/Instagram/X/private-group scraping or general internet firehose.

## Reliability boundaries

New candidates are queued transactionally before delivery, regardless of human confirmation. Human review governs dispatch. Stable provider IDs prevent duplicate delivery on restarts; delivery leases expire after 60 seconds if a process dies. A lost acknowledgement can still repeat a POST, so the backend must honor idempotency. Source failures do not block other configured sources. A failed state database stops the job visibly instead of acknowledging unpersisted cases.

The case confidence value is explicitly uncalibrated. The multilingual filter, geocoding and privacy limitations in the main README still apply. This repository cannot collect every case on the internet or recover content that a source never exposed to it.
