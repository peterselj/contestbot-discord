# ContestBot image deduplication plan

Status: implemented on `codex/image-deduplication-plan`; pending live private acceptance test<br>
Primary goal: reduce scrolling in private `#raw-submissions`<br>
Budget: no additional monthly service cost

## Decision summary

Implement exact decoded-pixel matching when a new image submission appears in private `#raw-submissions`.

- Keep the first copy in `#raw-submissions`.
- Move each later exact match to a private `#dupes` forum by copying it there and deleting it from `#raw-submissions` only after the copy succeeds.
- Use one consolidated `#dupes` forum for every source feed, with forum tags recording the source and match reason.
- Preserve the player identity, original title/content, image, submission time, and a reference to the earlier matching submission.
- Allow normal Contest Entry and Send to Josh approval reactions from `#dupes`, so a legitimate collaborator can still receive credit.
- Add a ↩️ restore reaction that copies a legitimate submission back to its tagged source forum and archives the quarantine copy.
- Keep a 45-day hash index only in memory. Do not scan history and do not add a database or persistent Discord ledger.
- Keep a tiny committed list of exact fingerprints for known in-game source images such as the blank board, default welcome image, and displayed prior-month contest winner. Those entries can be deleted immediately or quarantined according to their configured action.
- Do not notify the player and do not post a duplicate marker in the original feed.
- Do not add perceptual matching yet.

This deliberately accepts one limitation: a bot process restart or deployment clears the rolling 45-day cache, so a later duplicate of an earlier submission might remain in `#raw-submissions`. That is acceptable for a low-severity tidying feature. The committed known-noise fingerprints survive deployments.

## Build readiness and production prerequisites

The design is ready to implement. Production enablement requires:

- the `#dupes` forum channel ID `1553881412036464801` in `DUPES_CHANNEL_ID`;
- ContestBot permissions to view the forum, create/send in posts, add reactions, manage threads, and delete the duplicate source thread;
- forum tags named `raw-submissions`, `raw-picasso`, `s2j`, `exact-match`, `known-image`, and `restored` (the implementation resolves their IDs; missing presentation tags do not risk or block quarantine metadata);
- an explicit source allowlist containing only `#raw-submissions`, `#raw-picasso`, and `#s2j`;
- an explicit assertion and test that `#banfeed` is never a dedupe source or restore destination;
- reviewed real samples for the blank board, displayed prior-month winner, and repeated player drawing are present as exact hashes; all three initially quarantine rather than delete.

The default ↩️ forum reaction is already configured. The handler must still verify the reactor and the bot-authored metadata before acting.

## Why this is smaller than the original proposal

ContestBot does not need a durable record of every submission for this goal. Durable storage was useful only for comparison across restarts and long time periods. The operator has confirmed that duplicates submitted more than about 45 days apart are not important.

The working set can therefore be:

```text
Map<pixelFingerprint, FirstSeenSubmission>
```

Entries expire after 45 days. Lookup is constant-time. No startup history scan, digest, review workflow, database, or external service is needed.

ContestBot still has process initialization after deployments, host restarts, or crashes (`client.once('ready')` in `index.js`), even if the service is normally online continuously. The design simply treats a reset cache as acceptable instead of rebuilding it.

## Existing architecture and insertion point

The current bot reacts to approvals; it does not create incoming `#raw-submissions` posts. Its `messageReactionAdd` handler downloads the first attachment only after an operator reacts, then cross-posts it to a configured target.

Quarantine and restoration create bot-authored posts. The existing approval handler currently uses `message.author`, which would incorrectly credit those submissions to ContestBot. Introduce one attribution resolver used by every cross-post path:

- ordinary source post: retain the current author identity;
- bot-authored quarantine/restored post: read the preserved original submitter ID/name from a versioned metadata envelope;
- trust preserved metadata only when the message author is ContestBot and the source channel ID is allowlisted;
- preserve the original visible content separately from machine metadata;
- never accept user-authored text that claims another submitter ID.

This attribution change is a prerequisite for enabling approvals from `#dupes`.

Feed cleanup must happen earlier, when the source forum post arrives:

