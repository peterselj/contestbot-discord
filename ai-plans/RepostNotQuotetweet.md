# Repost, Not Quote-Tweet — Revision Plan

## Problem

When the bot cross-posts an approved submission from `#raw-submissions` to a monthly contest forum, it currently creates an **embed that references the original image's Discord CDN URL**. This is the "quote tweet" problem: the cross-post doesn't own a copy of the image — it just points back to the original.

**The specific code** (index.js, inside the `messageReactionAdd` handler):
```javascript
const attachment = message.attachments.first();

const embedContent = {
    embeds: [{
        title: message.content || 'Submission',
        description: message.content || '*No description provided*',
        image: {
            url: attachment.url   // ← THIS IS THE PROBLEM
        },
        timestamp: message.createdAt
    }]
};
```

When the original `#raw-submissions` post is later deleted (manually or by `/cleanup-old-threads`), the CDN URL dies and the image in the monthly contest forum **disappears**. This already happened to Jan/Feb contest entries after the bulk-delete cleanup.

## Solution

Instead of embedding the original CDN URL, the bot should:
1. **Download** the image attachment(s) into memory as a Buffer
2. **Re-upload** the image(s) as new file attachments when creating the cross-post thread

This makes the cross-posted thread a fully **independent copy**. Deleting the original has zero effect on the contest forum.

## Technical Approach

### Discord.js API (v14)

Our `discord.js` version (`^14.21.0`) provides `AttachmentBuilder` for constructing file uploads from Buffers:

```javascript
const { AttachmentBuilder } = require('discord.js');

// Download the image into memory
const response = await fetch(attachment.url);
const buffer = Buffer.from(await response.arrayBuffer());

// Wrap it as a new Discord attachment
const file = new AttachmentBuilder(buffer, { name: attachment.name });
```

The `threads.create()` call already accepts a `files` array in its `message` option:

```javascript
await targetChannel.threads.create({
    name: threadTitle.slice(0, 100),
    message: {
        content: '...optional description...',
        files: [file]   // ← re-uploaded image lives here now
    }
});
```

### Node.js `fetch`

Node 18+ has global `fetch()` built in. Our Render deployment should be running Node 18+. No new dependencies needed. If for some reason an older Node version is in play, we already have `http`/`https` available as a fallback, but this shouldn't be necessary.

## Phases

### Phase 1: Modify the cross-post to re-upload images

**File:** `index.js` — the `messageReactionAdd` handler (~lines 270–340)

Changes:
1. **Add `AttachmentBuilder` to the require** at the top of the file (line 6):
   ```javascript
   const { Client, GatewayIntentBits, Partials, SlashCommandBuilder, REST, Routes, AttachmentBuilder } = require('discord.js');
   ```

2. **Download ALL image attachments** (not just `.first()`):
   - Filter to image content types only (`image/png`, `image/jpeg`, `image/gif`, `image/webp`)
   - Download each into a Buffer via `fetch()`
   - Wrap each in an `AttachmentBuilder`

3. **Replace the embed-based cross-post with a file-based cross-post**:
   - Remove the `image: { url: attachment.url }` from the embed
   - Instead, pass the `files` array to the thread creation message
   - Keep the embed for metadata (title, description, timestamp) but without the image URL
   - OR simplify by dropping the embed entirely and just posting the files with a text `content` line for attribution

4. **Keep the embed for non-image metadata** (optional, but nice):
   ```javascript
   message: {
       content: messageContent || undefined,
       embeds: [{
           title: message.content || 'Submission',
           description: message.content || '*No description provided*',
           timestamp: message.createdAt
       }],
       files: downloadedAttachments
   }
   ```

### Phase 2: Handle edge cases

1. **Multiple attachments**: Loop over `message.attachments` (it's a Collection), not just `.first()`. Download and re-upload all images.

2. **Non-image attachments**: Skip any attachment whose `contentType` doesn't start with `image/`. Log a warning.

3. **File size limits**: Discord free tier allows 25 MB per file. If an attachment exceeds this, log a warning and react with ❌. (In practice, user-uploaded images in Discord are already within limits since they were uploaded to Discord in the first place, so this is mostly a safety check.)

4. **Download failure**: If `fetch()` fails (network error, CDN hiccup), catch the error, log it, and react with ❌ on the original message. Don't create a broken thread.

### Phase 3: Test

1. **Local test**: Star-react to a test post in `#raw-submissions` and verify the new thread in the target forum contains re-uploaded images (not CDN-linked embeds).

2. **Deletion test**: After cross-posting, delete the original `#raw-submissions` post. Confirm the contest forum images **still display**.

3. **Multiple images**: Test a submission with 2+ images to confirm all are cross-posted.

4. **Non-image attachment**: Test a submission with a PDF or text file to confirm it's skipped gracefully.

### Phase 4: Deploy

Push to GitHub → Render auto-deploys. Monitor logs for any errors on the next real star-reaction.

## What This Does NOT Change

- The star-emoji reaction flow (unchanged)
- The `/set-target`, `/get-target`, `/status` commands (unchanged)
- The `/cleanup-old-threads` command (unchanged — and now safe to use!)
- The thread-limit enforcer (unchanged)
- The health check server (unchanged)

## Estimated Diff Size

Small. The change is ~20-30 lines in `index.js`:
- 1 line: add `AttachmentBuilder` to the import
- ~15 lines: replace the embed construction block with download + re-upload logic
- ~5 lines: error handling for download failures

No new files. No new dependencies.

## Summary

| Aspect | Before (quote-tweet) | After (repost) |
|--------|----------------------|-----------------|
| Image storage | CDN URL reference to original | Independent re-uploaded copy |
| Survives original deletion | ❌ No | ✅ Yes |
| Attachments handled | First only | All images |
| New dependencies | — | None |
| Complexity | Low | Low |
