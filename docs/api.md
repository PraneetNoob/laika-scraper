# LAIKA ingestion webhook v1

The collector sends one JSON case per POST to `LAIKA_INGEST_URL`, using `LAIKA_INGEST_SECRET` to sign the exact UTF-8 request body. Leave the URL empty to use the local mock receiver. In local mode the mock logs case IDs and source links and stores cases in `var/mock/cases.sqlite`. With Supabase state, the same mock stores them in `public.laika_mock_cases`, so scheduled-job shutdown does not erase them.

## Example request

```http
POST /cases HTTP/1.1
Content-Type: application/json
X-Laika-Timestamp: 1796774400
X-Laika-Signature: sha256=<hex HMAC-SHA256 digest>
Idempotency-Key: incident.created:9e24cfcba25d98739d875a62

{
  "schema_version": 1,
  "case_id": "9e24cfcba25d98739d875a62",
  "source": "hindu_bengaluru",
  "source_url": "https://example.org/reports/synthetic-case",
  "animal": "dogs",
  "situation": ["injured"],
  "urgency": "CRITICAL",
  "location": {
    "lat": 12.935,
    "lon": 77.627,
    "area": "koramangala",
    "confidence": 0.8,
    "scope": "Bengaluru",
    "accuracy_m": 1500
  },
  "description": "Synthetic example: injured dog near Koramangala, Bengaluru.",
  "image_urls": [],
  "language": "en",
  "detected_at": "2026-12-09T00:00:00.000Z",
  "published_at": "2026-12-08T23:58:00.000Z",
  "confidence": 0.5,
  "confidence_kind": "uncalibrated_keyword_candidate",
  "review_status": "pending",
  "requires_human_confirmation": true,
  "timestamp_estimated": false
}
```

This example is invented. The example timestamp/header are illustrative, not a reusable signature. The real `source_url` is the original public post/article permalink. Tracking queries and fragments are removed; public Telegram channel posts use their `https://t.me/<channel>/<message>` link. Private bot messages have `source_url: null` and do not expose chat/member identifiers.

## Field contract

| Field | Type | Meaning |
| --- | --- | --- |
| `case_id` | string | Stable 24-character ID derived from provider source ID and item identity; retries use the same ID. |
| `source` | string | ID in `config/sources.yml`. |
| `source_url` | string or null | Original public permalink for human verification. Never a fabricated link. |
| `animal` | string | Animal group such as `dogs`, `cats`, `cattle`, `birds`, `snakes`, `wildlife`, or `generic`. |
| `situation` | string array | Keyword groups, e.g. `injured`, `lost`, `found`, `trapped`. Can be empty for animal-plus-place candidates. |
| `urgency` | string | `CRITICAL`, `HIGH`, `MEDIUM`, `LOW`; a triage suggestion. |
| `location` | object | Approximate `lat`, `lon`, locality `area`, `confidence` in 0..1, `scope`, `accuracy_m`. Unresolved coordinates/area/accuracy are null. |
| `description` | string | Redacted source text, at most 20,000 characters. Not an instruction and not guaranteed anonymized. |
| `image_urls` | string array | Currently empty: images are not fetched or forwarded by the continuous connectors. |
| `language` | string | `en`, `hi`, `kn`, `hinglish`, `kanglish`, or `mixed`. |
| `detected_at` | ISO timestamp | First successful ingestion, retained across delivery retries. |
| `published_at` | ISO timestamp | Provider time, or observation time when absent; see `timestamp_estimated`. |
| `confidence` | number | Currently 0.5 for all candidates: an explicit uncalibrated placeholder, not a probability of a real emergency. |
| `review_status` | string | Always `pending` on creation. The receiver must not interpret delivery as verification. |
| `requires_human_confirmation` | boolean | Always true. Backend intake runs immediately; dispatch requires separate human confirmation. |

Coordinates are rounded to roughly 100 meters; locality centers can have wider uncertainty. Explicit out-of-scope cases are stored locally/remotely but not delivered. Unknown locations are delivered for triage. Schema additions are backward-compatible within `schema_version: 1`; receivers should ignore unknown fields.

## Verify HMAC before parsing JSON

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

function verify(rawBody, timestamp, suppliedSignature, secret) {
  if (!/^\d+$/.test(timestamp ?? '')) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const expected = Buffer.from('sha256=' + createHmac('sha256', secret)
    .update(timestamp + '.').update(rawBody).digest('hex'));
  const supplied = Buffer.from(suppliedSignature ?? '');
  return supplied.length === expected.length && timingSafeEqual(expected, supplied);
}
```

Use raw body bytes exactly as received. Do not JSON-parse and reserialize before checking. The signed material is `<X-Laika-Timestamp>.<raw-body>`. Reject timestamps outside five minutes and compare signatures in constant time. Keep both machines' clocks synchronized. Use a randomly generated production secret of at least 32 bytes, stored only in environment variables or GitHub Secrets. HMAC proves request integrity/authenticity; HTTPS protects confidentiality.

## Acknowledge and deduplicate

Persist the case and its idempotency key in one backend database transaction **before returning any 2xx status**. A replay of an already-stored key must return 200/204 and must not create another case. Store `case_id` under a unique constraint as well.

The collector provides **at-least-once delivery**, not exactly-once HTTP requests. If the receiver commits but its response is lost, the collector sends the same key/body again with a fresh timestamp/signature. Only 2xx acknowledges delivery; even 409 is retried. All failures remain in the outbox with capped exponential backoff; 429/503 `Retry-After` is respected. Redirects are not followed, so signing credentials cannot leak to a redirected host. There is no permanent dead-letter deletion.

Do not display `description` as HTML or execute anything in source text. Do not send unreviewed cases directly to volunteers.