1. Listen for a new message/thread starter under the configured `#raw-submissions` forum ID.
2. Fetch the starter message and its first routed image using the existing fresh-attachment retry behavior.
3. Compute the exact pixel fingerprint once.
4. Check the committed known-image rules, then the 45-day in-memory map.
5. Keep a unique image in place and add it to the map.
6. Quarantine a later exact match to `#dupes`.

Use IDs rather than mutable channel names:

- configured/validated IDs for the three allowed source feeds;
- new `DUPES_CHANNEL_ID` for the private quarantine forum.

Do not infer dedupe eligibility from the broader moderation-channel allowlist: `#banfeed` is a moderation channel but must never enter this image workflow.

One forum is preferable to a separate duplicate channel for every source. Discord currently permits 500 guild channels, but extra channels would still multiply permissions, configuration, and places to inspect. Forum posts are threads and do not count against the per-guild channel limit. A forum supports up to 20 available tags and up to 5 tags on one post, which is ample for the current source feeds and workflow states.

Recommended `#dupes` tags:

- source: `raw-submissions`, `raw-picasso`, or `s2j`;
- reason: `exact-match` or `known-image`;
- state when needed: `restored`.

Store the source channel ID in the bot-authored post metadata as well as the human-readable tag. The ID controls restoration; the tag makes scanning easy. Never rely on a tag name alone for a destructive action.

Use a versioned, parseable metadata envelope containing the original guild/channel/thread/message/author IDs and submission timestamp. Authenticate it by provenance (ContestBot-authored message in the configured quarantine forum) and strict allowlists. A future signature can be added if another bot must create compatible records.

Forum events should be handled idempotently because Discord may deliver partial/cached objects or the process may observe both thread and starter-message events. A `processingSubmissionIds` set keyed by source thread/message ID is sufficient for the in-process implementation.

## Exact fingerprint

Use `sharp` to decode the already-downloaded attachment buffer into canonical pixels:

1. Apply EXIF orientation.
2. Convert to sRGB.
3. Ensure four channels (RGBA).
4. Hash a version header, dimensions, frame metadata, and decoded bytes with SHA-256.

This finds the same pixels despite filename or lossless encoding/metadata changes. It intentionally does not catch resized, cropped, recompressed, overlaid, or otherwise modified images.

Doodle Board produces static raster images only. The fingerprint path therefore supports static images only; an unexpected animated or multi-page attachment fails open and remains in its source feed.

Resource limits:

- one application-level fingerprint job and one Sharp/libvips decode at a time;
- a starting ceiling of 25 MiB compressed input and 12 million decoded pixels (the supplied 4096×2048 Doodle Board examples are about 8.39 million pixels);
- hard timeout;
- disable or tightly cap Sharp's operation cache (for example, 16 MB) and open-file cache;
- stream canonical raw pixels into SHA-256 rather than materializing a second full raw-pixel `Buffer`;
- reject unexpected animated or multi-page inputs from dedupe processing;
- no image buffers retained after processing;
- unsupported/oversized/malformed inputs remain in their original source feed.

There is no repeated comparison work: each incoming image is decoded once and compared by a short hash-map lookup. A 45-day cache containing thousands of entries would occupy little memory; decoding the current image is the only meaningful computation.

## Known-image repository

Commit a small human-readable file such as `known-image-fingerprints.json`:

```json
{
  "fingerprintVersion": "pixel-sha256:v1",
  "images": [
    {
      "sha256": "<full hash>",
      "label": "Default welcome image",
      "action": "delete"
    },
    {
      "sha256": "<full hash>",
      "label": "Blank white board",
      "action": "delete"
    },
    {
      "sha256": "<full hash>",
      "label": "Displayed prior-month contest winner",
      "action": "quarantine"
    }
  ]
}
```

Validate this file on process initialization and fail closed for the rule only: an invalid rule file must not stop ContestBot or delete anything. Changes are code-reviewed and survive every deployment.

Use exact fingerprints for known images at first. A generic “all-white image of any size” detector is broader and could discard an intentional minimalist submission; add it only if that behavior is explicitly desired.

The displayed prior-month winner is a persistent quarantine rule, not merely a rolling duplicate example: the game exposes that exact image and players can click it and submit it into the current contest. Update this reviewed hash when the displayed winner changes. Retaining older winner hashes is harmless and continues to catch later exact resubmissions.

