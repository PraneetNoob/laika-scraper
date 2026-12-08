# LAIKA Scraper

Bengaluru animal rescue collection with continuous polling, persistent checkpoints, a signed backend webhook, multilingual filtering and human review.

Authored by Praneet Sriram for the Laika project.

## Run locally

Requires Node.js 24 or newer. No API keys or paid services are needed for the local core.

```sh
npm ci
npm test
npm run demo
npm run worker:once
npm start
```

Open <http://127.0.0.1:3000>. Paste a rescue report and its original timestamp. Candidates enter the review queue. Confirm or reject them to update per-term precision. Confirmation **does not send an alert**. The UI is restricted to localhost and is intended for a trusted local operator.

`npm run demo` uses an in-memory database and does not leave invented incidents in the real queue. Persistent local data lives in `var/`, which Git ignores. Never commit real incident data, credentials, contacts, screenshots, or a local database.

## Continuous worker and backend delivery

```sh
npm run worker:once   # One collection/delivery cycle; used by scheduled GitHub Actions.
npm run worker:loop   # Continuous polling; used by Docker / Render / Railway.
npm run status       # Source checkpoints and delivery backlog.
```

No backend yet? The worker defaults to a signed local mock receiver that logs original source links and stores cases. Locally it stores cases in SQLite; with `LAIKA_STATE_DRIVER=supabase`, mock cases and worker state persist in Supabase across scheduled runs. Set `LAIKA_INGEST_URL` and `LAIKA_INGEST_SECRET` to switch to a real backend. No code change is needed. New candidates are sent immediately as `pending` review, with at-least-once delivery, stable idempotency keys, HMAC-SHA256 signatures and retries. Human confirmation is still required before volunteer dispatch.

See **[webhook schema and signature example](docs/api.md)** and **[GitHub Actions / Supabase / Docker setup](docs/deployment.md)**. The GitHub workflow polls every five minutes after you provision Supabase, add repository secrets and enable `LAIKA_SCHEDULE_ENABLED`. It is shipped disabled until that setup is complete. GitHub schedules can be delayed; Docker loop mode is the path for tighter polling intervals. No system can guarantee every emergency post anywhere on the internet.

## What works

- Editable `config/keywords.yml`, `config/areas_blr.yml`, and `config/stopwords.yml`, validated at startup and in tests.
- English, Hindi Latin-script and Kannada Latin-script keywords from the supplied brief. Non-English terms remain `verified: false` for native-speaker review. Limited native-script aliases are encoded as code points with English glosses.
- Word-boundary matching, spelling variants, fuzzy matching for long non-English terms, recency checks, urgency, commercial false-positive rejection and specialist routing suggestions.
- Gazetteer lookup and coordinate/map-link parsing, point-in-polygon lookup against a downloaded 369-ward map, ambiguous-place handling, fringe/out-of-scope tagging and source priors. All gazetteer centers remain approximate and require human review.
- Manual web intake, explicit OCR-text input in the library, continuous RSS/Atom ingestion, optional official Telegram bot/Reddit OAuth adapters, unavailable-source handling, duplicate suggestions and lost/found proximity matching.
- Human confirmation/rejection, per-term feedback, a coverage ledger, dark-area reports, incident counts and response-time medians when response timestamps exist.
- Image re-encoding that removes EXIF, XMP and IPTC. This is a library function tested independently; the web form accepts text only.
- Local SQLite persistence. A separate PostGIS schema supplies spatial indexes and advisory verified-responder routing queries.
- Automated Windows/Linux tests and a PostGIS smoke test in GitHub Actions.

## Enable sources

The Hindu Bengaluru and Deccan Herald RSS feeds are enabled and were live-checked. They are supplemental news sources, not a comprehensive rescue feed. Original article links accompany each case as `source_url`. Telegram intake and Reddit OAuth adapters are implemented but disabled until credentials and permitted sources are configured. Add additional feeds you are permitted to use to `config/sources.yml`:

```yaml
sources:
  - id: your-approved-feed
    type: rss
    url: https://your-organization.example/rescue.rss
    permission: public_feed
    enabled: true
    bengaluru_source: true
    # area_id: indiranagar  # optional weak prior
```

```sh
npm run poll
npm run coverage
node src/cli.js precision
npm run queries -- 20
npm run verify
```

