// Load environment variables (works locally with .env, and with Render Secrets)
if (require('fs').existsSync('.env')) {
    require('dotenv').config();
}

const { Client, GatewayIntentBits, Partials, SlashCommandBuilder, REST, Routes } = require('discord.js');
const fs = require('fs');
const http = require('http');

// Validate required environment variables
if (!process.env.DISCORD_TOKEN) {
    console.error('❌ DISCORD_TOKEN environment variable is required!');
    console.error('Set it in your .env file (local) or Replit Secrets (production)');
    process.exit(1);
}

if (!process.env.CLIENT_ID) {
    console.error('❌ CLIENT_ID environment variable is required!');
    console.error('Set it in your .env file (local) or Replit Secrets (production)');
    process.exit(1);
}

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMessageReactions
    ],
    partials: [Partials.Message, Partials.Channel, Partials.Reaction],
});

// Configuration management
const CONFIG_FILE = './config.json';

// Load or create config
function loadConfig() {
    try {
        if (fs.existsSync(CONFIG_FILE)) {
            return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
        }
    } catch (error) {
        console.error('Error loading config:', error);
    }
    
    // Default config
    return {
        sourceChannelName: 'raw-submissions',
        targetChannelName: 'volcano-aug25', // CHANGE target monthly!
        approvalEmoji: '⭐',
        adminUserIds: [] // Add your Discord user ID here for admin access
    };
}

function saveConfig(newConfig) {
    try {
        fs.writeFileSync(CONFIG_FILE, JSON.stringify(newConfig, null, 2));
        return true;
    } catch (error) {
        console.error('Error saving config:', error);
        return false;
    }
}

let config = loadConfig();

// Slash commands
const commands = [
    new SlashCommandBuilder()
        .setName('set-target')
        .setDescription('Set the target forum for cross-posting (Admin only)')
        .addChannelOption(option =>
            option.setName('forum')
                .setDescription('The forum channel to set as target')
                .setRequired(true)),
    
    new SlashCommandBuilder()
        .setName('get-target')
        .setDescription('Display the current target forum'),
    
    new SlashCommandBuilder()
        .setName('status')
        .setDescription('Show bot status and configuration'),
];

// Register slash commands
async function registerCommands() {
    try {
        const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
        console.log('Started refreshing application (/) commands.');

        await rest.put(
            Routes.applicationCommands(process.env.CLIENT_ID),
            { body: commands.map(command => command.toJSON()) },
        );

        console.log('Successfully reloaded application (/) commands.');
    } catch (error) {
        console.error('Error registering commands:', error);
    }
}

client.once('ready', async () => {
    console.log(`Logged in as ${client.user.tag}`);
    console.log(`Bot is ready! Monitoring #${config.sourceChannelName} for ${config.approvalEmoji} reactions`);
    console.log(`Target channel: #${config.targetChannelName}`);
    
    // Register slash commands
    await registerCommands();
});

// Health check server for Render.com web service
const server = http.createServer((req, res) => {
    if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ 
            status: 'healthy', 
            bot: client.user ? client.user.tag : 'offline',
            uptime: Math.floor(process.uptime()),
            target: config.targetChannelName
        }));
    } else {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('Contest Bot is running! 🤖\n\nVisit /health for status');
    }
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Health check server running on port ${PORT}`);
});

client.on('messageReactionAdd', async (reaction, user) => {
    // Skip if bot reacted
    if (user.bot) return;

    // Handle partial reactions
    if (reaction.partial) {
        try {
            await reaction.fetch();
        } catch (error) {
            console.error('Error fetching reaction:', error);
            return;
        }
    }

    // Only process star emoji reactions
    if (reaction.emoji.name !== config.approvalEmoji) return;

    const message = reaction.message;
    const sourceChannel = message.channel;
    
    // For forum channels, we need to check the parent channel name
    const actualChannelName = sourceChannel.parent ? sourceChannel.parent.name : sourceChannel.name;

    console.log(`Reaction detected in: "${actualChannelName}" (post: "${sourceChannel.name}")`);

    // Security check: Only process reactions from the raw-submissions forum
    if (actualChannelName !== config.sourceChannelName) {
        console.log(`Ignoring reaction from channel: "${actualChannelName}" (looking for "${config.sourceChannelName}")`);
        return;
    }

    // Find target channel in the same guild
    const targetChannel = client.channels.cache.find(
        ch => ch.name === config.targetChannelName && ch.guild.id === message.guild.id
    );

    console.log(`Looking for target channel: "${config.targetChannelName}"`);
    console.log(`Target channel found:`, targetChannel ? `Yes - ${targetChannel.name} (${targetChannel.type})` : 'No');

    if (!targetChannel) {
        console.error(`Target channel #${config.targetChannelName} not found!`);
        return;
    }

    // Only cross-post messages with attachments (images)
    if (!message.attachments.size) {
        console.log('Message has no attachments, skipping cross-post');
        return;
    }

    // Get the first attachment (should be an image)
    const attachment = message.attachments.first();
    
    // Create rich content for cross-post
    const embedContent = {
        embeds: [{
            title: message.content || 'Submission',
            description: message.content || '*No description provided*',
            image: {
                url: attachment.url
            },
            timestamp: message.createdAt
        }]
    };

    try {
        let crossPost;
        
        // Check if target is a forum channel (type 15)
        if (targetChannel.type === 15) {
            // For forum channels, create a new thread/post
            // Use the original forum post title (thread name) as the new thread title
            const threadTitle = sourceChannel.name || 'Approved Submission';
            crossPost = await targetChannel.threads.create({
                name: threadTitle.slice(0, 100), // Discord limits thread titles to 100 chars
                message: embedContent
            });
            console.log(`✅ Successfully cross-posted as new forum thread in #${config.targetChannelName}`);
        } else {
            // For regular text channels, send normally
            crossPost = await targetChannel.send(embedContent);
            console.log(`✅ Successfully cross-posted message to #${config.targetChannelName}`);
        }
        
        // React to original message to confirm cross-posting
        await message.react('✅');
        
    } catch (error) {
        console.error('❌ Failed to cross-post message:', error);
        // React with X to indicate failure
        await message.react('❌').catch(console.error);
    }
});

