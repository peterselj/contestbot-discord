# Contest Bot

A Discord bot that automatically cross-posts approved content from a private submissions forum to public monthly contest forums.

## Features

- ⭐ **Star Approval System**: React with ⭐ to approve posts for cross-posting
- 🔄 **Auto Cross-Posting**: Automatically creates new forum threads in target channels
- 🎛️ **Admin Commands**: Easy monthly target forum switching via Discord commands
- 🔒 **Security**: Protects private submission content from unauthorized access
- 📱 **Image Re-Uploads**: Cross-posts own a fresh copy of each approved image

## Commands

- `/set-target <forum>` - Change the monthly target forum (admin only)
- `/get-target` - Display current target forum
- `/status` - Show bot status and configuration
- `/cleanup-old-threads` - Delete threads older than N days in #raw-submissions (admin only; supports `dry_run` and `days_old` options)

## Workflow

1. **Optional: Warm-up check**: Run `/status` command to ensure bot is awake and ready
2. Users submit content to `#raw-submissions` (private forum)
3. Moderators review and react with ⭐ to approve posts
4. Bot automatically cross-posts approved content to current monthly forum
5. Admins update target forum monthly using `/set-target` command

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
- `sourceChannelName`: Source forum (default: "raw-submissions")
- `targetChannelName`: Current monthly target forum
- `approvalEmoji`: Emoji for approval (default: ⭐)
- `adminUserIds`: Array of Discord user IDs with admin access

## Tech Stack

- **Platform**: Discord.js v14
- **Runtime**: Node.js
- **Hosting**: Render.com
- **Config**: JSON file storage

## Reaction Emoji Reference

After a moderator reacts with ⭐, the bot responds with one of these:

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

**Permission / API error** — The bot may have lost access to the target forum, or the target forum was deleted/renamed.
- Run `/get-target` to confirm the target forum is set correctly.
- Run `/status` to check the bot is connected and the target channel resolves.
- If the target changed, run `/set-target` to update it.

---

*Private project for internal use*
