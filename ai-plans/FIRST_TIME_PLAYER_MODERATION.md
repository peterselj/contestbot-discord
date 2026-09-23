# First-Time Player Moderation Plan

## Goal

Allow an authorized moderator to apply ContestBot ban commands to a real Doodle Board player who has never entered the report pipeline and therefore has no existing Cloud Save moderation metadata.

The change must preserve the current protection against creating Cloud Save records for Oculus usernames, mistyped Unity IDs, or identities from the wrong Unity environment.

## Current behavior and likely cause

ContestBot currently reads three Cloud Save keys for the supplied Unity Player ID:

- `oculusId`
- `tempBanUntilV2`
- `permaBan`

Before writing a ban, it requires `oculusId` to already exist. Players found in `#banfeed` generally satisfy this requirement because the report pipeline has already initialized their moderation data. A player can nevertheless have a valid Unity account and an Oculus-to-Unity mapping in the existing Cloud Code/Analytics lookup without having any of these Cloud Save keys. First-time contest offenders then fail the guard even when the supplied Unity Player ID is correct.

Channel selection is not part of this failure. Reaching the indexed-player error means authorization already succeeded in `#banfeed`, `#raw-submissions`, or `#s2j`.

## Target behavior

For every moderation command, ContestBot should follow this decision path:

1. Normalize and validate the submitted Unity Player ID's shape.
2. Read the player's existing Cloud Save moderation state.
3. If a non-empty `oculusId` exists, continue through the established moderation flow.
4. If `oculusId` is absent, perform an authoritative identity lookup using the same source that powers the working Oculus-to-Unity Cloud Code lookup.
5. Require the lookup to return the exact requested Unity Player ID and a non-empty Oculus ID in the same configured Unity environment.
6. Initialize only the missing `oculusId` Cloud Save metadata.
7. Apply the requested ban, read it back, and verify it as ContestBot does today.
8. Include the identity source and whether initialization occurred in the Discord audit.

ContestBot must stop without writing if the identity lookup is unavailable, ambiguous, mismatched, or returns no player.

## Safety invariants

- Never initialize a player from the slash-command text alone.
- Never treat the existence of a submission message as sufficient identity proof unless that message is cryptographically or operationally established as an authoritative bot-generated source.
- Never overwrite an existing non-empty `oculusId` automatically.
- If Cloud Save and the authoritative lookup return different Oculus IDs for the same Unity ID, fail closed and surface an identity-conflict error.
- Use the same Unity project and environment for identity resolution and Cloud Save writes.
- Keep initialization idempotent: retrying after a successful identity initialization must not create a second record or change identity.
- Preserve current owner/role and channel authorization.
- Preserve read-back verification for every ban write.
- Do not log service credentials or full raw service responses.
- Clearly distinguish a lookup failure from an invalid player, missing moderation metadata, and a write with an uncertain outcome.

## Phase 0: Confirm the data contract

### Work

- Identify the Cloud Code function or API behind the working lookup that returns `OCULUS_ID`, `UNITY_PLAYER_ID`, and `EVENT_TIMESTAMP`.
- Document its request parameters, response shape, authentication requirements, project ID, and environment behavior.
- Confirm whether it can resolve by Unity Player ID directly. If it only resolves Oculus ID to Unity ID, add or expose an exact Unity-ID lookup rather than scanning or guessing.
- In the Unity dashboard, compare one working banfeed player and one failing first-time submission player:
  - Authentication player existence
  - Identity lookup result
  - Cloud Save `oculusId`
  - Existing warning/report keys
- Verify that a Cloud Save Admin write can add `oculusId` and `permaBan` for an authenticated player with no prior Player Data record in the dev environment.

### Tests and evidence

- Save sanitized example responses for a found player, missing player, duplicate/ambiguous result, and service error.
- Record the exact behavior of an empty Cloud Save record versus an unknown Unity ID.
- Do not change production data during this phase.

### Review gate

Do not implement identity initialization until the authoritative lookup contract and required Unity service-account permissions are known.

## Phase 1: Introduce identity resolution without writes

### Work

- Add an identity resolver abstraction separate from `UnityModerationClient` so identity discovery and ban-state storage remain distinct responsibilities.
- Implement the authoritative Cloud Code/API resolver.
- Return a normalized result such as:

  ```js
  {
      found: true,
      unityPlayerId: '...',
      oculusId: '...',
      source: 'cloud-code'
  }
  ```

- Add explicit typed/error categories for not found, ambiguous result, environment mismatch, unavailable lookup, and malformed response.
- Add diagnostic stages that report only safe metadata.
- Initially expose this through `/ban-status` or an internal dry-run path only; do not initialize or modify Cloud Save yet.

### Automated tests

- Exact Unity ID and non-empty Oculus ID are accepted.
- Case or whitespace normalization follows the actual Unity ID contract without altering identifiers unexpectedly.
- A mismatched returned Unity ID is rejected.
- Empty, duplicate, malformed, and cross-environment results are rejected.
- Network timeout and non-success responses produce actionable errors and no writes.
- Existing Cloud Save players continue to use the established fast path.

### Review gate

Demonstrate that the two known failing examples resolve correctly in a read-only dev or production-safe lookup, while fabricated IDs fail without a Cloud Save write.

