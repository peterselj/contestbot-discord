# Contest Bot - Replit Deployment

## Replit Setup Instructions

### 1. Create New Replit Project
1. Go to [replit.com](https://replit.com) and sign in
2. Click the **"+ Create App"** button in the left sidebar
3. Choose **"Node.js"** or **"JavaScript"** as your template
4. Name your project "contestbot-discord" (or any name you prefer)
5. Click **"Create"** to set up your project

**Alternative method:**
- In the main text box, type: "Discord bot for cross-posting content between forums"
- Click **"Start building"**
- Select Node.js when prompted for the technology

### 2. Upload Files
Upload these files to your Replit project:
- `index.js` (main bot code)
- `package.json` (dependencies)
- `config.json` (bot configuration)
- `.gitignore` (security)

### 3. Set Environment Variables
In Replit, go to "Secrets" tab and add:
- `DISCORD_TOKEN` = your_bot_token
- `CLIENT_ID` = your_bot_client_id

### 4. Install Dependencies
Run in Replit console:
```bash
npm install
```

### 5. Start the Bot
```bash
node index.js
```

### 6. Keep-Alive (Optional)
For 24/7 uptime on free tier, you may need:
- UptimeRobot monitoring
- Simple web server for pinging

## Important Notes
- Never commit your `.env` file to version control
- Use Replit Secrets for sensitive data
- Monitor for any free tier limitations
- Test all functionality before going live

## Differences from Local
- No `.env` file needed (use Replit Secrets)
- May need keep-alive mechanism for 24/7 operation
- File persistence guaranteed in Replit
