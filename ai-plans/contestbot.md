# Contest Bot - Planning Document

## Overview
This document outlines the plans and specifications for building a Discord bot designed for content curation and cross-posting between Discord forums.

## Bot Purpose
The bot manages content flow from a private raw submissions forum to public monthly contest forums:
- Monitor `#raw-submissions` forum for posts with image attachments
- Cross-post approved content (marked with star emoji reactions) to monthly contest forums
- Current target: `#volcano-aug25` (changes monthly)
- Maintain security of the raw submissions forum

## Core Features
- [x] Basic Discord bot setup and connection
- [x] Emoji reaction monitoring system (star emoji ⭐)
- [x] Forum post detection and filtering (images only)
- [x] Cross-posting functionality between forums
- [x] Rich embed cross-posts with clean formatting
- [x] Visual feedback system (✅/❌ reactions)
- [x] Security controls for raw submissions access
- [x] Error handling and logging
- [x] Forum channel support (creates new threads)
- [x] Original post title preservation
- [x] Monthly target forum configuration system
- [x] Admin commands for configuration
  - [x] `/set-target <forum>` - Change monthly target forum
  - [x] `/get-target` - Display current target forum  
  - [x] `/status` - Show bot status and configuration
  - [ ] `/cross-post <message-link>` - Manual cross-posting (future feature)
  - [ ] `/help` - Display available commands (future feature)

## Security Requirements
- **Critical**: Restrict access to `#raw-submissions` forum
- Only authorized moderators/admins should access raw content
- Bot should not expose raw submission content to unauthorized users
- Implement permission checks before any cross-posting actions

## Technical Stack
- **Platform**: Discord.js (Node.js)
- **Database**: JSON file or SQLite (for storing target forum configs)
- **Hosting**: Replit (free tier) - 24/7 availability without local hardware
- **Key Discord APIs**: 
  - Forum channels and threads
  - Message reactions
  - Message attachments
  - Channel permissions

## Bot Commands (Planned)
- `/set-target <forum-channel>` - Set the current monthly target forum (admin only)
- `/get-target` - Display current target forum
- `/cross-post <message-link>` - Manually cross-post a specific message (admin only)
- `/status` - Show bot status and configuration
- `/help` - Display available commands

## Workflow
1. **Content Submission**: Users post images to `#raw-submissions` (restricted access)
2. **Content Review**: Moderators review submissions in the secure forum
3. **Approval Process**: Moderator reacts with ⭐ emoji to approved posts
4. **Auto Cross-Post**: Bot detects star reaction and cross-posts to current monthly forum
5. **Monthly Update**: Admin updates target forum using `/set-target` command

## Database Schema (Draft)
```
Config:
- target_forum_id (current monthly forum channel ID)
- target_forum_name (human-readable name like "volcano-aug25")
- last_updated (timestamp)
- admin_user_ids (authorized users)

CrossPosts:
- original_message_id (from #raw-submissions)
- cross_posted_message_id (in target forum)
- timestamp
- approved_by_user_id
- target_forum_id
```

## Event Handlers Needed
1. **Message Reaction Add**: Detect when ⭐ is added to posts in `#raw-submissions` ✅ **COMPLETE**
2. **Message Create**: Optional - log new submissions for monitoring
3. **Ready**: Bot startup and configuration loading ✅ **COMPLETE**

## Permission Requirements
- **Bot Permissions**:
  - Read Messages/View Channels (both forums) ✅ **WORKING**
  - Send Messages (target forum only) ✅ **WORKING**
  - Add Reactions (for confirmation) ✅ **WORKING**
  - Embed Links (for rich cross-posts) ✅ **WORKING**
  - Create Public Threads (for forum posting) ✅ **WORKING**
  
- **Channel Permissions**:
  - `#raw-submissions`: Restricted to mods/admins + bot ✅ **WORKING**
  - Target forum: Public reading, bot can post ✅ **WORKING**

## Development Phases
1. **Phase 1**: Basic bot setup and Discord connection (local development) ✅ **COMPLETE**
2. **Phase 2**: Emoji reaction monitoring in `#raw-submissions` ✅ **COMPLETE**
3. **Phase 3**: Cross-posting functionality to target forum ✅ **COMPLETE**
4. **Phase 4**: Forum channel support and thread creation ✅ **COMPLETE**
5. **Phase 5**: Local testing and functionality validation ✅ **COMPLETE**
6. **Phase 6**: Admin commands for target forum management ✅ **COMPLETE**
7. **Phase 7**: Replit deployment preparation ✅ **COMPLETE**
   - Configure environment variables for production ✅
   - Set up Replit project structure ✅
   - Test bot functionality in Replit environment (pending)
8. **Phase 8**: Hosting platform research and deployment
   - Research hosting alternatives (Replit vs Render vs Fly.io) ⏳ **IN PROGRESS**
   - Deploy to chosen platform
   - Configure 24/7 availability
   - Monitor bot uptime and performance
