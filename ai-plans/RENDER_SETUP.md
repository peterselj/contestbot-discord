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

### 2. Create New Web Service
1. In Render dashboard, click **"New +"**
2. Select **"Web Service"**
3. Choose **"Build and deploy from a Git repository"**
4. Click **"Connect account"** to link your GitHub
5. Find and select your repository: **`peterselj/contestbot-discord`**
6. Click **"Connect"**

### 3. Configure Service Settings
**Basic Settings:**
- **Name**: `contestbot-discord` (or any name you prefer)
- **Region**: Choose closest to you (US East, Europe, etc.)
- **Branch**: `main`
- **Root Directory**: Leave blank
- **Runtime**: `Node`

**Build & Deploy:**
- **Build Command**: `npm install`
- **Start Command**: `node index.js`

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
   - Provide a live URL (you won't need this for Discord bots)

### 6. Verify Deployment
**Check the Logs:**
- You should see: `Logged in as ContestBot#0216`
- And: `Bot is ready! Monitoring #raw-submissions for ⭐ reactions`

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
