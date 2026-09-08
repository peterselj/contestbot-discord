# ContestBot image deduplication plan

Status: proposed<br>
Scope: Contest Entry (`star`) and Send to Josh (`thumbs`) routes<br>
Initial policy: observe and report only; never delete, suppress, or alter a cross-post

## Decision summary

Add a versioned SHA-256 fingerprint of canonical decoded pixels to the existing approval path. Record every routed image and its source, destination, route, submitter, and approver in durable Postgres storage. When two distinct source submissions have the same fingerprint, add them to a private operator digest. The normal public workflow must still succeed if fingerprinting, storage, or digest delivery fails.

Do not use original file bytes, filenames, Discord CDN URLs, or attachment sizes as the equality key. Those identify encodings, not images: metadata changes and lossless re-encoding can change the bytes without changing any decoded pixel.

Do not enable perceptual matching in the initial decision path. A later shadow-only phase can calculate a perceptual hash, measure false positives against operator labels, and recommend a threshold without affecting posts.

## What exists today

The relevant production path is in `index.js`:

1. `messageReactionAdd` maps the approval emoji to a configured route.
2. It permits the route only in configured source channels and only in Doodle Boarders.
3. `processingMessageIds` and `successfulCrossPosts` prevent repeat handling only for the life of the current process and only by `routeKey:messageId`.
4. `downloadFreshAttachment` force-fetches the source message, selects `attachments.first()`, retries its Discord CDN and proxy URLs, downloads it to a `Buffer`, and wraps it in `AttachmentBuilder`.
5. The handler creates a forum thread or text-channel message containing the re-upload and `Submitted by ${message.author}`.
6. The return value from `threads.create()` or `send()` is currently discarded, so no durable source-to-destination link is retained.

The route mapping is:

| Product action | Route key | Approval | Sources | Current purpose |
|---|---|---:|---|---|
| Contest Entry | `star` | ⭐ | `raw-submissions` | Monthly contest forum |
| Send to Josh | `thumbs` | 👍 | `raw-submissions`, `raw-picasso`, `s2j` | Boards target |

The Picasso (`picasso`) route is deliberately outside the first rollout. The implementation should use an explicit `dedupeEnabled` route setting rather than hard-coded emoji comparisons so it can be enabled later without changing fingerprint semantics.

Important constraints found in the repository:

- The application is a single Node 22 / discord.js process on Render.
- `index.js` is already large and event-oriented, while current unit tests focus on small pure modules. New fingerprint, persistence, and digest behavior should therefore be extracted into independently testable modules.
- `config.json` is runtime-written and can revert after a Render restart or deployment. It is not suitable for a deduplication index.
- The current Render filesystem is documented in this repository as non-durable. Render also documents its default filesystem as ephemeral and persistent disks as available only to paid services.
- Old source threads can be deleted by both a weekly active-thread enforcer and `/cleanup-old-threads`, so retaining source and destination snowflakes at observation time matters.
- Only the first attachment is currently re-uploaded. The first release should fingerprint exactly that routed asset. Multi-image support should be a separate, explicit behavior change.

## Exact-match definition

Use `sharp` to decode the downloaded `Buffer`, with bounded resource use, into a canonical byte stream:

1. Accept raster formats that `sharp` can decode and that Discord identifies as images. Reject SVG/PDF and other document/vector inputs from fingerprinting; the cross-post itself should still continue.
2. Apply EXIF orientation (`autoOrient`) so two files that display with the same orientation compare in the same coordinate system.
3. Convert to sRGB and ensure four channels (RGBA).
4. Include a version header, width, height, channel count, frame count, per-frame height, animation timing/loop metadata when applicable, and the raw RGBA bytes in the SHA-256 input.
5. For GIF and animated WebP, decode all frames. Hashing only the first frame would create false exact matches for different animations. If all-frame decoding exceeds configured limits, mark the image `unsupported_resource_limit` and fail open.

Suggested identity string:

```text
pixel-sha256:v1:<width>x<height>:rgba:<pages>:<pageHeight>:<animation-metadata>:<sha256>
```

The precise byte framing must be specified in code (fixed-width integers or length-prefixed fields), tested with fixtures, and never changed in place. Any canonicalization change becomes `v2`; old and new hashes are not compared until a controlled reindex.

This definition intentionally means:

- PNGs with different metadata but identical displayed RGBA pixels match.
- Losslessly re-encoded files match.
- JPEG recompression normally does not match because at least some decoded pixels change.
- Resizes, crops, overlays, color changes, and screenshots do not match.
- Fully transparent pixels with different hidden RGB values do not match in v1 because their decoded RGBA bytes differ. This is conservative and avoids declaring non-identical decoded buffers equal.

