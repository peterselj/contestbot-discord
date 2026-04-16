// Load environment variables (works locally with .env, and with Render Secrets)
if (require('fs').existsSync('.env')) {
    require('dotenv').config();
}

const {
    Client,
    GatewayIntentBits,
    Partials,
    SlashCommandBuilder,
    REST,
    Routes,
    AttachmentBuilder,
    PermissionFlagsBits
} = require('discord.js');
const fs = require('fs');
const http = require('http');
const dns = require('dns').promises;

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

if (!process.env.RAW_SUBMISSIONS_CHANNEL_ID) {
    console.warn('⚠️  RAW_SUBMISSIONS_CHANNEL_ID not set — /cleanup-old-threads will not work');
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
const diagnostics = {
    readyAt: null,
    lastDisconnectAt: null,
    lastDisconnectCode: null,
    lastResumeAt: null,
    lastInteractionAt: null
};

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

    new SlashCommandBuilder()
        .setName('cleanup-old-threads')
        .setDescription('Delete threads in #raw-submissions older than N days (Admin only)')
        .addBooleanOption(option =>
            option.setName('dry_run')
                .setDescription('Preview only, no deletions. Default: true')
                .setRequired(false))
        .addIntegerOption(option =>
            option.setName('days_old')
                .setDescription('Delete threads older than this many days. Default: 45')
                .setRequired(false)),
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

// Automatically enforce an active thread limit for a channel.
// If active thread count >= triggerAt, deletes the oldest threads until count reaches targetCount.
// Only acts on active threads — archived threads don't count toward Discord's 1000-thread limit.
async function enforceThreadLimit(channelId, triggerAt, targetCount) {
    const channel = await client.channels.fetch(channelId);
    const activeResult = await channel.guild.channels.fetchActiveThreads();
    const activeThreads = [...activeResult.threads.values()]
        .filter(t => t.parentId === channelId);

    if (activeThreads.length < triggerAt) return; // under threshold, nothing to do

    const toDelete = activeThreads
        .sort((a, b) => a.createdAt - b.createdAt) // oldest first
        .slice(0, activeThreads.length - targetCount);

    console.log(`Thread enforcer: ${activeThreads.length} active >= ${triggerAt}, deleting ${toDelete.length} oldest to reach ${targetCount}`);

    let deleted = 0;
    let errors = 0;
    for (const thread of toDelete) {
        try {
            await thread.delete('Automated cleanup: active thread limit enforcer');
            deleted++;
        } catch (err) {
            console.error(`Failed to delete thread ${thread.id} ("${thread.name}"): ${err.message}`);
            errors++;
        }
        await new Promise(resolve => setTimeout(resolve, 300));
    }

    console.log(`Thread enforcer done: ${deleted} deleted, ${errors} errors. Active now: ~${activeThreads.length - deleted}`);
}

// Delete threads in #raw-submissions older than daysOld days.
// Returns a summary object. If dryRun is true, no deletions are performed.
async function deleteOldThreads(channelId, daysOld, dryRun) {
    const cutoff = new Date(Date.now() - daysOld * 24 * 60 * 60 * 1000);
    const channel = await client.channels.fetch(channelId);
    const allThreads = [];

    // Fetch active threads (guild-wide, then filter to this channel)
    const activeResult = await channel.guild.channels.fetchActiveThreads();
    for (const thread of activeResult.threads.values()) {
        if (thread.parentId === channelId) allThreads.push(thread);
    }

    // Fetch archived threads (paginated — may be many pages)
    let before = undefined;
    let hasMore = true;
    while (hasMore) {
        const result = await channel.threads.fetchArchived({
            type: 'public',
            limit: 100,
            ...(before && { before }),
        });
        for (const thread of result.threads.values()) {
            allThreads.push(thread);
        }
        hasMore = result.hasMore;
        if (result.threads.size > 0) {
            before = result.threads.last().id;
        } else {
            break;
        }
    }

    const toDelete = allThreads.filter(t => t.createdAt < cutoff);
    console.log(`Cleanup: found ${allThreads.length} total threads, ${toDelete.length} older than ${daysOld} days (cutoff: ${cutoff.toISOString()})`);

    if (dryRun) {
        return { total: allThreads.length, toDelete: toDelete.length, deleted: 0, errors: 0, dryRun: true };
    }

    let deleted = 0;
    let errors = 0;
    for (const thread of toDelete) {
        try {
            await thread.delete('Automated cleanup: older than 45 days');
            deleted++;
        } catch (err) {
            console.error(`Failed to delete thread ${thread.id} ("${thread.name}"): ${err.message}`);
            errors++;
        }
        if (deleted % 50 === 0 && deleted > 0) {
            console.log(`Cleanup progress: ${deleted}/${toDelete.length} deleted...`);
        }
        await new Promise(resolve => setTimeout(resolve, 300)); // ~3/sec, well under rate limit
    }

    console.log(`Cleanup complete: ${deleted} deleted, ${errors} errors`);
    return { total: allThreads.length, toDelete: toDelete.length, deleted, errors, dryRun: false };
}

client.once('ready', async () => {
    diagnostics.readyAt = new Date().toISOString();
    console.log(`Logged in as ${client.user.tag}`);
    console.log(`Bot is ready! Monitoring #${config.sourceChannelName} for ${config.approvalEmoji} reactions`);
    console.log(`Target channel: #${config.targetChannelName}`);
    
    // Register slash commands
    await registerCommands();

    // Automatic thread limit enforcement: check weekly.
    // If active threads in #raw-submissions hit 750, delete oldest until count reaches 500.
    if (process.env.RAW_SUBMISSIONS_CHANNEL_ID) {
        setInterval(async () => {
            try {
                await enforceThreadLimit(process.env.RAW_SUBMISSIONS_CHANNEL_ID, 750, 500);
            } catch (err) {
                console.error('Thread limit enforcer error:', err);
            }
        }, 7 * 24 * 60 * 60 * 1000);
        console.log('Thread limit enforcer active (checks weekly, triggers at 750, targets 500)');
    }
});

// Health check server for Render.com web service
const server = http.createServer((req, res) => {
    const looksLikeDiscordInteractionRequest = Boolean(
        req.headers['x-signature-ed25519'] && req.headers['x-signature-timestamp']
    );

    if (looksLikeDiscordInteractionRequest) {
        console.error('Received an HTTP interaction request from Discord. This bot expects interactions over the gateway, so an Interactions Endpoint URL may be configured in the Discord Developer Portal.');
        res.writeHead(501, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
            error: 'HTTP interactions are not enabled in this app. Clear the Interactions Endpoint URL or add webhook handling.'
        }));
        return;
    }

    if (req.url === '/health') {
        const discordReady = client.isReady();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
            status: discordReady ? 'healthy' : 'degraded',
            bot: discordReady && client.user ? client.user.tag : 'offline',
            discordReady,
            uptime: Math.floor(process.uptime()),
            target: config.targetChannelName,
            diagnostics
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

    // Handle partial messages (needed to access author, attachments, and content)
    if (message.partial) {
        try {
            await message.fetch();
        } catch (error) {
            console.error('Error fetching message:', error);
            return;
        }
    }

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

    // Get the attachment (one image per post)
    const attachment = message.attachments.first();

    // Download the image into memory for re-upload so it persists after the original post is deleted
    let imageFile;
    try {
        const response = await fetch(attachment.url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const buffer = Buffer.from(await response.arrayBuffer());
        imageFile = new AttachmentBuilder(buffer, { name: attachment.name || 'image.png' });
    } catch (error) {
        console.error('❌ Failed to download attachment:', error);
        await message.react('❌').catch(console.error);
        return;
    }

    // Cross-post content: re-uploaded image + original submitter attribution
    const crossPostContent = `Submitted by ${message.author}`;

    try {
        let crossPost;

        // Check if target is a forum channel (type 15)
        if (targetChannel.type === 15) {
            // For forum channels, create a new thread/post
            // Use the original forum post title (thread name) as the new thread title
            const threadTitle = sourceChannel.name || 'Approved Submission';
            crossPost = await targetChannel.threads.create({
                name: threadTitle.slice(0, 100), // Discord limits thread titles to 100 chars
                message: {
                    content: crossPostContent,
                    files: [imageFile]
                }
            });
            console.log(`✅ Successfully cross-posted as new forum thread in #${config.targetChannelName}`);
        } else {
            // For regular text channels, send normally
            crossPost = await targetChannel.send({
                content: crossPostContent,
                files: [imageFile]
            });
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

    try {
        diagnostics.lastInteractionAt = new Date().toISOString();
        console.log(`Received /${commandName} from ${user.tag} in guild ${interaction.guildId ?? 'DM'}`);

        // Use memberPermissions rather than interaction.member.permissions:
        // in uncached guild interactions, interaction.member can be a raw API object.
        const isAdmin = config.adminUserIds.includes(user.id) ||
            interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);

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

            case 'cleanup-old-threads':
                if (!isAdmin) {
                    await interaction.reply({ content: '❌ This command requires administrator permissions.', ephemeral: true });
                    return;
                }

                if (!process.env.RAW_SUBMISSIONS_CHANNEL_ID) {
                    await interaction.reply({ content: '❌ RAW_SUBMISSIONS_CHANNEL_ID is not set in environment variables.', ephemeral: true });
                    return;
                }

                const dryRun = interaction.options.getBoolean('dry_run') ?? true;
                const daysOld = interaction.options.getInteger('days_old') ?? 45;

                // Defer reply — this operation can take many minutes
                await interaction.deferReply({ ephemeral: true });

                try {
                    const result = await deleteOldThreads(process.env.RAW_SUBMISSIONS_CHANNEL_ID, daysOld, dryRun);
                    const summary = dryRun
                        ? `🔍 **Dry run** — no deletions performed.\n\n` +
                          `Total threads found: **${result.total}**\n` +
                          `Threads older than ${daysOld} days: **${result.toDelete}**\n\n` +
                          `Run with \`dry_run: False\` to delete them.`
                        : `✅ **Cleanup complete.**\n\n` +
                          `Total threads found: **${result.total}**\n` +
                          `Targeted (older than ${daysOld} days): **${result.toDelete}**\n` +
                          `Deleted: **${result.deleted}**\n` +
                          `Errors: **${result.errors}**`;
                    await interaction.editReply({ content: summary });
                } catch (err) {
                    console.error('Cleanup command error:', err);
                    await interaction.editReply({ content: `❌ Cleanup failed: ${err.message}` });
                }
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
        console.error(`Error handling /${commandName}:`, error);

        if (interaction.deferred) {
            await interaction.editReply({ content: '❌ An error occurred while processing the command.' }).catch(console.error);
        } else if (interaction.replied) {
            await interaction.followUp({ content: '❌ An error occurred while processing the command.', ephemeral: true }).catch(console.error);
        } else {
            await interaction.reply({ content: '❌ An error occurred while processing the command.', ephemeral: true }).catch(console.error);
        }
    }
});

// Error handling
client.on('error', error => {
    console.error('Discord client error:', error);
});

client.on('warn', warning => {
    console.warn('Discord client warning:', warning);
});

client.on('shardDisconnect', (event, shardId) => {
    diagnostics.lastDisconnectAt = new Date().toISOString();
    diagnostics.lastDisconnectCode = event.code ?? null;
    console.error(`Discord shard ${shardId} disconnected (code: ${event.code ?? 'unknown'})`);
});

client.on('shardError', (error, shardId) => {
    console.error(`Discord shard ${shardId} error:`, error);
});

client.on('shardReconnecting', shardId => {
    console.warn(`Discord shard ${shardId} reconnecting...`);
});

client.on('shardResume', (shardId, replayedEvents) => {
    diagnostics.lastResumeAt = new Date().toISOString();
    console.log(`Discord shard ${shardId} resumed, replayed ${replayedEvents} events`);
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

async function runDiscordPreflight(token) {
    const trimmedToken = token.trim();

    try {
        const [discordHosts, gatewayHosts] = await Promise.all([
            dns.lookup('discord.com', { all: true }),
            dns.lookup('gateway.discord.gg', { all: true })
        ]);

        console.log('Discord DNS lookup ok:', {
            discord: discordHosts.map(host => `${host.address}/${host.family}`),
            gateway: gatewayHosts.map(host => `${host.address}/${host.family}`)
        });
    } catch (error) {
        console.error('Discord DNS lookup failed:', error);
    }

    try {
        const gatewayResponse = await fetch('https://discord.com/api/v10/gateway', {
            headers: {
                'User-Agent': 'ContestBot/1.0'
            },
            signal: AbortSignal.timeout(15000)
        });

        console.log('Discord unauthenticated gateway preflight:', {
            status: gatewayResponse.status,
            contentType: gatewayResponse.headers.get('content-type'),
            server: gatewayResponse.headers.get('server'),
            retryAfter: gatewayResponse.headers.get('retry-after'),
            rateLimitScope: gatewayResponse.headers.get('x-ratelimit-scope'),
            cfRay: gatewayResponse.headers.get('cf-ray')
        });

        if (gatewayResponse.ok) {
            const gatewayInfo = await gatewayResponse.json();
            console.log('Discord gateway URL preflight ok:', gatewayInfo);
        } else {
            const body = await gatewayResponse.text();
            console.error(`Discord unauthenticated gateway preflight failed with HTTP ${gatewayResponse.status}: ${body.slice(0, 300)}`);
        }
    } catch (error) {
        console.error('Discord unauthenticated gateway preflight request failed:', error);
    }

    try {
        const response = await fetch('https://discord.com/api/v10/gateway/bot', {
            headers: {
                Authorization: `Bot ${trimmedToken}`,
                'User-Agent': 'ContestBot/1.0'
            },
            signal: AbortSignal.timeout(15000)
        });

        if (!response.ok) {
            const body = await response.text();
            console.error('Discord REST preflight headers:', {
                contentType: response.headers.get('content-type'),
                server: response.headers.get('server'),
                retryAfter: response.headers.get('retry-after'),
                rateLimitScope: response.headers.get('x-ratelimit-scope'),
                rateLimitGlobal: response.headers.get('x-ratelimit-global'),
                cfRay: response.headers.get('cf-ray')
            });
            console.error(`Discord REST preflight failed with HTTP ${response.status}: ${body.slice(0, 300)}`);
            return false;
        }

        const gateway = await response.json();
        console.log('Discord REST preflight ok:', {
            url: gateway.url,
            shards: gateway.shards,
            sessionsRemaining: gateway.session_start_limit?.remaining,
            sessionResetAfterMs: gateway.session_start_limit?.reset_after
        });
        return true;
    } catch (error) {
        console.error('Discord REST preflight request failed:', error);
        return false;
    }
}

// Log a token fingerprint so we can confirm the right value is loaded
const token = process.env.DISCORD_TOKEN;
console.log(`🔑 Attempting login with token: ${token.slice(0, 10)}...${token.slice(-5)} (length: ${token.trim().length})`);

// Log if gateway login is still pending after 30s, but don't crash the process.
// Render was restart-looping on transient or slow gateway handshakes.
const loginTimeout = setTimeout(() => {
    console.error('⚠️ Discord login is still pending after 30 seconds. The token may be invalid, a required intent may be disabled, or Render may be having trouble reaching the Discord gateway.');
}, 30000);

(async () => {
    const preflightOk = await runDiscordPreflight(token);
    if (!preflightOk) {
        console.error('Proceeding to gateway login after failed REST preflight so we can capture additional diagnostics.');
    }

    client.login(token.trim())
        .then(() => clearTimeout(loginTimeout))
        .catch(error => {
            clearTimeout(loginTimeout);
            console.error('❌ FATAL: Discord login failed:', error);
            process.exit(1);
        });
})();