9. **Phase 9**: Security hardening and error handling
10. **Phase 10**: Logging and monitoring features

## Technical Considerations
- **Forum vs Channel**: Discord forums use threads, need to handle thread creation ✅ **SOLVED**
- **Image Handling**: Bot uses Discord CDN links (no re-upload needed) ✅ **WORKING**
- **Rate Limiting**: Discord API limits - especially important for image operations
- **Duplicate Prevention**: Track cross-posted messages to avoid duplicates
- **Error Recovery**: Handle cases where target forum is deleted/renamed

## Hosting Platform Research (Phase 8)

### Requirements for "Set & Forget" Operation:
- ✅ **Free tier available** - No ongoing costs
- ✅ **24/7 uptime** - Bot responds immediately to star reactions
- ✅ **Zero maintenance** - No manual wake-up required
- ✅ **GitHub integration** - Easy deployment from repository
- ✅ **Environment variables** - Secure token storage

### Platform Comparison:

#### 🔄 **Replit (Original Choice)**
**Pros:**
- Simple setup and deployment
- Good GitHub integration
- Built-in environment variables (Secrets)

**Cons:**
- ❌ **Annoying UI changes** - Lots of prompts for building from scratch
- ❌ **Sleep on free tier** - May require keep-alive mechanisms
- ❌ **Manual interaction needed** - Less "set & forget"

#### 🚀 **Render.com** 
**Pros:**
- ✅ **True 24/7 free tier** - No sleep/wake cycles
- ✅ **GitHub auto-deploy** - Push to GitHub = automatic deployment
- ✅ **Zero maintenance** - Perfect "set & forget"
- ✅ **Simple environment variables**
- ✅ **No manual prompts** - Just works

**Cons:**
- Limited to 750 hours/month (still covers 24/7)
- Slower cold starts (but bot stays warm)

#### ✈️ **Fly.io**
**Pros:**
- Good GitHub integration
- Reliable uptime
- Docker-based (more control)

**Cons:**
- ❌ **More complex setup** - Requires Dockerfile
- ❌ **Credit card required** - Even for free tier
- ❌ **Less beginner-friendly**

### **Recommendation: Render.com** 🏆
**Best fit for "set & forget" Discord bot:**
- Deploy once from GitHub ✅
- Runs 24/7 without sleep ✅
- Auto-redeploys on GitHub pushes ✅
- Zero manual intervention needed ✅
- Free tier covers our needs ✅

### Updated Phase 8 Plan:
1. **Deploy to Render.com** instead of Replit
2. **Connect GitHub repository** for auto-deployment
3. **Set environment variables** (Discord token, Client ID)
4. **Test 24/7 operation** - bot should respond immediately to star reactions
5. **Verify auto-updates** - GitHub pushes automatically deploy

## Current Bot Features (Working)
✅ **Star Emoji Detection**: Monitors ⭐ reactions in `#raw-submissions`
✅ **Forum Support**: Properly handles Discord forum channels (type 15)
✅ **Thread Creation**: Creates new forum threads in target channel
✅ **Title Preservation**: Uses original post title for cross-posted threads
✅ **Rich Embeds**: Creates clean embedded posts with images
✅ **Visual Feedback**: ✅/❌ reactions confirm success/failure
✅ **Security**: Only processes reactions from authorized source forum
✅ **Error Handling**: Comprehensive logging and graceful error recovery

## Security Notes
- **Critical**: `#raw-submissions` must remain private and secure ✅ **ENFORCED**
- Bot validates permissions before any cross-posting ✅ **WORKING**
- Consider logging all bot actions for audit trail
- Implement safeguards against accidental mass cross-posting
- Regular permission audits for the raw submissions forum
- **Replit Security**: 
  - Store Discord bot token in Replit Secrets (environment variables)
  - Never commit tokens to version control
  - Consider IP restrictions if Replit supports them

## Deployment Strategy
1. **Local Development**: Build and test all functionality locally first ✅ **COMPLETE**
2. **Replit Migration**: 
   - Create new Node.js Replit project
   - Transfer code and configure environment
   - Set up Discord bot token in Replit Secrets
   - Test basic functionality in Replit environment
3. **Production Monitoring**:
   - Monitor bot uptime and responsiveness
   - Track any Replit free tier limitations
   - Plan for potential upgrade if free tier insufficient

## Next Steps
1. **Phase 6**: Implement admin commands for changing target forum
2. **Phase 7-8**: Deploy to Replit for 24/7 operation
3. **Optional**: Add duplicate prevention tracking
4. **Optional**: Add logging and monitoring dashboard

---
*Last updated: August 13, 2025*
*Status: Core functionality COMPLETE and WORKING! 🎉*