Resource guards should be configuration, not magic numbers. A reasonable starting point for the current 512 MB class of service is one concurrent decode, a 25 MiB compressed-input ceiling, a 40-megapixel decoded-frame ceiling, and a hard fingerprint timeout. A 3840×2160 RGBA buffer is about 32 MiB; an 8192×8192 buffer is about 256 MiB before decoder overhead, which is too risky for this host. Record actual decode duration, input bytes, pixels, and peak failures before tuning.

## Processing design

Refactor without rewriting the entire reaction handler:

- `image-fingerprint.js`: pure-ish canonical decode and hash; no Discord or database knowledge.
- `dedupe-store.js`: Postgres queries, migrations, idempotent observation writes, and digest outbox claims.
- `dedupe-digest.js`: cluster classification, safe formatting, private-channel delivery, and delivery bookkeeping.
- `cross-post.js` (optional but recommended): return the created Discord destination instead of discarding it.

Change `downloadFreshAttachment` to return the original `Buffer` in addition to `AttachmentBuilder`. Do not download the same image twice.

For each `star` or `thumbs` approval:

1. Force-fetch and download as today.
2. Start fingerprinting with bounded concurrency.
3. Create the normal cross-post regardless of the eventual match result.
4. Capture the created thread/message ID and URL.
5. Upsert an observation keyed by `(guild_id, route_key, source_message_id, source_attachment_id)` and update it with cross-post success/failure and destination identifiers.
6. If the hash already belongs to a different source message, transactionally enqueue that cluster for the next digest.
7. Add the existing ✅/❌/⚠️ status reaction based only on cross-post behavior, not on dedupe behavior.

Fingerprinting can run before or alongside upload, but must finish before the downloaded buffer is released. Database and digest errors are logged and counted; they must not convert a successful public cross-post into ❌.

There is no atomic transaction across Discord and Postgres. Model the observation as a small state machine (`observed`, `cross_posted`, `cross_post_failed`, `fingerprint_failed`) and make every update idempotent. A retry after a crash should fill missing fields rather than create another row. Durable same-message idempotency can later prevent re-posting after a process restart, but it should be called out as a separate behavior change from content-level reporting.

## Durable storage

Use Postgres as the system of record and a private Discord channel as the human interface. The index stores hashes and metadata, not image bytes.

Minimum schema:

```sql
image_content (
  id bigint generated always as identity primary key,
  hash_version text not null,
  pixel_sha256 bytea not null,
  width integer not null,
  height integer not null,
  channels smallint not null,
  frame_count integer not null default 1,
  first_seen_at timestamptz not null,
  unique (hash_version, pixel_sha256)
);

image_observation (
  id bigint generated always as identity primary key,
  content_id bigint references image_content(id),
  guild_id text not null,
  route_key text not null,
  source_channel_id text not null,
  source_message_id text not null,
  source_attachment_id text not null,
  source_url text not null,
  submitter_user_id text not null,
  submitter_username_snapshot text,
  approver_user_id text not null,
  destination_channel_id text,
  destination_message_id text,
  destination_url text,
  cross_post_status text not null,
  fingerprint_status text not null,
  observed_at timestamptz not null,
  unique (guild_id, route_key, source_message_id, source_attachment_id)
);

dedupe_digest_outbox (
  content_id bigint primary key references image_content(id),
  pending_since timestamptz not null,
  last_sent_at timestamptz,
  last_sent_observation_count integer not null default 0,
  delivery_attempts integer not null default 0,
  last_error text
);
```

Use decimal strings for Discord snowflakes; never coerce them to JavaScript `Number`. Build links from stored guild/channel/message IDs instead of trusting expiring CDN URLs. Retain username/display-name snapshots for readability, but treat the user ID as identity. Set `allowedMentions: { parse: [] }` on every digest so identities are visible without notifying players.

Recommended retention is to keep the small `image_content` rows and Discord IDs for the lifetime of the feature, while pruning verbose failure logs and stale username snapshots on a documented schedule. Hashes are not image bytes, but they are stable content identifiers and should remain confined to the private operator system.

### Storage choice and cost

Preferred: a small managed Postgres database, configured with `DATABASE_URL` and TLS. It permits indexed, transactional lookups, safe concurrent digest delivery, backups on an appropriate paid tier, and future perceptual-hash columns.

As of 2026-09-08:

- Render lists Postgres from $6/month for its smallest paid instance and includes 1 GB storage; free Render Postgres expires after 30 days and has no backups, so it is not a production option.
- A Render persistent disk is $0.25/GB-month but can attach only to a paid service; the smallest paid web-service compute shown is $7/month. SQLite plus a disk is therefore operationally simple but locks storage to one instance, removes zero-downtime deploys, and costs at least the paid service plus disk.
- Neon advertises a no-expiry free tier with 0.5 GB storage and 100 CU-hours per project per month. It is a reasonable pilot option if adding a second vendor is acceptable; move to a paid/backed-up tier before treating the index as enforcement-grade.