The worker respects per-source polling intervals, conditional requests and 429 Retry-After. Feed bodies are bounded to 2 MB, but there is no silent first-100-items cutoff. Temporary source failures back off; permission/login/block errors suspend the source until corrected. Redirects are not followed and blocks are not bypassed. Missing feed times are marked estimated; posts known to be older than 14 days are filtered. Mark a source Bengaluru-specific only after verifying its scope. Public reachability alone does not grant permission to reuse content.

For operational reports, schedule `npm run coverage` daily and `node src/cli.js precision` weekly yourself. No emails, messages, GitHub scheduled collection jobs or future automations are enabled by this repository.

## Geography and coverage

The supplied administrative counts were verified against OpenCity's current dataset and the government notifications it mirrors: Central 63, East 50, North 72, South 72, West 112, totaling 369 wards. Verification date and source links are in `config/areas_blr.yml`. The official GBA host was unreachable during setup; direct official-host verification remains outstanding. See [boundary attribution](data/README.md) for provenance, licenses and limitations.

The gazetteer includes the unique locality seeds from the brief. Missing or ambiguous results stay null rather than acquiring invented coordinates, postcodes, ward IDs or old-zone labels. `npm run verify` reports unresolved areas. `node scripts/enrich-areas.js` caches locality coordinates using Nominatim at no more than one request per second; review results before operational use. Existing successful results are reused. Old-zone fields are preserved but are not inferred from new corporations. The 198-ward legacy map is a historical reference.

**Coverage = signals (this scraper) + intake (Share to Laika) + local volunteers.** The scraper cannot make an area covered when no public source mentions it. A dark area has no successfully active source contributing a local signal in the preceding seven days. `posts_30d` counts non-rejected review candidates, not verified rescue outcomes. The ledger does not claim volunteers exist merely because a locality is geocoded.

## Privacy and review

The pipeline redacts contact patterns and private-address patterns before persistence; sensitive accusation/political patterns are withheld. This is best-effort text redaction, not guaranteed anonymization. Operators must remove identifying information before intake. Source links embedded in text are withheld. Coordinates displayed by the UI/API are rounded to roughly 100 meters; locality centers may be much less accurate. No public publishing or volunteer alert service is included. Exact incident pins stay in the local database and must not be shared without an authenticated responder acceptance workflow.

Non-English records are labeled `human_translation_required`; the system does not fabricate an English translation. Recognized native-script aliases are displayed with their English gloss; other Devanagari/Kannada text is withheld with a translation-required label. Raw scripts are supported only by the small glossed alias list for matching, not a general translation service.

Posts are untrusted data. They never execute commands or become system instructions. There are no language-model calls, API-key requirements or hidden costs in the core.

## Acceptance status and remaining integrations

This is a runnable collector based on the **addendum only**; the referenced main prompt was not provided. It continuously sends unverified candidates to backend intake, not directly to volunteers. The following requirements still need implementation or validated operational data:

- Native-speaker verification, complete native-script recognition, full species-specific translations, and English translation of all Hindi/Kannada reports.
- Human review of all gazetteer coordinates; complete postcodes and eight-old-zone assignments; unresolved seeds; block/phase/sector detail; full BMRCL station/GTFS and landmark imports.
- Screenshot upload/OCR, EXIF GPS extraction, short maps-link expansion, online structured-address and pincode-only geocoding, and optional structured extraction fallback. Unresolved locations stay unknown.
- Approved credentials for the implemented Reddit/Telegram adapters; Instagram/WhatsApp/NGO-specific connectors and source permissions.
- Verified responder identities, PostGIS application integration, protected exact-location release on case acceptance, authenticated deployment, real notifications and response/volunteer administration.
- Poisoning-cluster detection, image-hash duplicates, gore detection/blur, takedown/retention administration and legal/privacy review before deployment.

Facebook is isolated in [modules/facebook_optional](modules/facebook_optional/README.md) and disabled. No experimental Facebook collector was approved or built.

## Testing

```sh
npm test
npm run verify
npm audit --audit-level=high
```

Tests cover the required Bengaluru examples, ambiguous Domlur, out-of-scope pins, 75 invented positive posts, 22 false-positive examples, native-script aliases, image metadata removal, persistence, duplicate suggestions, feedback, feeds, localhost intake/review and cross-origin write protection. Fixture recall measures only these synthetic examples; it is not a real-world accuracy estimate.

For the optional PostGIS schema, use PostgreSQL 16+ with PostGIS and run:

```sh
psql -d laika -f db/schema.sql -f db/smoke.sql
```

The SQL smoke transaction uses synthetic data and rolls back. It is also run in GitHub Actions. Local runtime functionality uses SQLite and does not require PostgreSQL.
