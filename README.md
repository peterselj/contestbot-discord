# Contest Bot

> **Deprecated for future development:** Contest Bot is being consolidated into
> [Doodle Board](https://github.com/mrjoelkemp/whiteboard) under
> `services/discord-bot/`. Follow
> [Doodle Board PR #627](https://github.com/mrjoelkemp/whiteboard/pull/627) for the
> history-preserving import and repository integration. Direct future bot changes
> to that repository; this standalone repository is retained for historical reference.
>
> The import and Render deployment cutover are separate. This notice does not
> change the running bot, Discord application, or Render source connection. Until
> cutover is verified, the deployment instructions below describe the original
> repository setup; do not assume merging the import automatically moves deployment.

A Discord bot that cross-posts approved content from source channels to target channels, driven by emoji reactions. It supports multiple independent **routes** — each route maps an approval emoji + source channels to a target channel.

## Routes

| Route | Emoji | Sources | Target |
|-------|-------|---------|--------|
| **Star** (monthly contest) | ⭐ | `#raw-submissions` | monthly contest forum (e.g. `#volcano-aug25`) |
| **Thumbs** (boards) | 👍 | `#raw-submissions`, `#raw-picasso`, `#s2j` | set via `/set-thumbs-target` (e.g. `#🎨〢boards`) |
| **Picasso** (challenge contest) | 🎨 | `#raw-picasso` | Picasso monthly contest forum (e.g. `#picasso-volcano-aug26`) |

## Features

- ⭐👍🎨 **Reaction Approval System**: React with a route's emoji to approve posts for cross-posting
- 🔄 **Auto Cross-Posting**: Creates new forum threads (or messages, for text-channel targets) in the route's target
- 🎛️ **Admin Commands**: Easy target switching per route via Discord commands
- 🔒 **Security**: Protects private submission content from unauthorized access
- 📱 **Image Re-Uploads**: Cross-posts own a fresh copy of each approved image
- 👤 **Player Attribution**: Automated submissions include the player name and Oculus ID, for example: Submitted by **@S2JBot** on behalf of **Daisy Malcom** (Brayleze145). Both forum and text targets use this caption. Missing account IDs are omitted; when no labelled name is available, the original forum title is included for context. Attribution survives quarantine and restoration; captions do not ping users.
- 🧹 **Exact Image Deduplication**: Moves repeated decoded-pixel matches to the private `#dupes` forum while preserving player attribution

## Commands

Commands are registered per server. Doodle Boarders receives the contest-routing, cleanup, status,
and moderation commands. Doodle Board Devs receives the Unity message-inspection and alert commands.
The bot also enforces these exact server IDs at runtime.

- `/set-star-target <channel>` - Change the ⭐ target (admin only; typically updated monthly)
- `/set-thumbs-target <channel>` - Change the 👍 target (admin only)
- `/set-picasso-target <channel>` - Change the 🎨 Picasso target (admin only; typically updated monthly)
- `/get-targets` - Display all current targets
- `/status` - Show bot status and configuration (one row per route, plus health)
- `/cleanup-old-threads` - Delete threads older than N days in #raw-submissions (admin only; supports `dry_run` and `days_old` options)

Owner-only Doodle Board moderation commands can be used only in `#banfeed`, `#blocked-boards`, `#raw-submissions`, `#raw-picasso`, and `#s2j`. Every command requires the **long Unity Player ID** shown in the trusted submission or banfeed message, never the Oculus username. A player does not need prior report history or an existing `oculusId`; ContestBot writes the requested ban key and verifies it by reading it back:

- `/ban-status player-id:<id>` - Read `oculusId`, `tempBanUntilV2`, and `permaBan`
- `/ban-until player-id:<id> date:YYYY-MM-DD reason:<text>` - Set the temporary expiry at midnight `America/New_York`
- `/ban-extend player-id:<id> days:<N> reason:<text>` - Extend the current temporary expiry by a positive number of days
- `/ban-clear-temporary player-id:<id> reason:<text>` - Clear only the temporary ban
- `/ban-permanent player-id:<id> reason:<text>` - Set the permanent ban
- `/ban-remove-permanent player-id:<id> reason:<text>` - Remove only the permanent ban

Moderation reads and writes use Protected Player Data through Unity Cloud Save Admin REST. The Default `oculusId` is a lookup label only; Default ban values never become authority. Existing slash names and arguments are unchanged. Writes use existing-item write locks, verify Protected, then conditionally mirror the affected ban key to Default for supported older clients and verify that mirror before reporting success. A conflict or uncertain/partial result asks the operator to inspect `/ban-status` before retrying; the bot never rolls back newer Protected data. The invoking moderator receives a private ephemeral result, and every verified write also creates a durable audit message in private `#banfeed`. ContestBot submits `moderationBanAdjusted` best-effort; an Analytics failure is shown as a warning and does not undo the verified Cloud Save result.

In `#banfeed`, open a timeout post's message menu and choose **Apps → Review ban**. The private review shows the expiry recorded on the post and a copyable Unity ID. Choose **🚫 Extend by 30 days** or **💣 Permanently ban**, then confirm. ContestBot checks live state after confirmation. The extension follows `/ban-extend` and adds 30 days to the later of now and the existing temporary expiry. A review expires after 60 seconds at each step.

Set `DISCORD_BANFEED_WEBHOOK_ID` to Spidey's trusted banfeed webhook ID to enable reviews. Unity Cloud Code sends compact posts and evidence captions directly. Match the short case reference on both posts and reveal **Case details** on the timeout post for the full ID and environment. Earlier post layouts also support review.

### Submission forums

In `#raw-submissions`, `#raw-picasso`, and `#s2j`, use each forum's existing approval emoji and look for ContestBot's ✅ when the public post succeeds. Updated Unity clients send the player name, Oculus ID, and Unity ID code block in the original post alongside the artwork.

**Apps → Review submission** shows the submitting identity and copyable Unity ID to moderation owners. Current submissions come from webhooks embedded in the game client, so verify the player independently before acting on the displayed ID. The permanent-ban button is available only for webhook IDs listed in `DISCORD_VERIFIED_SUBMISSION_WEBHOOK_IDS` (comma-separated). Reserve that setting for server-only webhooks that authenticate the sender and bind the artwork and Unity ID to that account in the bot's `UNITY_ENVIRONMENT`. The existing game-client webhook IDs always receive copy-only review.

### Gallery upload safety

The exact-image registry uses three private channels with separate responsibilities:

- `#known-bad-inbox` (`1554180848377663569`) holds owner-proposed reference PNGs and registry audit replies.
- `#blocked-boards` (`1554180979009130556`) receives player attempts that match an already-published exact reference. Existing owner-only ban commands are permitted there.
- `#detected-bad-feed` (`1553896700257509477`) is reserved for the later similarity-review pilot; it does not imply that a posted candidate is confirmed bad.

Posting an attachment does not change the registry. In `#known-bad-inbox`, an owner must explicitly run one of these commands:

- `/known-bad-add message-link:<link>` - Decode the one attached Doodle Board PNG, compute its canonical full-pixel digest, and add/reactivate it in the private Unity Cloud Save registry.
- `/known-bad-revoke reference-id:<id> reason:<text>` - Revoke an active exact reference while retaining its audit history.
- `/known-bad-list` - List active neutral reference IDs and the current manifest version.

The bot accepts only a single `4096x2048` saved gallery PNG per proposal (not the `4098x2045` live canvas texture). Raw images remain in the locked Discord inbox; Cloud Save stores the digest registry and audit metadata, not image bytes. Registry changes do not automatically publish a client manifest, so an owner command cannot silently change live game behavior.

Owner mutations are serialized within the single bot process, use write locks for existing data, and are read back before a success reply. Every result identifies its Unity environment. An uncertain write outcome asks the owner to run `/known-bad-list` before retrying. Run one bot instance; do not start a second copy against the same Discord application for acceptance testing.

## Workflow

1. **Optional: Warm-up check**: Run `/status` command to ensure bot is awake and ready
2. Users submit content to a source channel
3. ContestBot keeps the first exact image and moves later matches to private `#dupes`
4. Moderators review and react with ⭐ (regular contest), 🎨 (Picasso contest), or 👍 (boards) to approve posts
5. Bot automatically cross-posts approved content to the matching route's target
6. Admins update the ⭐ and 🎨 target forums monthly using `/set-star-target` and `/set-picasso-target`

## Setup

### Local Development
1. Clone this repository
2. Install dependencies: `npm install`
3. Create `.env` file with the environment variables listed below (use `UNITY_ENVIRONMENT=dev` for local acceptance testing)
4. Run: `node index.js`

### Moderation environment variables

These values belong in local `.env` or Render's secret environment settings. Never commit credential values.

| Variable | Value |
|---|---|
| `UNITY_ENVIRONMENT` | Exactly `dev` or `production`; no implicit default is used |
| `UGS_CLI_SERVICE_KEY_ID` | Key ID for the `oculusid_lookups` Unity service account |
| `UGS_CLI_SERVICE_SECRET_KEY` | Secret for the same Unity service account |
| `DUPES_CHANNEL_ID` | Optional override for the private dupes forum; defaults to `1553881412036464801` |

The service account requires **Unity Environments Viewer** and **Cloud Save Editor**. Those same credentials store the gallery-safety registry as private Game Data. ContestBot uses project `78bb0c7c-645b-4cb2-ae06-d51d5c93420b` and selects the fixed dev/production environment ID from `UNITY_ENVIRONMENT`.

### Production (Render.com)
See `ai-plans/RENDER_SETUP.md` for deployment instructions.

## Configuration

Bot settings are stored in `config.json`:
- `routes.<name>.emoji`: Reaction emoji that triggers the route
- `routes.<name>.sourceChannelNames`: Channels/forums the route listens in
- `routes.<name>.targetChannelName` / `targetChannelId`: Where approved posts go (`null` = route disabled until set via the route's set-target command)
- `adminUserIds`: Array of Discord user IDs with admin access

An old flat-format `config.json` is migrated to the routes format automatically on startup.

### Exact image deduplication

New images in `#raw-submissions`, `#raw-picasso`, and `#s2j` are decoded to canonical RGBA pixels and SHA-256 hashed. `#banfeed` is explicitly excluded. The first image remains in its source; an exact match seen during the process's rolling 45-day window is re-uploaded to private `#dupes`, and only after that copy succeeds is the source post removed. Errors fail open and leave the source untouched.

The in-memory index has no database or persistent-disk cost and resets on a restart or deployment. `known-image-fingerprints.json` contains the small reviewed set that must survive restarts; all initial rules quarantine rather than delete. Decoding is serialized, capped at 25 MiB compressed and 12 million pixels, and uses a small Sharp cache.

To review a new persistent image, run `npm run fingerprint-image -- path/to/image.png`, then add the printed full SHA-256 to `known-image-fingerprints.json` through a normal code review. Never derive a rule from a filename or partial hash.

The quarantine post preserves the original player, source, caption, timestamp, and image. Approval reactions still credit that player. Reacting ↩️ as an administrator restores a fresh copy to the recorded source and archives the quarantine thread. The source ID stored by ContestBot is authoritative; forum tags are only operator-friendly labels. `/status` reports permissions, rule/index counts, the most recent fingerprint time, and the last dedupe error.

### Unity error alerts

ContestBot can match case-insensitive phrases in messages from the verified Unity app, including
plain text and visible embed titles, descriptions, field names, and field values. Alert rules are
stored in a bot-authored message in a private `#contestbot-config` channel so they survive service
restarts and deployments.

Run alert commands in the channel containing the Unity notifications:

- `/alert-add phrase:<text> recipient:<user> cooldown-minutes:<optional>`
- `/alert-remove phrase:<text> recipient:<user>`
- `/alert-list`
- `/alert-test message-link:<link>` (previews matches without pinging)

Alert management is restricted to server administrators (or user IDs listed in `adminUserIds`).
The default cooldown is 10 minutes; set it to `0` to ping on every matching Unity message.

## Tech Stack

- **Platform**: Discord.js v14
- **Runtime**: Node.js
- **Hosting**: Render.com
- **Config**: JSON file storage

## Reaction Emoji Reference

After a moderator reacts with an approval emoji (⭐, 🎨, or 👍), the bot responds with one of these:

| Reaction | Meaning |
|----------|---------|
| ✅ | Cross-post succeeded — the post is now live in the target forum |
| ❌ | Cross-post failed — see troubleshooting below |
| ⚠️ | Attachment could not be retrieved — see troubleshooting below |

## Troubleshooting

### ⚠️ Yellow triangle on a post
The bot re-fetched the message from Discord but found no attachment on it. This typically means:
- The original submission was edited to remove its image, or the message was deleted and re-posted without one.
- Less commonly, a transient Discord API hiccup returned an empty attachment list.

**Steps:**
1. Open the original post in `#raw-submissions` and confirm the image is still there.
2. If the image is present, remove your ⭐ reaction and re-add it to trigger another attempt.
3. If the retry also gets ⚠️, right-click the image in the post → Save, then manually create a thread in the target forum and upload the image yourself. No need to involve the submitter — the image is right there.

### ❌ Red X on a post
The bot retrieved the attachment but failed while downloading or uploading it. Common causes:

**File too large** — Discord's bot upload limit is 8 MB (25 MB on Nitro servers). If the image exceeds this, the bot cannot re-upload it.
- Ask the submitter to compress or resize the image and re-submit.

**Expired CDN URL / HTTP 404** — Old posts can have signed CDN URLs that expire. The bot now forces a fresh Discord message fetch on each download attempt, tries both Discord's attachment URL and proxy URL, and treats CDN 404s as retryable.
- If it fails repeatedly, check the Render.com logs for `Attachment fetch via url failed` and `Attachment fetch via proxyURL failed`.
- If both URLs return 404 across all retries, Discord may no longer be serving that attachment to the bot. Right-click the image in the original post, save it, and manually create the target forum thread.

**Permission / API error** — The bot may have lost access to the target channel, or the target was deleted/renamed.
- Run `/get-targets` to confirm the targets are set correctly.
- Run `/status` to check the bot is connected and the target channels resolve.
- If a target changed, run its matching `/set-star-target`, `/set-picasso-target`, or `/set-thumbs-target` command.

---

*Private project for internal use*