The records are tiny: even 100,000 observations should generally remain well below 0.5 GB with sensible indexes. The meaningful runtime cost is decoding, not hash storage or SHA-256. No image object storage is required.

Avoid these alternatives:

- `config.json` or local SQLite on the current free Render filesystem: data disappears on redeploy/restart.
- A Discord message as the only index: history scans are paginated and rate-limited, edits are awkward, and lookup/transaction semantics are poor. Discord is suitable for the digest/outbox destination and possibly a human-readable backup, not primary storage.
- Storing original or canonical image bytes: unnecessary for exact lookup, more expensive, and a larger privacy burden.

## Private operator digest

Add `DEDUPE_DIGEST_CHANNEL_ID`; channel ID is safer than a mutable name. At startup, validate that it is in Doodle Boarders, is text-capable, and that ContestBot can view it, read history, and send messages. The deployment checklist must also verify that `@everyone` cannot view the channel. If this validation fails, cross-posting stays enabled and dedupe delivery reports unhealthy.

Send a digest only when a cluster has gained unseen observations. An hourly worker is adequate and easier to operate than one message per event. Use the transactional outbox to survive restarts and claim rows so overlapping ticks do not duplicate a digest.

Each cluster entry should contain:

- exact-match badge and short hash prefix/version;
- classification and counts: submissions, unique players, and routes;
- each player as a non-pinging Discord identity plus stored username snapshot;
- route label and observation time;
- source message/thread link;
- created Contest Entry / Send to Josh destination link, or the cross-post failure state;
- a note when the same source message was intentionally routed both ways.

Classify clusters to reduce noise:

1. **Cross-route reuse**: same source message, `star` and `thumbs`. Record it, but omit from the default alert section because it is expected.
2. **Same-player resubmission**: different source messages, one player. Include at normal priority.
3. **Cross-player exact match**: different source messages and multiple player IDs. Put first in the digest as the highest-value review case.

Never mention players with notifications, post the digest publicly, add a public “duplicate” reaction, or imply misconduct. Exact equality is evidence of reused pixels, not proof about authorship or intent.

Initial operator actions are manual and non-destructive:

1. Open both source links and both destination links.
2. Confirm the players and route context.
3. Mark the cluster in an operator log as `expected`, `review`, or `false_match/bug` (a slash command can be added after the basic digest proves useful).
4. Take no automated Discord action. Existing entries remain untouched.

The first implementation can collect operator labels in Postgres through `/dedupe-review <cluster> <label> [note]`, restricted by the same admin check used by other Doodle Boarders commands. If keeping v1 smaller is important, postpone the command and have operators react to the digest with documented emoji; reactions are less structured and harder to audit.

## Historical coverage

Forward-only observation is the safest launch. It starts finding duplicates only after deployment.

A later bounded backfill command can scan active and archived threads in configured source forums, oldest first, checkpointing every page. Deleted source threads cannot be reconstructed. Existing target forum posts may provide a re-uploaded image and a submitter mention, but they generally cannot restore a missing source link or approver identity; import them with explicit `backfill_partial` provenance rather than inventing fields.

Backfill must be dry-run by default, admin-only, resumable, rate-limited, and restricted by an allowlist of channel IDs. It should not run in the same release as live shadow observation.

## Perceptual near-duplicate shadow phase

Only start after exact matching has stable telemetry and operators have labeled enough real clusters.

For every newly decoded static image, derive a separate versioned perceptual fingerprint from a small normalized image. A 64-bit DCT pHash is a practical first candidate. Store it alongside, but do not show matches or change workflow at first.

Shadow evaluation:

1. Compare candidates only within compatible broad dimensions/aspect-ratio bands initially.
2. Record Hamming distance and inexpensive corroborating features (aspect ratio, dimensions, and optionally color histogram distance).
3. Sample likely pairs across several distance bands, including negatives, for blinded operator labeling.
4. Measure precision and recall by content type and transformation (JPEG recompression, resize, crop, screenshot, text overlay, color shift).
5. Choose an operating threshold based on the acceptable false-positive rate; do not assume a universal threshold from library examples.
6. Surface results in a separate **Possible near-duplicates — shadow** digest section with score/distance and no action buttons.

At ContestBot's likely scale, scanning stored 64-bit hashes in memory or in a Postgres bit column is simpler than adding a vector database. Crops and large overlays are weak cases for a global pHash; if operator evidence shows they matter, evaluate a second algorithm (crop-resistant/local features or an embedding) offline. Embeddings would add model/runtime/storage complexity and should not be the default.

Animation support for perceptual matching should remain excluded until a frame-sampling policy is designed and evaluated.

## Observability and failure policy

Add counters and structured logs for:

