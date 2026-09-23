# First-Time Player Moderation Plan

## Goal

Allow ContestBot's existing moderation commands to ban a player who has never entered the report pipeline and therefore has no existing Cloud Save moderation metadata.

This is intentionally a small ContestBot fix. A separate future project should move server-enforced moderation keys out of player-writable Default Player Data.

## Confirmed cause

ContestBot currently reads these Default Player Data keys for the supplied Unity Player ID:

- `oculusId`
- `tempBanUntilV2`
- `permaBan`

It refuses to continue unless `oculusId` already exists. That assumption is false for first-time contest offenders:

- One admin report or a corroborated third ordinary report creates durable incident data and `oculusId`.
- First and second ordinary reports are only in-memory warnings and do not initialize Cloud Save.
- A player can submit a contest entry with a valid, stable Unity Player ID without ever having been reported.
- The game enforces `permaBan=true` even when it is the player's first and only Cloud Save key.

The channel is not part of the failure. Reaching the indexed-player error means authorization already succeeded in `#banfeed`, `#raw-submissions`, `#raw-picasso`, or `#s2j`.

## Authorization boundary that must not change

A moderation command must pass all three existing gates before ContestBot makes any Unity request:

1. It is invoked in the Doodle Boarders guild.
2. It is invoked directly in `#banfeed`; directly in `#raw-submissions`, `#raw-picasso`, or `#s2j`; or in a forum post whose parent is one of those three approved submission forums.
3. The invoking user is one of the explicitly authorized owners or has the configured owner role.

Commands invoked in public channels such as `#general-chatting` must fail before any Unity read or write, including when the invoking user would otherwise be an authorized moderator. Users without owner authorization must fail even inside an approved channel.

## Agreed risk posture

For this fix, we accept that:

- A mistyped player-ID value accepted by the existing slash-command length check may create an unused Cloud Save record.
- ContestBot does not need to resolve or create `oculusId` before applying a ban.
- A Discord delivery failure after a verified write is preferable to being unable to ban the player; existing uncertain-outcome guidance remains sufficient.
- Automatic extraction from a trusted submission message would improve usability but is not required for this release.
- The existing Default Player Data security weakness is real but is not introduced or worsened by removing the `oculusId` prerequisite.

## Target behavior

1. An authorized moderator copies the stable Unity Player ID from the automated submission or banfeed message.
2. ContestBot reads the current moderation state. Missing keys remain valid empty/default state.
3. ContestBot applies the requested moderation key directly to that Unity Player ID.
4. ContestBot reads the key back and reports success only when the requested value verifies.
5. The private result and durable audit show `Oculus ID: not indexed` when `oculusId` is absent.

No new Cloud Code function, identity resolver, account-initialization step, credential, or environment variable is required.

## Phase 1: Make the focused code and test change

### Code changes

- Remove the requirement that `oculusId` be populated before a moderation read or write.
- Keep the current slash-command player-ID length constraint and trimming behavior.
- Keep all existing guild, channel, user, and role authorization unchanged. The approved set remains exactly `#banfeed`, `#raw-submissions`, `#raw-picasso`, and `#s2j`, including forum posts under the three submission forums.
- Keep the existing pre-read, write, read-back verification, Analytics warning, and durable Discord audit behavior.
- Make missing identity metadata explicit in status and audit output rather than calling the player invalid.
- Remove help text that says the Unity ID must come from `#banfeed`; valid IDs may also come from automated contest submissions.
- Do not write or update `oculusId` as part of this change.

### Automated tests

- A first-time player with no returned Cloud Save keys can receive `permaBan=true` and the write verifies.
- A first-time player can receive a temporary ban through `/ban-until` and the write verifies.
- `/ban-status` succeeds for an empty record and displays all moderation values as unset plus `Oculus ID: not indexed`.
- An existing banfeed player with `oculusId` continues through the unchanged moderation path.
- `/ban-extend` still rejects a missing or unreadable current temporary expiry.
- Read-back mismatch, failed write, failed verification read, and Analytics failure retain their current safety behavior.
- Audit output handles a missing Oculus ID clearly and safely.
- Authorization tests explicitly allow each protected channel and reject `#general-chatting`, another guild, and an unauthorized user before any Unity request.
- The full repository test suite passes.

### Review gate

Review the diff to confirm it removes only the false identity prerequisite and does not change authorization, target environment, keys, or write verification.

## Phase 2: Optional ContestBot-to-Unity dev validation

The whiteboard checkout already provides code-level evidence that the game loads standalone `permaBan` and enforces it without `oculusId` or incident history. This ContestBot repository cannot automate or modify that game-client behavior.

If a configured dev bot and disposable dev player are readily available, perform this additional integration check:

1. Use a valid dev player with no `oculusId`, `permaBan`, or report history.
2. Confirm `/ban-status` reports an empty/unindexed state without failing.
3. Apply `/ban-permanent` using that player's Unity Player ID.
4. Confirm Default Player Data now contains `permaBan=true` without requiring any other key.
5. Run `/ban-remove-permanent` and confirm the key changes back as expected.
6. Repeat one normal operation against an already indexed dev player to detect regressions.
7. If convenient, use a dev game client to confirm join denial and restoration after removal.

