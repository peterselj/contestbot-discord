# Bulk Thread Cleanup - Planning Document

## Problem
The `#raw-submissions` forum channel (and potentially the guild) has hit Discord's active thread
limit (error 160006). With ~5000 total contest entries submitted since August 2025, the channel
has accumulated more active threads than Discord allows. New contest entries from the Unity game
are being rejected with a 400 error, blocking all submissions.

## Solution Overview
Add a cleanup command and scheduled task to the existing contestbot-discord bot that deletes
threads in `#raw-submissions` older than 45 days. Run an immediate bulk delete to unblock
submissions, then keep the count low automatically going forward.

## Why Delete vs Archive
Archiving threads still counts toward some Discord limits, and we have no use for old raw
submission threads after the monthly contest closes. Deletion is permanent but appropriate here.
Archived threads from a contest that ended 2+ months ago have no recovery value.

## Immediate Goal vs Long-Term Goal
- **Immediate**: Delete enough old threads to get below Discord's active thread limit so Unity
  submissions start working again today.
- **Long-term**: Run cleanup on a weekly schedule so this never happens again.

---

## Phase 1: Gather Required IDs

Before writing any code, collect these values and add them to Render environment variables:

1. **Get the `#raw-submissions` channel ID**
   - In Discord: enable Developer Mode (Settings → Advanced → Developer Mode)
   - Right-click on `#raw-submissions` → Copy Channel ID
   - Add to Render as env var: `RAW_SUBMISSIONS_CHANNEL_ID`

2. **Confirm bot has Manage Threads permission**
   - In Discord server settings → Integrations → the bot
   - Ensure "Manage Threads" is granted, or grant it
   - This permission is required to delete threads

---

## Phase 2: Add Cleanup Logic to index.js

Add two new pieces to the existing bot:

### 2a. Slash command: `/cleanup-old-threads`
- Admin-only command (same admin check used by `/set-target`)
- Accepts optional `dry_run` boolean parameter (default: true) so we can preview before deleting
- Accepts optional `days_old` integer parameter (default: 45)
- Responds immediately with "Starting cleanup..." then reports results when done
- Deletes threads in `#raw-submissions` older than N days
- Logs count of threads found, deleted, and skipped
- Handles rate limits with delays between deletions

### 2b. Scheduled weekly safety check
- Runs automatically every 7 days via `setInterval`
- Uses `enforceThreadLimit`: if active threads >= 750, deletes oldest until count reaches 500
- This is a count-based safety net, not an age-based cleanup
- Logs results to console (visible in Render logs)
- Note: age-based cleanup (`deleteOldThreads`) is available on-demand via `/cleanup-old-threads` but is not currently scheduled automatically

### Core deletion logic (shared by both)
```
async function deleteOldThreads(channelId, daysOld, dryRun):
  1. Fetch all ACTIVE threads from the channel
  2. Fetch all ARCHIVED threads from the channel (paginated — may be many pages)
  3. Combine both lists, deduplicate
  4. Filter: keep only threads where thread.createdAt < (now - daysOld)
  5. If dryRun: return count + oldest/newest dates found, don't delete
  6. If not dryRun:
       for each thread:
         DELETE /channels/{thread.id}
         wait 300ms between each (avoids rate limit: ~3/sec is safe)
         log progress every 50 deletions
  7. Return summary: { found, deleted, errors }
```

**Important**: Fetching archived threads requires pagination. Discord returns them in batches
of 100. Keep fetching until `has_more` is false. With ~5000 threads this may take a while.

---

## Phase 3: Register the New Slash Command

The `/cleanup-old-threads` command needs to be registered with Discord alongside the existing
commands in the `registerCommands()` function:

```
/cleanup-old-threads
  dry_run (boolean, optional) — Preview only, no deletions. Default: true
  days_old (integer, optional) — Delete threads older than this. Default: 45
```

---

## Phase 4: Test Locally Before Deploying

1. Run bot locally with `.env` set up
2. Run `/cleanup-old-threads dry_run:true days_old:45` — should report thread count without deleting
3. Verify the count looks right (should be several thousand)
4. Run `/cleanup-old-threads dry_run:false days_old:45` on a small test channel first if possible
5. If satisfied, run against real `#raw-submissions`

---

## Phase 5: Deploy and Run Immediate Cleanup

1. Push changes to GitHub → Render auto-deploys
2. Wait for Render to show the new deploy is live
3. In Discord, run: `/cleanup-old-threads dry_run:true days_old:45`
   - Confirm the thread count looks reasonable
4. Run: `/cleanup-old-threads dry_run:false days_old:45`
   - Watch Render logs for progress
   - With ~3000+ threads at 300ms each, expect 15–20 minutes to complete
5. After completion, have someone test submitting a contest entry from the Unity game
6. Confirm entries appear in `#raw-submissions` again

---

## Phase 6: Verify Scheduled Cleanup Works

1. After deploy, confirm the weekly scheduler is registered and logging at startup
2. Optionally test by temporarily setting the interval to 1 minute, checking logs, then reverting

---

## Environment Variables Needed

| Variable | Description |
|---|---|
| `DISCORD_TOKEN` | Already set in Render |
| `CLIENT_ID` | Already set in Render |
| `RAW_SUBMISSIONS_CHANNEL_ID` | **New** — channel ID for `#raw-submissions` |

---

## Risk Notes

- **Deletion is permanent** — run dry_run first every time
- **Rate limits** — the 300ms delay should keep us well under Discord's limits, but if errors
  appear, increase to 500ms
- **Long runtime** — a cleanup of thousands of threads takes many minutes; the slash command
  should send an initial reply immediately and edit/follow-up when done (Discord requires a
  response within 3 seconds of a slash command, then allows follow-up messages for 15 minutes)
- **Webhook security** — the existing webhook URL has been exposed; after this crisis is
  resolved, rotate it: delete ContestKoala webhook, create new one, update `DISCORD_CONTEST_WEBHOOK_URL`
  in DiscordManager.cs, republish game

---

## Success Criteria

- [x] `/cleanup-old-threads dry_run:true` reports the expected thread count
- [x] `/cleanup-old-threads dry_run:false` completes without errors
- [x] Contest entries from the Unity game appear in `#raw-submissions` after cleanup
- [x] Weekly scheduled cleanup runs without intervention
- [x] Thread count in `#raw-submissions` stays well below Discord's limit going forward