- fingerprint attempts/success/failure by reason and format;
- decode milliseconds, source bytes, pixels, and frames (p50/p95 after aggregation);
- exact cluster creations and classifications;
- database write/reconnect failures;
- digest queue age, delivery attempts, and last success;
- observations missing a destination because Discord creation failed.

Extend `/status` with a compact private/admin-visible dedupe row: enabled routes, database reachable, digest channel resolved/private-check passed, pending clusters, last digest, and fingerprint version. Do not put player IDs or hashes in health HTTP output or general logs.

Failure rules:

- Decoder/store/digest failure: cross-post continues; record/log what is possible.
- Cross-post failure: preserve the observation and source identity with `cross_post_failed`; existing ❌/⚠️ behavior remains.
- Database unavailable: use a small bounded in-memory retry queue, drop oldest on overflow with a loud metric, and never retain image buffers in the queue.
- Digest Discord failure: retain the outbox row and retry with the existing Discord retry/backoff conventions.

## Test strategy

Unit fixtures should prove:

- identical decoded RGBA from differently encoded PNGs hashes equally;
- metadata-only changes hash equally;
- a one-pixel change, dimension change, alpha change, or frame/timing change hashes differently;
- EXIF orientation produces the defined displayed-pixel result;
- malformed, oversized, too-many-frame, unsupported, and timeout cases fail open;
- Discord snowflakes round-trip as strings;
- observation upserts and outbox claims are idempotent;
- cluster classifications handle same-message cross-route, same-player resubmission, and cross-player reuse;
- digest output escapes user-controlled text, disables mentions, includes all source/destination links, and splits safely below Discord message limits.

Integration tests should use a temporary Postgres schema and mocked Discord objects. Live acceptance in a private test channel should upload two encodings of the same pixels under two test users, approve both routes, verify both public cross-posts remain, and verify one private exact cluster contains the correct identities and links.

Run the existing `npm test` suite unchanged throughout. Add memory/concurrency tests around maximum accepted dimensions before production rollout.

## Rollout and gates

### Phase 0 — prepare

- Create the private digest channel and set permissions.
- Provision durable Postgres; add `DATABASE_URL` and `DEDUPE_DIGEST_CHANNEL_ID` secrets.
- Add migrations and automated database connectivity checks.
- Decide/document a retention and operator-access policy.

Gate: startup validates dependencies; disabling dedupe still leaves all current routes functional.

### Phase 1 — compute-only shadow

- Fingerprint `star` and `thumbs` images.
- Log only aggregate metrics; do not store observations or send digests.
- Run for enough traffic to set safe pixel/frame/time limits.

Gate: no material increase in reaction-handler failure rate or memory restarts; p95 latency and decode failure reasons are understood.

### Phase 2 — durable exact index

- Store observations and destination links.
- Keep all public behavior unchanged.
- Verify restart/redeploy persistence and idempotent retries.

Gate: every sampled row resolves to the correct player, source, route, and destination; no raw image bytes are retained.

### Phase 3 — private exact digest

- Enable hourly grouped delivery to operators only.
- Start with test users, then real `star` and `thumbs` traffic.
- Keep all deletion, suppression, public marking, and automated moderation disabled.

Gate: operators confirm useful grouping and acceptable volume for at least one full contest cycle.

### Phase 4 — optional exact-match decisions

- Not part of this request. Any warning, hold, or deletion policy requires a separate proposal, explicit approval, auditability, and an operator override.

### Phase 5 — perceptual shadow

- Backfill or compute pHash prospectively.
- Collect labeled candidates and report precision/recall.
- Keep candidates separate from exact matches and take no automated action.

Gate: a documented threshold meets the chosen precision target across real ContestBot images. Promotion beyond shadow requires a new decision.

## Recommended first implementation slice

The first code PR after this plan should include only:

1. `sharp`, versioned exact fingerprint module, fixtures, and resource limits.
2. Postgres migration/repository and idempotent observation/outbox tests.
3. Minimal reaction-handler integration for `star` and `thumbs`, capturing destination returns and failing open.
4. Private hourly digest with the three classifications above.
5. `/status` health summary and deployment documentation.

Exclude historical backfill, automatic decisions, operator review commands, Picasso, multi-attachment routing changes, and perceptual matching from that PR. This keeps the safety claim simple: the release observes and reports exact decoded-pixel reuse while preserving every existing post, link, and player identity.

## References

- Sharp constructor options document `limitInputPixels`, `autoOrient`, and all-page animated decoding: <https://sharp.pixelplumbing.com/api-constructor/>
- Discord message objects expose stable guild/channel/message/author/attachment identifiers: <https://docs.discord.com/developers/resources/message>
- Render persistent filesystem behavior and disk limitations: <https://render.com/docs/disks>
- Render free-service and free-Postgres limitations: <https://render.com/docs/free>
- Render pricing: <https://render.com/pricing>
- Neon pricing: <https://neon.com/pricing>