## Phase 2: Add safe first-time initialization

### Work

- Replace `assertIndexedPlayerState` with a flow that distinguishes:
  - existing indexed player;
  - verified player requiring initialization;
  - unverified or conflicting identity.
- For a verified first-time player, write the missing `oculusId` to Cloud Save and read it back before attempting the ban write.
- Never overwrite a populated `oculusId`. Fail on conflicts and require manual investigation.
- Make the initialization result explicit: `existing`, `initialized`, or `conflict`.
- If identity initialization succeeds but the subsequent ban fails, report that exact partial outcome. A retry should safely reuse the newly initialized identity.
- Keep the existing uncertain-write protections for the ban itself.

### Automated tests

- First-time verified player: initialize identity, verify it, write ban, verify ban.
- Existing indexed player: no identity write, normal ban flow.
- Existing matching identity with no ban keys: normal ban write.
- Existing conflicting identity: no writes.
- Unknown or malformed player: no writes.
- Identity write accepted but read-back differs: stop before ban.
- Identity initialization succeeds but ban write fails: report partial state and safe retry guidance.
- Repeating the same command after initialization is idempotent with respect to identity.

### Review gate

Review the exact order of network calls and all partial-failure messages before enabling this path against production.

## Phase 3: Improve moderator feedback and auditing

### Work

- Replace the current catch-all message with distinct moderator-facing errors:
  - Unity player not found by the authoritative identity service.
  - Identity service temporarily unavailable; nothing was written.
  - Player verified, but Cloud Save initialization failed.
  - Existing Cloud Save identity conflicts with the authoritative lookup.
  - Ban write outcome uncertain; run `/ban-status` before retrying.
- On success, state whether ContestBot initialized a first-time moderation record.
- Add audit fields for identity source and initialization state.
- Keep responses ephemeral while retaining the durable `#banfeed` audit after verified writes.
- Update the slash-command help and README so they no longer imply that only IDs already present in `#banfeed` are valid.

### Automated tests

- Assert each error maps to the correct underlying condition.
- Assert user-controlled text remains mention-safe and formatting-safe.
- Assert successful first-time initialization is visible in the durable audit.

### Review gate

Have an owner review the moderator-facing language using mocked examples before deployment.

## Phase 4: Dev integration and staged production validation

### Dev validation

1. Run the full unit test suite.
2. Use a known dev player with no moderation keys.
3. Run the read-only identity resolution path and compare both IDs with Unity dashboards.
4. Apply a temporary or permanent test ban.
5. Confirm `oculusId` and the ban key were created and read back correctly.
6. Repeat the command to confirm initialization is not repeated.
7. Test fabricated IDs, an Oculus username in the player-ID field, lookup downtime, and an injected identity conflict; all must produce zero ban writes.
8. Confirm Analytics and Discord audits contain the expected identity and initialization metadata.

### Production validation

1. Deploy with first-time initialization behind a feature flag, default off.
2. Confirm ordinary banfeed moderation remains unchanged.
3. Enable read-only identity resolution and validate a known S2J example.
4. Enable writes for owners only.
5. Perform one owner-approved first-time ban using a known real submission.
6. Verify Cloud Save, game behavior, the private result, and the durable audit before expanding use.

### Review gate

Production enablement requires successful dev evidence and explicit owner approval. A failed identity lookup must never be bypassed automatically.

## Phase 5: Cleanup and operational documentation

### Work

- Remove the feature flag only after the staged production validation period.
- Document required Unity roles and any new environment variables without committing secrets.
- Add a troubleshooting matrix covering Cloud Save, identity lookup, permissions, environment mismatches, and partial writes.
- Document how to disable first-time initialization without disabling moderation for already indexed banfeed players.
- Retain regression fixtures for a first-time player and an existing banfeed player.

## Rollback strategy

- Keep the existing indexed-player path intact throughout development.
- Gate only the new identity-resolution/initialization behavior.
- If the new service is unhealthy, disable first-time initialization and continue supporting already indexed players.
- Do not delete newly initialized identity records during rollback; they are verified mappings and make retries deterministic.
- Never automatically reverse a verified ban as part of an application rollback.

## Likely code areas

- `moderation.js`: identity-resolution boundary, initialization state machine, verification, and error categories.
- `index.js`: dependency wiring, feature flag, moderator responses, and audit context.
- `test/moderation.test.js`: identity, initialization, conflict, and partial-failure coverage.
- `README.md`: supported player sources and operator behavior.
- `ai-plans/RENDER_SETUP.md`: deployment variables, Unity permissions, and staged acceptance steps.

The exact Cloud Code client module and configuration names should be chosen only after Phase 0 confirms the existing lookup contract.

## Definition of done

- A verified, first-time contest submitter can be banned without prior report history or a pre-existing Cloud Save moderation record.
- A fabricated or mistyped player identifier cannot cause a Cloud Save write.
- Existing banfeed-player moderation continues to work without behavioral regression.
- Identity conflicts and partial failures stop safely and tell the moderator what happened.
- Unit tests cover all decision branches, and dev plus staged production evidence is recorded.
- Operational documentation explains configuration, rollout, troubleshooting, and rollback.
