# LAIKA Scraper

Bengaluru animal rescue signal intake, multilingual filtering, geotagging, human review and coverage reporting.

Authored by Praneet Sriram for the Laika project.

## Run locally

Requires Node.js 24 or newer. No API keys or paid services are needed for the local core.

```sh
npm ci
npm test
npm run demo
npm start
```

Open <http://127.0.0.1:3000>. Paste a rescue report and its original timestamp. Candidates enter the review queue. Confirm or reject them to update per-term precision. Confirmation **does not send an alert**. The UI is restricted to localhost and is intended for a trusted local operator.

`npm run demo` uses an in-memory database and does not leave invented incidents in the real queue. Persistent local data lives in `var/`, which Git ignores. Never commit real incident data, credentials, contacts, screenshots, or a local database.

## What works

- Editable `config/keywords.yml`, `config/areas_blr.yml`, and `config/stopwords.yml`, validated at startup and in tests.
- English, Hindi Latin-script and Kannada Latin-script keywords from the supplied brief. Non-English terms remain `verified: false` for native-speaker review. Limited native-script aliases are encoded as code points with English glosses.
- Word-boundary matching, spelling variants, fuzzy matching for long non-English terms, recency checks, urgency, commercial false-positive rejection and specialist routing suggestions.
- Gazetteer lookup and coordinate/map-link parsing, point-in-polygon lookup against a downloaded 369-ward map, ambiguous-place handling, fringe/out-of-scope tagging and source priors. All gazetteer centers remain approximate and require human review.
- Manual web intake, explicit OCR-text input in the library, bounded RSS/Atom ingestion, graceful unavailable-source handling, duplicate suggestions and lost/found proximity matching.
- Human confirmation/rejection, per-term feedback, a coverage ledger, dark-area reports, incident counts and response-time medians when response timestamps exist.
- Image re-encoding that removes EXIF, XMP and IPTC. This is a library function tested independently; the web form accepts text only.
- Local SQLite persistence. A separate PostGIS schema supplies spatial indexes and advisory verified-responder routing queries.
- Automated Windows/Linux tests and a PostGIS smoke test in GitHub Actions.

## Enable sources

No feed is enabled by default. The named NGOs, social channels and news publishers in the brief are discovery suggestions, not assumed working integrations. Add feeds you are permitted to use to `config/sources.yml`:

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

Poll manually or with your own scheduler, at most once every 15 minutes per feed. Each run fetches each enabled feed once, caps response size and accepted input count, and pauses between sources. Redirects, login walls, blocks and quotas stop that source for the run; there is no evasion or automatic retry. Feed timestamps must be present and within 14 days. Mark a source Bengaluru-specific only after verifying its scope. Public reachability alone does not grant permission to reuse content.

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

This is a runnable core based on the **addendum only**; the referenced main prompt was not provided. It is not an unattended dispatch service. The following requirements still need implementation or validated operational data:

- Native-speaker verification, complete native-script recognition, full species-specific translations, and English translation of all Hindi/Kannada reports.
- Human review of all gazetteer coordinates; complete postcodes and eight-old-zone assignments; unresolved seeds; block/phase/sector detail; full BMRCL station/GTFS and landmark imports.
- Screenshot upload/OCR, EXIF GPS extraction, short maps-link expansion, online structured-address and pincode-only geocoding, and optional structured extraction fallback. Unresolved locations stay unknown.
- Official Reddit/Telegram/Instagram/WhatsApp/NGO connectors and source permissions. RSS and manual intake are the implemented connectors.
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
