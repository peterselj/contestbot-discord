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

⚠️ **Important**: Get these from your Discord Developer Portal if you don't have them saved.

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
- **No more port binding errors!** ✅

**Bonus:** Visit your service URL + `/health` to see bot status!

---

## 🛠️ Troubleshooting & Maintenance

### Bot Seems Unresponsive?
**Quick Wake-Up:** Visit `https://contestbot-discord.onrender.com/health` in your browser
- This immediately wakes up the service if it's sleeping
- You should see JSON with bot status and uptime

### Prevent Sleep (Recommended)
**Set up UptimeRobot monitoring:**
1. Go to [uptimerobot.com](https://uptimerobot.com) (free account)
2. Add monitor: `https://contestbot-discord.onrender.com/health`
3. Set interval: **5 minutes**
4. This keeps your bot awake 24/7 automatically!

### Still Having Issues?
1. **Check Render dashboard** for deployment errors
2. **Visit UptimeRobot** to see monitoring status
3. **Check bot logs** in Render for error messages
4. **Test manually** by visiting `/health` endpoint

### Normal Operation Signs:
- `/health` returns: `{"status":"healthy","bot":"ContestBot#0216",...}`
- Render logs show: `"Bot is ready! Monitoring #raw-submissions"`
- UptimeRobot shows green status

**Test the Bot:**
- Go to your Discord server
- Add a ⭐ reaction to a post in `#raw-submissions`
- Should immediately cross-post to your target forum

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
