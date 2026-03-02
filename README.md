# Contest Bot

A Discord bot that automatically cross-posts approved content from a private submissions forum to public monthly contest forums.

## Features

- ⭐ **Star Approval System**: React with ⭐ to approve posts for cross-posting
- 🔄 **Auto Cross-Posting**: Automatically creates new forum threads in target channels
- 🎛️ **Admin Commands**: Easy monthly target forum switching via Discord commands
- 🔒 **Security**: Protects private submission content from unauthorized access
- 📱 **Rich Embeds**: Clean, formatted cross-posts with original titles and images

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

---

*Private project for internal use*