Provide a local script or admin-only diagnostic command that prints an image's fingerprint without adding it automatically. Adding or changing a deletion rule must remain an explicit repository change.

## Quarantine behavior

Before enabling cleanup, add a read-only permission diagnostic (preferably in `/status`) for every source and `#dupes`. Required permissions are `ViewChannel`, `ReadMessageHistory`, and `AddReactions`; `#dupes` additionally needs permission to create forum posts, send in threads, and attach files. Deleting a forum submission requires `ManageThreads`. If any allowed source is an ordinary text channel instead of a forum, deleting its message requires `ManageMessages`. A missing permission disables dedupe actions for that channel and leaves submissions untouched.

For a rolling duplicate:

1. Create a post in the private `#dupes` forum.
2. Re-upload the image so it does not depend on the source post.
3. Preserve:
   - original post title;
   - original visible content;
   - submitting Discord user ID and readable name;
   - original submission timestamp;
   - first matching player's identity;
   - first matching source link when it still exists;
   - exact-match fingerprint prefix and reason.
4. Confirm Discord returned a created destination thread.
5. Delete the duplicate source thread from `#raw-submissions`.
6. Record the new `#dupes` thread as an occurrence under the existing in-memory fingerprint entry.
7. Add a ↩️ reaction to make restoration a one-click operator action.

The copy-before-delete order is mandatory. If download, fingerprinting, copy, permissions, or Discord API calls fail, leave the original submission untouched.

Suggested private post wording:

```text
Automatically moved from #raw-submissions: exact image match.

Submitted by: @SecondPlayer
First seen from: @FirstPlayer — <link if still available>
Original submission time: ...

This may be a collaboration or intentional resubmission. No player was notified.
```

Use `allowedMentions: { parse: [] }` so identity references do not send notifications.

The first copy stays in `#raw-submissions`; later copies go to `#dupes`. Do not attempt to infer ownership, authorship, or misconduct from matching pixels.

## Restore reaction

Treat ↩️ as **restore/keep**, not literally “not a duplicate.” Exact pixels can match correctly while both submissions are legitimate.

Only an administrator or a user ID in `adminUserIds` can trigger restoration. The handler operates only on bot-created posts in the configured `#dupes` forum and requires valid stored source metadata.

Discord cannot move a forum thread between parent forums. Restoration therefore:

1. Fetches the quarantined post and attachment.
2. Creates a new post in the original tagged source forum, preserving title, content, image, player identity, submission time, and any source tags that can be mapped safely by name.
3. Adds the new source message ID to a one-use in-memory exemption set so the incoming-message handler does not immediately quarantine the restored copy again.
4. Confirms the new source post exists.
5. Adds the `restored` tag to the `#dupes` copy and archives it instead of deleting it.

Keeping the archived quarantine copy provides a recovery trail at no infrastructure cost. If restoration fails at any step, leave the quarantine post active and reply with a concise failure marker; never delete either copy.

## Collaboration handling

Two collaborators may legitimately submit the same drawing. Quarantine must therefore be reversible and must not erase the second identity.

- Add `dupes` to the allowed source channels for both Contest Entry (`star`) and Send to Josh (`thumbs`).
- The operator can open `#dupes` and approve the second collaborator normally when appropriate.
- Alternatively, react ↩️ to return it to its original feed before approving it.
- The cross-post remains attributed to the quarantined post's submitter.
- Do not merge player identities into one contest entry automatically.
- Do not tell either player that the submission was classified as a duplicate.

Known-image deletion rules are different: they represent explicitly reviewed universal noise and can delete without quarantine. During initial acceptance testing, configure those rules as `quarantine`; change them to `delete` only after confirming their fingerprints against real examples.

## Can ContestBot prevent the post from loading in Discord?

Not with the current architecture. Another system creates the source submission before ContestBot receives the Discord event. ContestBot can remove or quarantine it quickly, but Discord has already accepted it and it might appear briefly.

Preventing it from reaching Discord at all would require placing the same fingerprint check in the upstream Doodle Board submission sender. That is outside this repository and unnecessary unless the brief appearance itself becomes a problem.

## Cost

Incremental infrastructure cost: **$0/month**.

