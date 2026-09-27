# Contest Bot - Render.com Deployment

## Why Render.com?
✅ **True 24/7 uptime** - No sleep cycles  
✅ **GitHub auto-deploy** - Push code = automatic deployment  
✅ **Zero maintenance** - Perfect "set & forget"  
✅ **Free tier** - 750 hours/month (covers 24/7)  
✅ **Instant response** - Bot responds immediately to star reactions  

## Step-by-Step Deployment

### 1. Create Render Account
1. Go to [render.com](https://render.com)
2. Click **"Get Started for Free"**
3. Sign up with GitHub (recommended for easy repo connection)

### 2. Create New Web Service (Free Tier Compatible)
1. In Render dashboard, click **"New +"**
2. Select **"Web Service"** 
3. Choose **"Build and deploy from a Git repository"**
4. Click **"Connect account"** to link your GitHub
5. Find and select your repository: **`peterselj/contestbot-discord`**
6. Click **"Connect"**

*Note: Background Workers require paid plans, so we use Web Service with health check*

### 3. Configure Web Service Settings
**Basic Settings:**
- **Name**: `contestbot-discord` (or any name you prefer)
- **Region**: Choose closest to you (US East, Europe, etc.)
- **Branch**: `main`
- **Root Directory**: Leave blank
- **Runtime**: `Node`

**Build & Deploy:**
- **Build Command**: `npm install`
- **Start Command**: `node index.js`

*The bot includes a health check server to satisfy Render's port requirements*

### 4. Set Environment Variables
In the **Environment** section, add these variables:
- **Key**: `DISCORD_TOKEN` | **Value**: `your_discord_bot_token_here`
- **Key**: `CLIENT_ID` | **Value**: `your_bot_client_id_here`
- **Key**: `UNITY_ENVIRONMENT` | **Value**: `dev` for acceptance testing, then `production` only when production rollout is approved
- **Key**: `UGS_CLI_SERVICE_KEY_ID` | **Value**: key ID for the `oculusid_lookups` Unity service account
- **Key**: `UGS_CLI_SERVICE_SECRET_KEY` | **Value**: secret for the same Unity service account
- **Key**: `DUPES_CHANNEL_ID` | **Value**: `1553881412036464801` (optional because this is also the code default)

⚠️ **Important**: Get these from your Discord Developer Portal if you don't have them saved.

The Unity credentials must stay in Render's secret environment settings and must never be pasted into Discord, logs, or committed files. The service account needs **Unity Environments Viewer** and **Cloud Save Editor**.

### Configure the moderation Analytics event

The Analytics REST endpoint accepting a request is not proof that a custom event was indexed. In Unity Event Manager, create and enable `moderationBanAdjusted` in the **dev** environment with these parameters, all typed as **String**:

- `moderationCaseId`
- `targetUnityPlayerId`
- `targetOculusId`
- `deploymentEnvironment`
- `moderationSource`
- `moderationAction`
- `previousBanValue`
- `newBanValue`
- `adjustmentReason`

Confirm Analytics is enabled for the project. Validate a dev event in Event Browser, then copy or recreate the same event definition in production before production rollout. ContestBot also writes a durable audit message to private `#banfeed`, so Cloud Save changes remain auditable even if Analytics ingestion is unavailable.

### 5. Deploy!
1. Click **"Create Web Service"**
2. Render will automatically:
   - Clone your GitHub repository
   - Install dependencies (`npm install`)
   - Start your bot (`node index.js`)
   - Bot will bind to port 3000 for health checks

### 6. Verify Deployment
**Check the Logs:**
- You should see: `Logged in as ContestBot#0216`
- And: `Bot is ready! Monitoring #raw-submissions for ⭐ reactions`
- And: `Health check server running on port 3000`
- And: `Image dedupe status` followed by green permission rows for `raw-submissions`, `raw-picasso`, `s2j`, and `dupes`
- **No more port binding errors!** ✅

**Bonus:** Visit your service URL + `/health` to see bot status!

---

## 🛠️ Troubleshooting & Maintenance

### Bot Seems Unresponsive?
**Quick Wake-Up:** Visit `https://contestbot-discord-1.onrender.com/health` in your browser
- This immediately wakes up the service if it's sleeping
- You should see JSON with bot status and uptime

### Prevent Sleep (Recommended)
**Set up UptimeRobot monitoring:**
1. Go to [uptimerobot.com](https://uptimerobot.com) (free account)
2. Add monitor: `https://contestbot-discord-1.onrender.com/health`
3. Set interval: **5 minutes**
4. This keeps your bot awake 24/7 automatically!

### Still Having Issues?
1. **Check Render dashboard** for deployment errors
2. **Visit UptimeRobot** to see monitoring status
3. **Check bot logs** in Render for error messages
4. **Test manually** by visiting `/health` endpoint

### Configuration persistence warning

Route targets changed with `/set-star-target`, `/set-thumbs-target`, or `/set-picasso-target` are
written to Render's local `config.json` and can revert to the committed defaults after a restart or
deployment. Re-check `/get-targets` after every restart until route settings use durable storage.

Unity alert rules do not have this limitation: they are stored in the private
`#contestbot-config` Discord channel and are loaded again at startup.

### Normal Operation Signs:
- `/health` returns: `{"status":"healthy","bot":"ContestBot#0216",...}`
- Render logs show: `"Bot is ready! Monitoring #raw-submissions"`
- UptimeRobot shows green status

**Test the Bot:**
- Go to your Discord server
- Add a ⭐ reaction to a post in `#raw-submissions`
- Should immediately cross-post to your target forum

**Test exact deduplication:**
- Post the same static image twice in one enabled private source feed.
- The first post should remain. The second should appear in `#dupes` and then disappear from the source.
- React ↩️ on the quarantine post. It should return to the recorded source, retain the original player's attribution, and leave an archived `restored` record in `#dupes`.
- Confirm `/status` shows no missing dedupe permissions. A failure at any copy or fingerprint step must leave the source post untouched.

### Phase 3 moderation acceptance test

Run `npm test` before deployment. For the first live integration test, keep `UNITY_ENVIRONMENT=dev` and use a dedicated dev test player's Unity Player ID.

1. Confirm the six `/ban-*` commands appear after startup command registration.
2. In a channel other than `#banfeed`, `#raw-submissions`, `#raw-picasso`, or `#s2j`, invoke `/ban-status`; it must return ❌ and perform no Unity request.
3. In one of the approved moderation channels, invoke `/ban-status` as an unauthorized account; it must return a visible ❌ and perform no Unity request.
4. Confirm the command is also rejected in `#general-chatting`, even for an otherwise authorized moderator, before any Unity request.
5. In `#banfeed`, invoke `/ban-status player-id:<dev-test-id>` using the player's **long Unity Player ID**. Compare all three returned keys with the Unity Cloud Save dashboard. The private result must replace “ContestBot is thinking” and remain visible.
6. Use a dev player with no prior report history or `oculusId`. Invoke `/ban-permanent`, confirm `permaBan=true` is created and read back, confirm the result says `Oculus ID: not indexed`, and confirm a durable audit message appears in private `#banfeed`. Then run `/ban-remove-permanent` and verify it reads back as false.
7. Invoke `/ban-until` with a near-future date and a clear test reason. Confirm the displayed UTC value represents midnight `America/New_York` and confirm the exact `tempBanUntilV2` value in Cloud Save.
8. Invoke `/ban-extend`, then verify that the stored expiry advanced by the requested number of days.
9. Test `/ban-clear-temporary`; verify it does not change `permaBan`.
10. In Unity Analytics Event Browser, confirm `moderationBanAdjusted` contains the case ID, Unity ID, optional Oculus ID, `dev`, `manual_admin`, action, previous/new values, and reason.
11. Temporarily test an Analytics failure only if it can be done without weakening Cloud Save verification. The command must show ✅ for the verified write plus an Analytics warning, and `#banfeed` must still contain the durable audit.

Do not switch Render to `UNITY_ENVIRONMENT=production`, deploy production credentials, or exercise these commands against a real player until the dev checks are accepted. After changing the environment, restart the service and confirm `/ban-status` displays the expected environment before any write.

## 🎉 You're Done!

### What Happens Now:
- ✅ **Bot runs 24/7** - Always responds to star reactions
- ✅ **Auto-updates** - Push to GitHub = automatic re-deployment
- ✅ **Zero maintenance** - True "set & forget" operation
- ✅ **Free forever** - 750 hours/month covers continuous operation

### Managing Your Bot:
- **Update code**: Push to GitHub, Render auto-deploys
- **View logs**: Check Render dashboard for any issues
- **Admin commands**: Use `/status`, `/set-target` in Discord as usual

## Troubleshooting

### Bot Not Responding:
1. Check Render logs for errors
2. Verify environment variables are set correctly
3. Ensure GitHub repository is up to date

### Deployment Failed:
1. Check that `package.json` has correct start script
2. Verify all dependencies are listed in `package.json`
3. Check logs for specific error messages

### Need to Restart:
- In Render dashboard, click **"Manual Deploy"** to restart
- Or push any small change to GitHub to trigger auto-deploy

## Commands Quick Reference:
- `/status` - Check bot configuration
- `/get-target` - See current target forum
- `/set-target <forum>` - Change monthly target (admin only)

---

**You now have a truly "set & forget" Discord bot!** 🚀  
No manual wake-ups, no maintenance, just pure automation.