### Review gate

Game-client testing is useful additional evidence but is not a blocker for this scoped ContestBot change. The required gate is automated ContestBot coverage plus verified Cloud Save read-back; dev integration should be performed when the necessary external setup is readily available.

## Phase 3: Staged production validation

1. Deploy the reviewed change without altering Render's Unity credentials or environment configuration.
2. Confirm `/ban-status` and a non-destructive status check still work for a known banfeed player.
3. Use one owner-approved real S2J or raw-submission case that previously failed because `oculusId` was absent.
4. Apply the intended ban using the Unity ID copied from the automated submission.
5. Confirm the command reports a verified write and creates the durable `#banfeed` audit.
6. Confirm `permaBan=true` in production Default Player Data.
7. Treat observed game-side denial as useful follow-up evidence, not as a deployment blocker that ContestBot can directly verify.

### Rollback

- If first-time writes fail or the game ignores the standalone key, revert the ContestBot change and restore the prior guard while investigating.
- Do not automatically reverse any ban that was successfully written and verified.
- Existing banfeed-player behavior remains the operational fallback.

## Optional later usability improvement

ContestBot could eventually extract the Unity Player ID directly from the trusted automated submission message and display both the Oculus and Unity IDs for confirmation. That would reduce copy/paste work and the chance of selecting the wrong real player.

This should be a separate change because it introduces Discord embed parsing, trusted-author checks, message-format coupling, and behavior that differs between submission threads and `#banfeed`.

## Separate future project: Protected Player Data

### Why this matters

The current game stores these moderation keys in Default Player Data:

- `permaBan`
- `tempBanUntilV2`
- `incidentHistory`
- `oculusId`
- Legacy `tempBanUntil`
- Legacy `flagHistory`

Default Player Data is writable by the authenticated player. A technically capable banned player may therefore be able to change or clear enforced moderation values outside the normal game UI. This vulnerability already exists and is independent of the first-time ContestBot fix.

Server-enforced moderation values should ultimately live in Protected Player Data, which players may read but only trusted services may write.

### What to bring to Strictly

Ask Strictly to review and decide:

1. Which keys are enforcement state and must move to Protected data. At minimum, evaluate `permaBan`, `tempBanUntilV2`, and `incidentHistory`.
2. Whether `oculusId` should remain Default lookup/display metadata, move to Protected data, or be replaced by a different identity index.
3. Which shipped game versions can read Protected Player Data and how older clients behave.
4. Whether the client currently fails open when Protected-data reads fail and whether that policy should change.
5. How `recordCorroboratedIncidentV2`, `adminFlagPlayerV2`, legacy `flagPlayer`, ContestBot, and Python moderation tools will write the new access class.
6. How existing production values will be copied and verified without losing active bans or incident history.
7. Whether a transition period should read both locations, with Protected taking precedence, before Default values are retired.
8. How rollback works after migration and whether Default enforcement values should be deleted, ignored, or retained temporarily.
9. What dev, staged production, telemetry, and adversarial tests are required before calling bans tamper-resistant.

### Suggested migration outline for later planning

1. Inventory readers, writers, access classes, legacy clients, and live key counts.
2. Add dual-read behavior with Protected values taking precedence.
3. Move all trusted writers to Protected data.
4. Backfill existing production moderation state and verify counts and sampled players.
5. Monitor enforcement and error rates through a compatibility window.
6. Stop trusting Default moderation values.
7. Remove or archive obsolete Default enforcement keys only after rollback risk is accepted.

This migration is broader and more expensive than the current ContestBot fix because it spans the Unity client, Cloud Code, production data, operator tools, compatibility behavior, and rollout recovery.

## Likely files for the immediate fix

- `moderation.js`: remove `oculusId` as a write prerequisite and format missing identity metadata.
- `index.js`: allow empty-state `/ban-status` and revise player-ID help text.
- `test/moderation.test.js`: first-time player, empty status, audit, and regression coverage.
- `README.md`: document that Unity IDs can come from trusted automated submissions as well as banfeed.
- `ai-plans/RENDER_SETUP.md`: add the focused dev and production acceptance checks.

## Definition of done for the immediate fix

- A valid first-time player can receive and clear a permanent ban without prior report history or `oculusId`.
- The plan records the whiteboard codebase evidence that standalone `permaBan=true` is enforced; optional live game-client validation is not required from this repository.
- Existing indexed-player moderation continues to work.
- The Doodle Boarders guild, protected-channel allowlist, and owner authorization gates remain unchanged and covered by tests.
- Every write is read back and verified before success is reported.
- Missing Oculus metadata is shown accurately rather than reported as an invalid Unity player.
- The full test suite passes and one staged production case succeeds.
- Protected Player Data migration remains documented as a separate, visible follow-up for Strictly.