- no database;
- no persistent disk;
- no object storage;
- no history scan;
- no additional image download, because fingerprinting reuses the buffer needed to copy/quarantine the post;
- modest CPU and temporary memory for one bounded image decode per incoming submission.

The primary cost is the one-time implementation and testing effort, not ongoing compute or storage.

On a 512 MB Render instance, the memory guardrails above matter more than bandwidth. The observed 48-hour average memory utilization is roughly 12–18% (about 60–92 MB). A 12-million-pixel RGBA image represents at most about 48 MB of raw pixel data before decoder overhead; the normal 4096×2048 board is about 32 MB. Serial decoding, streaming the hash input, limiting Sharp's cache, and failing open keep simultaneous image work bounded. Add structured timings and process RSS before/after fingerprinting during rollout because Render's averaged graph can hide short peaks.

## Failure and safety rules

- A missing/unreadable attachment stays in `#raw-submissions`.
- A fingerprint error stays in `#raw-submissions`.
- A missing/unwritable `#dupes` channel stays in `#raw-submissions`.
- A failed quarantine copy stays in `#raw-submissions`.
- A failed source deletion after a successful copy can leave both posts; log the two links clearly so it can be corrected.
- A malformed or missing source tag/ID disables ↩️ restoration for that post.
- A failed restore leaves the active quarantine post untouched.
- Never delete based on filename, Discord attachment URL, byte size, perceptual similarity, or a partial hash.
- Never delete the first occurrence through rolling duplicate logic.
- Known-image deletion requires a full versioned exact fingerprint present in the reviewed repository file.

## Tests

Unit tests:

- different encodings/metadata with identical decoded pixels hash equally;
- one changed pixel hashes differently;
- EXIF orientation follows the documented canonical result;
- unexpected animation/multi-page input, malformed input, size, pixel, and timeout limits fail without cleanup action;
- 45-day entries expire and hash-map lookup selects the first occurrence;
- known rules validate fingerprint version, full hash, label, and allowed action;
- duplicate quarantine output preserves both player identities and disables mentions;
- a copy failure never calls source deletion;
- successful copy calls source deletion exactly once;
- repeated Discord events do not create repeated quarantine copies.
- only authorized operator reactions can restore;
- restore targets the stored source channel ID, not user-editable text or a tag name;
- a restored post is exempted from immediate re-quarantine exactly once;
- a successful restore archives and tags the quarantine copy only after the new source post exists.

Live private acceptance test:

1. Configure a test `#dupes` forum.
2. Submit two lossless encodings of the same pixels as two test identities.
3. Verify the first remains in `#raw-submissions`.
4. Verify the second is copied to `#dupes` and only then removed from `#raw-submissions`.
5. Approve the quarantined copy with both supported reaction routes and verify attribution.
6. React ↩️ and verify a new copy returns to the tagged source without being quarantined again, while the `#dupes` copy becomes tagged `restored` and archived.
7. Simulate an unwritable `#dupes` channel and verify the source remains.
8. Restart/redeploy and confirm that rolling history is intentionally forgotten while committed known-image rules still work.

## Rollout

### Phase 1 — exact hashing without action

In the private development server, log the proposed decision for test submissions. This is a short correctness test, not an ongoing operator workflow.

Gate: known identical/different fixtures classify correctly and memory remains stable.

### Phase 2 — quarantine rolling duplicates

Enable copy-to-`#dupes` followed by source deletion for `#raw-submissions`. Keep known-image rules on `quarantine` initially.

Gate: one week of operation produces no lost submissions; source tags, collaboration identities, approval routes, and ↩️ restoration work from the consolidated `#dupes` forum.

### Phase 3 — delete reviewed universal noise

Change only confirmed known welcome/blank-board rules from `quarantine` to `delete`.

No automatic deletion of ordinary rolling duplicates is planned. Quarantine already removes them from the feed while preserving collaboration evidence.

## Explicitly deferred

- persistent database or Discord ledger;
- history scanning or backfill;
- duplicates older than the current in-memory 45-day window;
- public/player notifications;
- digest and operator review commands;
- perceptual near-duplicate matching;
- automated ownership or misconduct judgments;
- upstream filtering before Discord receives a submission.

These should be reconsidered only if the low-cost quarantine flow fails to save meaningful operator time.
