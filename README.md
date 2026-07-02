# Contest Bot

A Discord bot that cross-posts approved content from source channels to target channels, driven by emoji reactions. It supports multiple independent **routes** — each route maps an approval emoji + source channels to a target channel.

## Routes

| Route | Emoji | Sources | Target |
|-------|-------|---------|--------|
| **Star** (monthly contest) | ⭐ | `#raw-submissions` | monthly contest forum (e.g. `#volcano-aug25`) |
| **Thumbs** (boards) | 👍 | `#raw-submissions`, `#s2j` | set via `/set-thumbs-target` (e.g. `#🎨〢boards`) |

## Features

- ⭐👍 **Reaction Approval System**: React with a route's emoji to approve posts for cross-posting
- 🔄 **Auto Cross-Posting**: Creates new forum threads (or messages, for text-channel targets) in the route's target
- 🎛️ **Admin Commands**: Easy target switching per route via Discord commands
- 🔒 **Security**: Protects private submission content from unauthorized access
- 📱 **Image Re-Uploads**: Cross-posts own a fresh copy of each approved image

## Commands

- `/set-star-target <channel>` - Change the ⭐ target (admin only; typically updated monthly)
- `/set-thumbs-target <channel>` - Change the 👍 target (admin only)
- `/get-targets` - Display both current targets
- `/status` - Show bot status and configuration (one row per route, plus health)
- `/cleanup-old-threads` - Delete threads older than N days in #raw-submissions (admin only; supports `dry_run` and `days_old` options)

## Workflow

1. **Optional: Warm-up check**: Run `/status` command to ensure bot is awake and ready
2. Users submit content to a source channel
3. Moderators review and react with ⭐ (contest) or 👍 (boards) to approve posts
4. Bot automatically cross-posts approved content to the matching route's target
5. Admins update the ⭐ target forum monthly using `/set-star-target`

## Setup

### Local Development
1. Clone this repository
2. Install dependencies: `npm install`
3. Create `.env` file with your Discord bot token and client ID
4. Run: `node index.js`

### Production (Render.com)
See `ai-plans/RENDER_SETUP.md` for deployment instructions.

## Configuration

Bot settings are stored in `config.json`:
- `routes.<name>.emoji`: Reaction emoji that triggers the route
- `routes.<name>.sourceChannelNames`: Channels/forums the route listens in
- `routes.<name>.targetChannelName` / `targetChannelId`: Where approved posts go (`null` = route disabled until set via the route's set-target command)
- `adminUserIds`: Array of Discord user IDs with admin access

An old flat-format `config.json` is migrated to the routes format automatically on startup.

## Tech Stack

- **Platform**: Discord.js v14
- **Runtime**: Node.js
- **Hosting**: Render.com
- **Config**: JSON file storage

## Reaction Emoji Reference

After a moderator reacts with an approval emoji (⭐ or 👍), the bot responds with one of these:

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
- If a target changed, run `/set-star-target` or `/set-thumbs-target` to update it.

---

*Private project for internal use*