// Slash command handler
client.on('interactionCreate', async interaction => {
    if (!interaction.isChatInputCommand()) return;

    const { commandName, user } = interaction;

    // Admin check for admin-only commands
    const isAdmin = config.adminUserIds.includes(user.id) || 
                   interaction.member?.permissions?.has('Administrator');

    try {
        switch (commandName) {
            case 'set-target':
                if (!isAdmin) {
                    await interaction.reply({ content: '❌ This command requires administrator permissions.', ephemeral: true });
                    return;
                }

                const targetChannel = interaction.options.getChannel('forum');
                
                if (targetChannel.type !== 15) {
                    await interaction.reply({ content: '❌ Target must be a forum channel!', ephemeral: true });
                    return;
                }

                config.targetChannelName = targetChannel.name;
                if (saveConfig(config)) {
                    await interaction.reply({ 
                        content: `✅ Target forum updated to **#${targetChannel.name}**`,
                        ephemeral: true 
                    });
                    console.log(`Target forum changed to #${targetChannel.name} by ${user.tag}`);
                } else {
                    await interaction.reply({ content: '❌ Failed to save configuration.', ephemeral: true });
                }
                break;

            case 'get-target':
                await interaction.reply({ 
                    content: `📍 Current target forum: **#${config.targetChannelName}**`,
                    ephemeral: true 
                });
                break;

            case 'status':
                const uptime = Math.floor(client.uptime / 1000); // uptime in seconds
                const hours = Math.floor(uptime / 3600);
                const minutes = Math.floor((uptime % 3600) / 60);
                const seconds = uptime % 60;
                const uptimeStr = `${hours}h ${minutes}m ${seconds}s`;
                
                const statusEmbed = {
                    title: '🤖 Contest Bot Status',
                    fields: [
                        { name: '📥 Source Forum', value: `#${config.sourceChannelName}`, inline: true },
                        { name: '📤 Target Forum', value: `#${config.targetChannelName}`, inline: true },
                        { name: '⭐ Approval Emoji', value: config.approvalEmoji, inline: true },
                        { name: '🔧 Bot Status', value: '✅ Online and Monitoring', inline: true },
                        { name: '⏱️ Uptime', value: uptimeStr, inline: true },
                        { name: '📊 Ping', value: `${client.ws.ping}ms`, inline: true }
                    ],
                    color: 0x00ff00,
                    timestamp: new Date(),
                    footer: { text: 'Status checked' }
                };
                
                await interaction.reply({ embeds: [statusEmbed], ephemeral: true });
                break;

            default:
                await interaction.reply({ content: '❌ Unknown command.', ephemeral: true });
        }
    } catch (error) {
        console.error('Error handling command:', error);
        await interaction.reply({ content: '❌ An error occurred while processing the command.', ephemeral: true });
    }
});

// Error handling
client.on('error', error => {
    console.error('Discord client error:', error);
});

process.on('unhandledRejection', error => {
    console.error('Unhandled promise rejection:', error);
});

// Graceful shutdown
process.on('SIGINT', () => {
    console.log('Shutting down bot...');
    client.destroy();
    process.exit(0);
});

client.login(process.env.DISCORD_TOKEN);
