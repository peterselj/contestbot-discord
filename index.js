// Load environment variables (works locally with .env, and with Render Secrets)
if (require('fs').existsSync('.env')) {
    require('dotenv').config();
}

const {
    Client,
    GatewayIntentBits,
    Partials,
    SlashCommandBuilder,
    ContextMenuCommandBuilder,
    ApplicationCommandType,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    WebhookClient,
    escapeMarkdown,
    REST,
    Routes,
    AttachmentBuilder,
    PermissionFlagsBits,
    ChannelType,
    MessageFlags
} = require('discord.js');
const fs = require('fs');
const http = require('http');
const { DEFAULT_ROUTES, addMissingRoutes } = require('./routes');
const {
    MODERATION_CHANNEL_ID,
    MODERATION_COMMAND_NAMES,
    UnityModerationClient,
    authorizeModerationCommand,
    formatModerationAudit,
    formatModerationState,
    isModerationChannel
} = require('./moderation');
const { KNOWN_BAD_INBOX_CHANNEL_ID } = require('./gallery-safety-channels');
const {
    GALLERY_SAFETY_COMMAND_NAMES,
    MAX_PNG_BYTES,
    UnityGallerySafetyRegistryClient,
    authorizeGallerySafetyCommand,
    buildManifest,
    decodeCanonicalPng
} = require('./gallery-upload-safety');
const {
    editOriginalInteractionResponse,
    withHardTimeout
} = require('./interaction-response');
const { gatewayRetryDelayMs, healthHttpStatus, probeDiscordGateway } = require('./discord-startup');
const {
    formatMessageInspection,
    parseDiscordMessageLink,
    summarizeMessageVisibility
} = require('./message-inspection');
const {
    ALERT_CONFIG_MARKER,
    deserializeAlertRules,
    findMatchingAlertRules,
    removeAlertRule,
    ruleKey,
    serializeAlertRules,
    upsertAlertRule
} = require('./alert-rules');
const {
    commandAllowedInGuild,
    DOODLE_BOARDERS_GUILD_ID,
    DOODLE_BOARD_DEVS_GUILD_ID
} = require('./guilds');
const { DedupeController } = require('./dedupe-controller');
const { crossPostContent: formatCrossPostContent } = require('./crosspost-content');
const { REVIEW_BAN, discordExpiry, formatBanfeedMessage, resolveBanfeedCase } = require('./banfeed');
const {
    REVIEW_SUBMISSION, submissionForum, readSubmission, formatSubmission, markSubmissionForwarded,
    formatSubmissionIdentity
} = require('./submission-review');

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

if (!process.env.UNITY_ENVIRONMENT) {
    console.warn('Unity moderation is not configured — set UNITY_ENVIRONMENT to dev or production');
}

if (!process.env.UGS_CLI_SERVICE_KEY_ID || !process.env.UGS_CLI_SERVICE_SECRET_KEY) {
    console.warn('Unity moderation is not configured — service-account credentials are missing');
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

let banfeedWebhook;
if (process.env.DISCORD_BANFEED_WEBHOOK_URL) {
    try {
        banfeedWebhook = new WebhookClient({ url: process.env.DISCORD_BANFEED_WEBHOOK_URL.trim() });
    } catch {
        console.error('DISCORD_BANFEED_WEBHOOK_URL is invalid. Banfeed layout edits are disabled.');
    }
}
const banfeedWebhookId = banfeedWebhook?.id ?? process.env.DISCORD_BANFEED_WEBHOOK_ID?.trim();
const submissionWebhooks = new Map();
for (const [forum, variable] of [
    ['raw-submissions', 'DISCORD_RAW_SUBMISSIONS_WEBHOOK_URL'],
    ['raw-picasso', 'DISCORD_RAW_PICASSO_WEBHOOK_URL'],
    ['s2j', 'DISCORD_S2J_WEBHOOK_URL']
]) {
    const url = process.env[variable]?.trim();
    if (!url) continue;
    try {
        submissionWebhooks.set(forum, new WebhookClient({ url }));
    } catch {
        console.error(`${variable} is invalid. Submission layout edits are disabled for #${forum}.`);
    }
}
const verifiedSubmissionWebhookIds = new Set(
    (process.env.DISCORD_VERIFIED_SUBMISSION_WEBHOOK_IDS || '').split(',').map(id => id.trim()).filter(Boolean)
);
const activeBanWrites = new Set();

// Configuration management
const CONFIG_FILE = './config.json';

// Load or create config
function loadConfig() {
    let raw = null;
    try {
        if (fs.existsSync(CONFIG_FILE)) {
            raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
        }
    } catch (error) {
        console.error('Error loading config:', error);
    }

    if (raw?.routes) {
        // Add routes introduced by newer bot versions without overwriting live
        // targets that an admin already selected with a slash command.
        const normalized = addMissingRoutes(raw);
        if (normalized.changed) {
            saveConfig(normalized.config);
            console.log('Added newly available routes to config.json');
        }
        return normalized.config;
    }

    // Migrate pre-routes flat config (sourceChannelName/targetChannelName/approvalEmoji)
    const migrated = {
        routes: structuredClone(DEFAULT_ROUTES),
        adminUserIds: raw?.adminUserIds ?? [] // Add your Discord user ID here for admin access
    };
    if (raw) {
        if (raw.approvalEmoji) migrated.routes.star.emoji = raw.approvalEmoji;
        if (raw.sourceChannelName) migrated.routes.star.sourceChannelNames = [raw.sourceChannelName];
        if (raw.targetChannelName) migrated.routes.star.targetChannelName = raw.targetChannelName;
        if (raw.targetChannelId) migrated.routes.star.targetChannelId = raw.targetChannelId;
        saveConfig(migrated);
        console.log('Migrated config.json to routes format');
    }
    return migrated;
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
    loginStartedAt: null,
    gatewayProbeAt: null,
    gatewayProbeStatus: null,
    gatewayRetryAt: null,
    gatewayRateLimitScope: null,
    gatewayRateLimitGlobal: null,
    gatewayServerRetryAfterSeconds: null,
    gatewayRateLimitCfRay: null,
    loginTimedOutAt: null,
    lastDisconnectAt: null,
    lastDisconnectCode: null,
    lastResumeAt: null,
    lastInteractionAt: null,
    disconnectCount: 0,
    reconnectCount: 0,
    resumeCount: 0,
    replayedEventCount: 0
};

const processingMessageIds = new Set();
const successfulCrossPosts = new Set();
const gatewayLogState = new Map();
const alertRulesByGuild = new Map();
const alertConfigMessagesByGuild = new Map();
const alertLastTriggeredAt = new Map();

const ALERT_CONFIG_CHANNEL_NAME = 'contestbot-config';
const UNITY_ALERT_AUTHOR_ID = '1537094952620785827';

const RETRYABLE_DISCORD_ERROR_CODES = new Set([
    0,
    500,
    502,
    503,
    504,
    10008,
    50013,
    20028,
    20029,
]);

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return 'unknown size';
    if (bytes < 1024) return `${bytes} B`;
    const kb = bytes / 1024;
    if (kb < 1024) return `${kb.toFixed(1)} KB`;
    const mb = kb / 1024;
    return `${mb.toFixed(2)} MB`;
}

function describeSources(route) {
    return route.sourceChannelNames.map(name => `#${name}`).join(', ');
}

function describeTarget(route) {
    if (route.targetChannelId) return `<#${route.targetChannelId}>`;
    return route.targetChannelName ? `#${route.targetChannelName}` : '*not set*';
}

async function sendModerationResult(interaction, content, logStage = () => {}) {
    logStage('result-delivery-start');
    const response = await editOriginalInteractionResponse({
        applicationId: interaction.applicationId,
        interactionToken: interaction.token,
        content
    });
    logStage('result-delivery-complete');
    return response;
}

async function sendDurableModerationAudit(content, logStage = () => {}) {
    logStage('durable-audit-start');
    const auditChannel = await client.channels.fetch(MODERATION_CHANNEL_ID);
    if (!auditChannel?.isTextBased?.() || !auditChannel.send) {
        throw new Error('The configured #banfeed channel is not writable.');
    }
    const auditMessage = await withHardTimeout(
        () => auditChannel.send({
            content,
            allowedMentions: { parse: [] }
        }),
        15000,
        'Discord durable moderation audit'
    );
    logStage('durable-audit-complete');
    return auditMessage;
}

async function applyModerationWrite(moderationClient, options) {
    if (activeBanWrites.has(options.playerId)) {
        throw new Error('A moderation write is already in progress for this player. Check /ban-status before trying again.');
    }
    activeBanWrites.add(options.playerId);
    try {
        return await moderationClient.applyCommand(options);
    } finally {
        activeBanWrites.delete(options.playerId);
    }
}

async function handleModerationReview(interaction) {
    const options = { allowedMentions: { parse: [] } };
    const reviewingSubmission = interaction.commandName === REVIEW_SUBMISSION;
    const isAuthorized = action => {
        const forum = reviewingSubmission ? submissionForum(action.channel) : null;
        if (reviewingSubmission ? !forum : action.channelId !== MODERATION_CHANNEL_ID) return false;
        return authorizeModerationCommand({
            userId: action.user.id,
            roleIds: action.member?.roles,
            guildId: action.guildId,
            channelId: forum?.id ?? action.channelId,
            channelName: forum?.name
        }).allowed;
    };
    if (!isAuthorized(interaction)) {
        await interaction.reply({ ...options, flags: MessageFlags.Ephemeral,
            content: reviewingSubmission
                ? 'Review submission requires owner authorization in #raw-submissions, #raw-picasso, or #s2j.'
                : 'Review ban requires owner authorization in #banfeed.' });
        return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
        const forum = submissionForum(interaction.channel);
        const target = reviewingSubmission
            ? readSubmission(interaction.targetMessage, {
                webhookId: submissionWebhooks.get(forum?.name)?.id,
                verifiedWebhookIds: verifiedSubmissionWebhookIds
            })
            : await resolveBanfeedCase(interaction.targetMessage, banfeedWebhookId, client.user.id);
        if (!target) throw new Error(reviewingSubmission
            ? 'Select the original image message from a configured submission webhook.'
            : 'Select a timeout post from the configured banfeed webhook.');
        const { playerId, caseId, name } = target;
        const environment = reviewingSubmission ? process.env.UNITY_ENVIRONMENT : target.environment;
        if (environment !== process.env.UNITY_ENVIRONMENT) {
            throw new Error('This case is from a different Unity environment.');
        }
        const identity = reviewingSubmission ? formatSubmissionIdentity(target) : `**${escapeMarkdown(name || 'Player')}**`;
        const playerSummary = `${identity}\nUnity ID\n\`\`\`\n${playerId}\n\`\`\``;
        if (reviewingSubmission && !target.verified) {
            await interaction.editReply({ ...options, content: `${playerSummary}\n` +
                'The game client supplied this identity. Verify the player independently before using /ban-permanent.' });
            return;
        }
        const moderationClient = new UnityModerationClient({
            environment,
            keyId: process.env.UGS_CLI_SERVICE_KEY_ID,
            secret: process.env.UGS_CLI_SERVICE_SECRET_KEY
        });
        const state = await moderationClient.readState(playerId);
        const summary = `${playerSummary}\n` +
            `Current temporary expiry: ${discordExpiry(state.tempBanUntilV2)}\n` +
            `Permanent ban: ${state.permaBan === true ? 'Yes' : 'No'}`;
        const actions = {
            ...(!reviewingSubmission && {
                extend: { commandName: 'ban-extend', label: 'Extend by 30 days', emoji: '🚫', style: ButtonStyle.Secondary }
            }),
            permanent: { commandName: 'ban-permanent', label: 'Permanently ban', emoji: '💣', style: ButtonStyle.Danger }
        };
        if (state.permaBan === true) {
            await interaction.editReply({ ...options, content: summary });
            return;
        }

        const row = new ActionRowBuilder().addComponents(Object.entries(actions).map(([id, action]) =>
            new ButtonBuilder().setCustomId(id).setLabel(action.label).setEmoji(action.emoji).setStyle(action.style)
                .setDisabled(id === 'extend' && !Number.isFinite(Date.parse(state.tempBanUntilV2)))
        ));
        async function prompt(content, buttons) {
            const message = await interaction.editReply({ ...options, content, components: [buttons] });
            const choice = await message.awaitMessageComponent({
                filter: click => click.user.id === interaction.user.id && click.isButton(),
                time: 60000
            }).catch(error => {
                if (error.code !== 'InteractionCollectorError') throw error;
                return null;
            });
            if (choice) await choice.deferUpdate();
            return choice;
        }

        const selection = await prompt(summary, row);
        const action = selection && Object.hasOwn(actions, selection.customId) && actions[selection.customId];
        if (!action) {
            await interaction.editReply({ ...options, content: summary, components: [] });
            return;
        }
        const confirmRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('confirm').setLabel('Confirm').setStyle(action.style),
            new ButtonBuilder().setCustomId('cancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary)
        );
        const confirmation = await prompt(`${summary}\n\n**${action.label}?**`, confirmRow);
        if (confirmation?.customId !== 'confirm' || !isAuthorized(confirmation)) {
            await interaction.editReply({ ...options, content: summary, components: [] });
            return;
        }

        await interaction.editReply({ ...options, content: 'Applying ban adjustment…', components: [] });
        const { commandName } = action;
        const reason = reviewingSubmission
            ? `Submission moderation in #${forum.name}, message ${interaction.targetMessage.id}`
            : `Banfeed ${action.label.toLowerCase()} from case ${caseId}`;
        const result = await applyModerationWrite(moderationClient, {
            commandName, playerId, days: 30, reason, expectedState: state
        });
        const change = commandName === 'ban-extend'
            ? `${discordExpiry(result.previousValue)} → ${discordExpiry(result.value)}`
            : 'Permanent ban applied.';
        const audit = formatModerationAudit({
            interactionId: confirmation.id, actorId: interaction.user.id,
            commandName, playerId, result, reason, environment
        });
        let warning = result.analyticsWarning ? '\n⚠️ Analytics audit failed.' : '';
        try {
            await sendDurableModerationAudit(`${audit}\n${interaction.targetMessage.url}`);
        } catch {
            warning += '\n⚠️ The Discord audit could not be posted.';
        }
        await interaction.editReply({ ...options, content: `✅ Verified. ${change}${warning}`, components: [] });
    } catch (error) {
        await interaction.editReply({ ...options, content: `❌ ${error.message}`, components: [] });
    }
}

async function findAlertConfigChannel(guild) {
    let channel = guild.channels.cache.find(candidate =>
        candidate.name === ALERT_CONFIG_CHANNEL_NAME && candidate.isTextBased?.() && !candidate.isThread?.()
    );
    if (channel) return channel;

    const channels = await guild.channels.fetch();
    channel = channels.find(candidate =>
        candidate?.name === ALERT_CONFIG_CHANNEL_NAME && candidate.isTextBased?.() && !candidate.isThread?.()
    );
    return channel ?? null;
}

async function loadGuildAlertRules(guild) {
    const channel = await findAlertConfigChannel(guild);
    if (!channel) {
        alertRulesByGuild.set(guild.id, []);
        alertConfigMessagesByGuild.delete(guild.id);
        return [];
    }

    const messages = await channel.messages.fetch({ limit: 100 });
    const configMessage = messages.find(message =>
        message.author.id === client.user.id && message.content.startsWith(ALERT_CONFIG_MARKER)
    );
    const rules = configMessage
        ? deserializeAlertRules(configMessage.content.slice(ALERT_CONFIG_MARKER.length).trim())
        : [];

    alertRulesByGuild.set(guild.id, rules);
    if (configMessage) alertConfigMessagesByGuild.set(guild.id, configMessage);
    return rules;
}

async function ensureGuildAlertRules(guild) {
    return alertRulesByGuild.has(guild.id)
        ? alertRulesByGuild.get(guild.id)
        : loadGuildAlertRules(guild);
}

async function saveGuildAlertRules(guild, rules) {
    const channel = await findAlertConfigChannel(guild);
    if (!channel) {
        throw new Error(`Create a private #${ALERT_CONFIG_CHANNEL_NAME} channel that ContestBot can read and write.`);
    }

    const payload = {
        content: `${ALERT_CONFIG_MARKER}\n${serializeAlertRules(rules)}`,
        allowedMentions: { parse: [] }
    };
    let configMessage = alertConfigMessagesByGuild.get(guild.id);
    if (configMessage) {
        configMessage = await configMessage.edit(payload);
    } else {
        configMessage = await channel.send(payload);
    }

    alertRulesByGuild.set(guild.id, rules);
    alertConfigMessagesByGuild.set(guild.id, configMessage);
}

function logGatewayEvent(key, logFn, message, details = {}) {
    const now = Date.now();
    const state = gatewayLogState.get(key) ?? { lastLoggedAt: 0, suppressed: 0 };
    const shouldLog = now - state.lastLoggedAt > 5 * 60 * 1000;

    if (shouldLog) {
        const suppressedText = state.suppressed ? ` (${state.suppressed} similar events suppressed)` : '';
        logFn(`${message}${suppressedText}`, details);
        gatewayLogState.set(key, { lastLoggedAt: now, suppressed: 0 });
    } else {
        state.suppressed += 1;
        gatewayLogState.set(key, state);
    }
}

function isRetryableError(error) {
    const status = error?.status ?? error?.rawError?.status;
    const code = error?.code ?? error?.rawError?.code;
    if (error?.retryable === true) return true;
    if (status === 429 || status >= 500) return true;
    if (RETRYABLE_DISCORD_ERROR_CODES.has(code)) return true;

    const message = String(error?.message || '').toLowerCase();
    return (
        message.includes('rate limited') ||
        message.includes('timed out') ||
        message.includes('timeout') ||
        message.includes('econnreset') ||
        message.includes('network')
    );
}

async function withRetries(fn, label, attempts = 3) {
    let lastError;
    for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
            return await fn();
        } catch (error) {
            lastError = error;
            const retryable = isRetryableError(error);
            console.error(`❌ ${label} failed (attempt ${attempt}/${attempts})`, {
                message: error?.message,
                code: error?.code,
                status: error?.status,
                retryable,
            });

            if (!retryable || attempt === attempts) break;

            const backoffMs = 800 * attempt;
            console.warn(`⏳ Retrying ${label} in ${backoffMs}ms...`);
            await sleep(backoffMs);
        }
    }

    throw lastError;
}

async function fetchFreshAttachment(message) {
    // Force a REST fetch instead of trusting the gateway/cached attachment object.
    const freshMessage = await message.channel.messages.fetch({ message: message.id, cache: false, force: true });
    return freshMessage.attachments.first() ?? null;
}

async function fetchAttachmentUrl(url) {
    const response = await fetch(url);
    if (!response.ok) {
        const error = new Error(`HTTP ${response.status}`);
        error.status = response.status;
        error.retryable = response.status === 404 || response.status === 429 || response.status >= 500;
        throw error;
    }

    return Buffer.from(await response.arrayBuffer());
}

async function downloadFreshAttachment(message) {
    let latestAttachment = null;

    const buffer = await withRetries(async () => {
        latestAttachment = await fetchFreshAttachment(message);
        if (!latestAttachment) {
            const error = new Error('Attachment missing after message re-fetch');
            error.code = 'ATTACHMENT_MISSING';
            error.retryable = true;
            throw error;
        }

        const urlsToTry = [
            { label: 'url', url: latestAttachment.url },
            { label: 'proxyURL', url: latestAttachment.proxyURL },
        ].filter(item => item.url);

        let lastError;
        for (const item of urlsToTry) {
            try {
                const buffer = await fetchAttachmentUrl(item.url);
                console.log(`Downloaded attachment via ${item.label} for message ${message.id}`, {
                    name: latestAttachment.name,
                    sizeBytes: latestAttachment.size,
                    sizeHuman: formatBytes(latestAttachment.size),
                });
                return buffer;
            } catch (error) {
                lastError = error;
                console.warn(`Attachment fetch via ${item.label} failed for message ${message.id}`, {
                    message: error?.message,
                    status: error?.status,
                    retryable: error?.retryable,
                });
            }
        }

        throw lastError;
    }, `attachment download for message ${message.id}`, 4);

    return {
        attachment: latestAttachment,
        buffer,
        imageFile: new AttachmentBuilder(buffer, { name: latestAttachment.name || 'image.png' })
    };
}

async function loadKnownBadProposal(messageLink) {
    const location = parseDiscordMessageLink(messageLink);
    if (location.guildId !== DOODLE_BOARDERS_GUILD_ID) {
        throw new Error(`The source message must be in <#${KNOWN_BAD_INBOX_CHANNEL_ID}>.`);
    }

    const sourceChannel = await client.channels.fetch(location.channelId);
    const isKnownBadInbox = sourceChannel?.id === KNOWN_BAD_INBOX_CHANNEL_ID ||
        sourceChannel?.parentId === KNOWN_BAD_INBOX_CHANNEL_ID;
    if (!isKnownBadInbox) {
        throw new Error(`The source message must be in <#${KNOWN_BAD_INBOX_CHANNEL_ID}>.`);
    }
    if (!sourceChannel?.isTextBased?.() || !sourceChannel.messages?.fetch) {
        throw new Error('The known-bad inbox is not readable by ContestBot.');
    }
    const sourceMessage = await sourceChannel.messages.fetch({
        message: location.messageId,
        cache: false,
        force: true
    });
    if (sourceMessage.attachments.size !== 1) {
        throw new Error('The proposal message must contain exactly one PNG attachment.');
    }

    const attachment = sourceMessage.attachments.first();
    const isPng = attachment.contentType === 'image/png' ||
        String(attachment.name ?? '').toLowerCase().endsWith('.png');
    if (!isPng) throw new Error('The proposal attachment must be a PNG.');
    if (attachment.size <= 0 || attachment.size > MAX_PNG_BYTES) {
        throw new Error(`The proposal PNG must be no larger than ${formatBytes(MAX_PNG_BYTES)}.`);
    }

    const response = await fetch(attachment.url, { signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error(`Could not download the proposal PNG (HTTP ${response.status}).`);
    const pngBytes = Buffer.from(await response.arrayBuffer());
    if (pngBytes.length === 0 || pngBytes.length > MAX_PNG_BYTES) {
        throw new Error(`The downloaded PNG must be no larger than ${formatBytes(MAX_PNG_BYTES)}.`);
    }

    const decoded = await decodeCanonicalPng(pngBytes);
    return {
        location,
        sourceMessage,
        attachment,
        digest: decoded.digest
    };
}
const dedupeController = new DedupeController({
    client,
    guildId: DOODLE_BOARDERS_GUILD_ID,
    getAdminUserIds: () => config.adminUserIds,
    downloadAttachment: downloadFreshAttachment
});

async function resolveTargetChannel(route, guildId) {
    if (route.targetChannelId) {
        const byId = await client.channels.fetch(route.targetChannelId).catch(() => null);
        if (byId && byId.guild?.id === guildId) return byId;
    }

    if (!route.targetChannelName) return null;

    return client.channels.cache.find(
        ch => ch.name === route.targetChannelName && ch.guild.id === guildId
    ) ?? null;
}

// Slash commands

// Maps set-target command name -> route key in config.routes
const SET_TARGET_COMMANDS = {
    'set-star-target': 'star',
    'set-thumbs-target': 'thumbs',
    'set-picasso-target': 'picasso'
};

function setTargetCommand(name, emoji) {
    return new SlashCommandBuilder()
        .setName(name)
        .setDescription(`Set the target channel for ${emoji} approvals (Admin only)`)
        .addChannelOption(option =>
            option.setName('channel')
                .setDescription(`Forum or text channel to cross-post ${emoji}-approved posts into`)
                .addChannelTypes(ChannelType.GuildForum, ChannelType.GuildText)
                .setRequired(true));
}

function addModerationTarget(command) {
    return command.addStringOption(option =>
        option.setName('player-id')
            .setDescription('Long Unity Player ID from the submission, #banfeed, or #blocked-boards')
            .setMinLength(20)
            .setMaxLength(128)
            .setRequired(true));
}

function addModerationReason(command) {
    return command.addStringOption(option =>
        option.setName('reason')
            .setDescription('Required audit reason for this moderation change')
            .setMaxLength(500)
            .setRequired(true));
}

const moderationCommands = [
    addModerationTarget(
        new SlashCommandBuilder()
            .setName('ban-status')
            .setDescription('Show a player’s current Doodle Board ban state (Owner only)')
    ),
    addModerationReason(
        addModerationTarget(
            new SlashCommandBuilder()
                .setName('ban-until')
                .setDescription('Set a temporary Doodle Board ban expiry (Owner only)')
        ).addStringOption(option =>
            option.setName('date')
                .setDescription('YYYY-MM-DD at midnight America/New_York')
                .setMinLength(10)
                .setMaxLength(10)
                .setRequired(true))
    ),
    addModerationReason(
        addModerationTarget(
            new SlashCommandBuilder()
                .setName('ban-extend')
                .setDescription('Extend a temporary Doodle Board ban (Owner only)')
        ).addIntegerOption(option =>
            option.setName('days')
                .setDescription('Positive number of days to add')
                .setMinValue(1)
                .setRequired(true))
    ),
    addModerationReason(addModerationTarget(
        new SlashCommandBuilder()
            .setName('ban-clear-temporary')
            .setDescription('Clear only a temporary Doodle Board ban (Owner only)')
    )),
    addModerationReason(addModerationTarget(
        new SlashCommandBuilder()
            .setName('ban-permanent')
            .setDescription('Set a permanent Doodle Board ban (Owner only)')
    )),
    addModerationReason(addModerationTarget(
        new SlashCommandBuilder()
            .setName('ban-remove-permanent')
            .setDescription('Remove only a permanent Doodle Board ban (Owner only)')
    ))
];

const gallerySafetyCommands = [
    new SlashCommandBuilder()
        .setName('known-bad-add')
        .setDescription('Add one reviewed Doodle Board image to the exact block registry (Owner only)')
        .addStringOption(option =>
            option.setName('message-link')
                .setDescription('Copy Message Link on the one-image post in #known-bad-inbox')
                .setMaxLength(300)
                .setRequired(true)),
    new SlashCommandBuilder()
        .setName('known-bad-revoke')
        .setDescription('Revoke one exact blocked-image reference (Owner only)')
        .addStringOption(option =>
            option.setName('reference-id')
                .setDescription('Reference ID shown by /known-bad-add or /known-bad-list')
                .setMaxLength(100)
                .setRequired(true))
        .addStringOption(option =>
            option.setName('reason')
                .setDescription('Required audit reason for the revocation')
                .setMaxLength(500)
                .setRequired(true)),
    new SlashCommandBuilder()
        .setName('known-bad-list')
        .setDescription('List active exact blocked-image references (Owner only)')
];

const doodleBoardCommands = [
    setTargetCommand('set-star-target', config.routes.star.emoji),
    setTargetCommand('set-thumbs-target', config.routes.thumbs.emoji),
    setTargetCommand('set-picasso-target', config.routes.picasso.emoji),

    new SlashCommandBuilder()
        .setName('get-targets')
        .setDescription('Display the current cross-post targets'),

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
    ...gallerySafetyCommands,
    ...moderationCommands,
    new ContextMenuCommandBuilder().setName(REVIEW_BAN).setType(ApplicationCommandType.Message),
    new ContextMenuCommandBuilder().setName(REVIEW_SUBMISSION).setType(ApplicationCommandType.Message),
];

const doodleBoardDevsCommands = [
    new SlashCommandBuilder()
        .setName('inspect-message')
        .setDescription('Verify that ContestBot can read a Discord message and its embeds (Admin only)')
        .addStringOption(option =>
            option.setName('message-link')
                .setDescription('Use Copy Message Link on the message to inspect')
                .setMaxLength(300)
                .setRequired(true)),

    new SlashCommandBuilder()
        .setName('alert-add')
        .setDescription('Ping a user when a phrase appears in a Unity alert in this channel (Admin only)')
        .addStringOption(option =>
            option.setName('phrase')
                .setDescription('Case-insensitive phrase to match in the visible Unity alert text')
                .setMinLength(2)
                .setMaxLength(100)
                .setRequired(true))
        .addUserOption(option =>
            option.setName('recipient')
                .setDescription('User to ping when the phrase matches')
                .setRequired(true))
        .addIntegerOption(option =>
            option.setName('cooldown-minutes')
                .setDescription('Minimum minutes between pings for this rule (default: 10, 0 disables)')
                .setMinValue(0)
                .setMaxValue(1440)
                .setRequired(false)),

    new SlashCommandBuilder()
        .setName('alert-remove')
        .setDescription('Remove a Unity alert phrase for a user in this channel (Admin only)')
        .addStringOption(option =>
            option.setName('phrase')
                .setDescription('The phrase used when the alert was added')
                .setMinLength(2)
                .setMaxLength(100)
                .setRequired(true))
        .addUserOption(option =>
            option.setName('recipient')
                .setDescription('User whose alert rule should be removed')
                .setRequired(true)),

    new SlashCommandBuilder()
        .setName('alert-list')
        .setDescription('List Unity alert rules for this server (Admin only)'),

    new SlashCommandBuilder()
        .setName('alert-test')
        .setDescription('Preview alert-rule matches for an existing Unity message without pinging (Admin only)')
        .addStringOption(option =>
            option.setName('message-link')
                .setDescription('Use Copy Message Link on the Unity message to test')
                .setMaxLength(300)
                .setRequired(true)),
];

// Register slash commands
async function registerCommands() {
    try {
        const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN.trim());
        console.log('Started refreshing application (/) commands.');

        // Remove legacy global commands so each server only sees its command family.
        await rest.put(
            Routes.applicationCommands(process.env.CLIENT_ID),
            { body: [] },
        );
        await rest.put(
            Routes.applicationGuildCommands(process.env.CLIENT_ID, DOODLE_BOARDERS_GUILD_ID),
            { body: doodleBoardCommands.map(command => command.toJSON()) },
        );
        await rest.put(
            Routes.applicationGuildCommands(process.env.CLIENT_ID, DOODLE_BOARD_DEVS_GUILD_ID),
            { body: doodleBoardDevsCommands.map(command => command.toJSON()) },
        );

        console.log('Successfully registered guild-scoped application (/) commands.');
    } catch (error) {
        console.error('Error registering commands:', error);
    }
}

// Automatically enforce an active thread limit for a channel.
// If active thread count >= triggerAt, deletes the oldest threads until count reaches targetCount.
// Only acts on active threads — archived threads don't count toward Discord's 1000-thread limit.
async function enforceThreadLimit(channelId, triggerAt, targetCount) {
    const channel = await client.channels.fetch(channelId);
    if (channel.guild?.id !== DOODLE_BOARDERS_GUILD_ID) {
        throw new Error('Thread-limit enforcement target is not in Doodle Boarders.');
    }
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
    if (channel.guild?.id !== DOODLE_BOARDERS_GUILD_ID) {
        throw new Error('Thread cleanup target is not in Doodle Boarders.');
    }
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
    for (const [key, route] of Object.entries(config.routes)) {
        console.log(`Route "${key}": ${route.emoji} in ${describeSources(route)} → ${route.targetChannelName ? `#${route.targetChannelName}` : '(not set)'}`);
    }
    
    // Register slash commands
    await registerCommands();

    const alertGuild = client.guilds.cache.get(DOODLE_BOARD_DEVS_GUILD_ID);
    if (alertGuild) {
        try {
            const rules = await loadGuildAlertRules(alertGuild);
            if (rules.length > 0) {
                console.log(`Loaded ${rules.length} Unity alert rule(s) for ${alertGuild.name}`);
            }
        } catch (error) {
            console.error(`Failed to load Unity alert rules for ${alertGuild.name}:`, error);
        }
    } else {
        console.warn('Doodle Board Devs is unavailable; Unity alert rules were not loaded.');
    }

    const dedupeGuild = client.guilds.cache.get(DOODLE_BOARDERS_GUILD_ID);
    if (dedupeGuild) {
        try {
            const dedupeStatus = await dedupeController.status(dedupeGuild);
            console.log('Image dedupe status', dedupeStatus);
        } catch (error) {
            console.error('Image dedupe permission validation failed; processing will fail open.', error);
        }
    }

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
        const uptime = Math.floor(process.uptime());
        const gatewayRetryAtMs = Date.parse(diagnostics.gatewayRetryAt ?? '');
        const rateLimitCooldownActive = diagnostics.gatewayProbeStatus === 'rate-limited' &&
            Number.isFinite(gatewayRetryAtMs) && gatewayRetryAtMs > Date.now();
        res.writeHead(healthHttpStatus({
            discordReady,
            uptimeSeconds: uptime,
            rateLimitCooldownActive
        }), {
            'Content-Type': 'application/json'
        });
        res.end(JSON.stringify({
            status: discordReady ? 'healthy' : 'degraded',
            bot: discordReady && client.user ? client.user.tag : 'offline',
            discordReady,
            uptime,
            targets: Object.fromEntries(
                Object.entries(config.routes).map(([key, route]) => [key, route.targetChannelName])
            ),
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

client.on('messageCreate', async message => {
    if (banfeedWebhook && message.channelId === MODERATION_CHANNEL_ID) {
        // Discord webhook errors can contain the token in the request URL.
        await formatBanfeedMessage(message, banfeedWebhook).catch(() => {
            console.error(`Could not format banfeed message ${message.id}. Check webhook and thread permissions.`);
        });
        return;
    }
    await dedupeController.handleMessage(message).catch(error => {
        console.error('Unexpected dedupe message handler failure:', error);
    });
    const submissionWebhook = submissionWebhooks.get(submissionForum(message.channel)?.name);
    if (submissionWebhook) {
        await formatSubmission(message, submissionWebhook).catch(error => {
            // A submission may have been removed by dedupe before the layout edit.
            if (error.code !== 10008 && error.code !== 10003) {
                console.error(`Could not format submission ${message.id}. Check its webhook configuration.`);
            }
        });
    }

    if (
        message.guild?.id !== DOODLE_BOARD_DEVS_GUILD_ID ||
        message.author?.id !== UNITY_ALERT_AUTHOR_ID
    ) return;

    try {
        const rules = await ensureGuildAlertRules(message.guild);
        const matches = findMatchingAlertRules(rules, message);
        if (matches.length === 0) return;

        const now = Date.now();
        const eligibleByRecipient = new Map();
        for (const rule of matches) {
            const lastTriggeredAt = alertLastTriggeredAt.get(ruleKey(rule)) ?? 0;
            const cooldownMs = rule.cooldownMinutes * 60 * 1000;
            if (cooldownMs > 0 && now - lastTriggeredAt < cooldownMs) continue;

            const recipientRules = eligibleByRecipient.get(rule.recipientId) ?? [];
            recipientRules.push(rule);
            eligibleByRecipient.set(rule.recipientId, recipientRules);
        }

        for (const [recipientId, recipientRules] of eligibleByRecipient) {
            const phrases = recipientRules
                .map(rule => `\`${rule.phrase.replaceAll('`', 'ˋ')}\``)
                .join(', ');
            await message.reply({
                content: `🔔 <@${recipientId}> matched Unity alert ${phrases}.`,
                allowedMentions: { parse: [], users: [recipientId], repliedUser: false }
            });
            for (const rule of recipientRules) {
                alertLastTriggeredAt.set(ruleKey(rule), now);
            }
        }
    } catch (error) {
        console.error('Failed to process Unity alert message:', error);
    }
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

    if (await dedupeController.handleRestoreReaction(reaction, user)) return;

    // Only process reactions matching a configured route's approval emoji
    const routeEntry = Object.entries(config.routes).find(([, r]) => r.emoji === reaction.emoji.name);
    if (!routeEntry) return;
    const [routeKey, route] = routeEntry;

    if (message.guild?.id !== DOODLE_BOARDERS_GUILD_ID) return;

    const sourceChannel = message.channel;
    
    // For forum channels, we need to check the parent channel name
    const actualChannelName = sourceChannel.parent ? sourceChannel.parent.name : sourceChannel.name;
    const effectiveSourceChannelName = dedupeController.effectiveSourceName(message);

    console.log(`${route.emoji} reaction detected in: "${actualChannelName}" (effective source: "${effectiveSourceChannelName}", post: "${sourceChannel.name}")`);

    // Security check: Only process reactions from the route's source channels
    if (!route.sourceChannelNames.includes(effectiveSourceChannelName)) {
        console.log(`Ignoring ${route.emoji} reaction from channel: "${effectiveSourceChannelName}" (route "${routeKey}" listens in ${describeSources(route)})`);
        return;
    }

    // Dedupe per route so the same message can still go through the other route
    const dedupeKey = `${routeKey}:${message.id}`;

    if (successfulCrossPosts.has(dedupeKey)) {
        console.log(`Message ${message.id} already cross-posted via route "${routeKey}"; ignoring duplicate approval.`);
        return;
    }

    if (processingMessageIds.has(dedupeKey)) {
        console.log(`Message ${message.id} is already being processed via route "${routeKey}"; ignoring duplicate approval event.`);
        return;
    }
    processingMessageIds.add(dedupeKey);

    let attachment; // declared here so the catch block can reference it

    try {
        // Clear stale status markers so re-approval attempts are visibly fresh.
        const previousFailReaction = message.reactions.cache.get('❌');
        if (previousFailReaction?.me) {
            await previousFailReaction.users.remove(client.user.id).catch(console.error);
        }
        const previousSuccessReaction = message.reactions.cache.get('✅');
        if (previousSuccessReaction?.me) {
            await previousSuccessReaction.users.remove(client.user.id).catch(console.error);
        }

        if (!route.targetChannelName && !route.targetChannelId) {
            console.warn(`Route "${routeKey}" has no target configured; set one with /set-${routeKey}-target`);
            return;
        }

        // Find target channel in the same guild
        const targetChannel = await resolveTargetChannel(route, message.guild.id);

        console.log(`Looking for target channel: "${route.targetChannelName}" (${route.targetChannelId ?? 'no-id-set'})`);
        console.log(`Target channel found:`, targetChannel ? `Yes - ${targetChannel.name} (${targetChannel.type})` : 'No');

        if (!targetChannel) {
            console.error(`Target channel #${route.targetChannelName} not found!`);
            return;
        }

        // Only cross-post messages with attachments (images)
        if (!message.attachments.size) {
            console.log('Message has no attachments, skipping cross-post');
            return;
        }

        const downloaded = await downloadFreshAttachment(message);
        attachment = downloaded.attachment;
        console.log(`Processing attachment for message ${message.id}:`, {
            name: attachment.name,
            contentType: attachment.contentType,
            sizeBytes: attachment.size,
            sizeHuman: formatBytes(attachment.size),
            width: attachment.width,
            height: attachment.height,
            hasProxyURL: Boolean(attachment.proxyURL),
        });

        // Re-upload the image so it persists after the original post is deleted.
        const imageFile = downloaded.imageFile;

        // Cross-post content: re-uploaded image + original submitter attribution
        const attribution = dedupeController.attribution(message);
        const crossPostContent = formatCrossPostContent(message, attribution);

        await withRetries(async () => {
            if (targetChannel.type === ChannelType.GuildForum) {
                // For forum channels, create a new thread/post
                // Use the original forum post title (thread name) as the new thread title
                const threadTitle = attribution.metadata?.sourceTitle || sourceChannel.name || 'Approved Submission';
                await targetChannel.threads.create({
                    name: threadTitle.slice(0, 100), // Discord limits thread titles to 100 chars
                    message: {
                        content: crossPostContent,
                        files: [imageFile],
                        allowedMentions: { parse: [] }
                    }
                });
                console.log(`✅ Successfully cross-posted as new forum thread in #${targetChannel.name}`);
            } else {
                // For regular text channels, send normally
                await targetChannel.send({
                    content: crossPostContent,
                    files: [imageFile],
                    allowedMentions: { parse: [] }
                });
                console.log(`✅ Successfully cross-posted message to #${targetChannel.name}`);
            }
        }, `cross-post create for message ${message.id}`);

        successfulCrossPosts.add(dedupeKey);

        await markSubmissionForwarded(message).catch(() => {
            console.error(`Cross-post succeeded, but the Forwarded tag could not be added for ${message.id}.`);
        });
        // React to original message to confirm cross-posting
        await message.react('✅').catch(() => {
            console.error(`Cross-post succeeded, but the confirmation reaction could not be added for ${message.id}.`);
        });

    } catch (error) {
        console.error('❌ Failed to cross-post message:', {
            messageId: message.id,
            errorMessage: error?.message,
            errorCode: error?.code,
            errorStatus: error?.status,
            attachmentSize: attachment?.size,
            attachmentSizeHuman: formatBytes(attachment?.size),
        });

        if (error?.code === 40005 || String(error?.message || '').toLowerCase().includes('request entity too large')) {
            console.error(`Attachment appears too large for bot upload limits (${formatBytes(attachment?.size)}).`);
        }

        if (error?.code === 'ATTACHMENT_MISSING') {
            await message.react('⚠️').catch(console.error);
        } else {
            // React with X to indicate failure
            await message.react('❌').catch(console.error);
        }
    } finally {
        processingMessageIds.delete(dedupeKey);
    }
});

// Slash command handler
client.on('interactionCreate', async interaction => {
    if (interaction.isMessageContextMenuCommand() && [REVIEW_BAN, REVIEW_SUBMISSION].includes(interaction.commandName)) {
        await handleModerationReview(interaction).catch(() => {
            console.error(`Could not deliver moderation review interaction ${interaction.id}.`);
        });
        return;
    }
    if (!interaction.isChatInputCommand()) return;

    const { commandName, user } = interaction;

    try {
        diagnostics.lastInteractionAt = new Date().toISOString();
        console.log(`Received /${commandName} from ${user.tag} in guild ${interaction.guildId ?? 'DM'}`);

        // Use memberPermissions rather than interaction.member.permissions:
        // in uncached guild interactions, interaction.member can be a raw API object.
        const isAdmin = config.adminUserIds.includes(user.id) ||
            interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);

        if (!commandAllowedInGuild(commandName, interaction.guildId)) {
            await interaction.reply({
                content: '❌ This command is not available in this server.',
                ephemeral: true,
                allowedMentions: { parse: [] }
            });
            return;
        }

        if (GALLERY_SAFETY_COMMAND_NAMES.has(commandName)) {
            const authorization = authorizeGallerySafetyCommand({
                guildId: interaction.guildId,
                channelId: interaction.channelId,
                parentChannelId: interaction.channel?.isThread?.()
                    ? interaction.channel.parentId
                    : null,
                userId: user.id,
                roleIds: interaction.member?.roles
            });
            if (!authorization.allowed) {
                await interaction.reply({
                    content: `❌ ${authorization.message}`,
                    ephemeral: true,
                    allowedMentions: { parse: [] }
                });
                return;
            }

            await interaction.deferReply();
            const registryClient = new UnityGallerySafetyRegistryClient({
                environment: process.env.UNITY_ENVIRONMENT,
                keyId: process.env.UGS_CLI_SERVICE_KEY_ID,
                secret: process.env.UGS_CLI_SERVICE_SECRET_KEY
            });

            if (commandName === 'known-bad-add') {
                const messageLink = interaction.options.getString('message-link', true).trim();
                const proposal = await loadKnownBadProposal(messageLink);
                const result = await registryClient.addReference({
                    digest: proposal.digest,
                    actorId: user.id,
                    sourceChannelId: proposal.location.channelId,
                    sourceMessageId: proposal.location.messageId
                });
                const state = result.alreadyActive ? 'was already active' : 'is now active';
                await interaction.editReply({
                    content:
                        `✅ Reference \`${result.reference.referenceId}\` ${state}.\n` +
                        `Environment: **${registryClient.environment.name}**.\n` +
                        `Manifest version: **${result.registry.manifestVersion}**.\n` +
                        `Source: ${messageLink}\n` +
                        'This updates the private registry only; the game will not block it until a reviewed manifest is published.',
                    allowedMentions: { parse: [] }
                });
                return;
            }

            if (commandName === 'known-bad-revoke') {
                const referenceId = interaction.options.getString('reference-id', true).trim();
                const reason = interaction.options.getString('reason', true).trim();
                if (!reason) throw new Error('Reason cannot be blank.');
                const result = await registryClient.revokeReference({
                    referenceId,
                    actorId: user.id,
                    reason
                });
                const state = result.alreadyRevoked ? 'was already revoked' : 'has been revoked';
                await interaction.editReply({
                    content:
                        `✅ Reference \`${result.reference.referenceId}\` ${state}.\n` +
                        `Environment: **${registryClient.environment.name}**.\n` +
                        `Manifest version: **${result.registry.manifestVersion}**.\n` +
                        `Reason: ${reason}`,
                    allowedMentions: { parse: [] }
                });
                return;
            }

            const { registry } = await registryClient.readRegistry();
            const manifest = buildManifest(registry);
            const lines = manifest.entries.map(entry => `• \`${entry.referenceId}\``);
            await interaction.editReply({
                content: (
                    `🛡️ **Active exact references: ${manifest.entries.length}**\n` +
                    `Environment: **${registryClient.environment.name}**\n` +
                    `Manifest version: **${manifest.manifestVersion}**\n` +
                    (lines.length > 0 ? lines.join('\n') : 'No active references.')
                ).slice(0, 1900),
                allowedMentions: { parse: [] }
            });
            return;
        }

        if (MODERATION_COMMAND_NAMES.has(commandName)) {
            // Slash commands used in forum posts have the post as their channel;
            // authorize against the parent forum's name in that case.
            const moderationChannel = {
                guildId: interaction.guildId,
                channelId: interaction.channel?.isThread?.()
                    ? interaction.channel.parentId
                    : interaction.channelId,
                channelName: interaction.channel?.isThread?.()
                    ? interaction.channel.parent?.name
                    : interaction.channel?.name
            };
            const authorization = authorizeModerationCommand({
                userId: user.id,
                roleIds: interaction.member?.roles,
                ...moderationChannel
            });
            if (!authorization.allowed) {
                await interaction.reply({
                    content: `❌ ${authorization.message}`,
                    ephemeral: !isModerationChannel(moderationChannel),
                    allowedMentions: { parse: [] }
                });
                return;
            }

            const moderationLogContext = {
                commandName,
                interactionId: interaction.id,
                userId: user.id
            };
            const logModerationStage = (stage, details = {}) => {
                console.log(`Moderation /${commandName} stage: ${stage}`, {
                    ...moderationLogContext,
                    ...details
                });
            };
            logModerationStage('defer-start');
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            logModerationStage('defer-complete');
            const environment = process.env.UNITY_ENVIRONMENT;
            const moderationClient = new UnityModerationClient({
                environment,
                keyId: process.env.UGS_CLI_SERVICE_KEY_ID,
                secret: process.env.UGS_CLI_SERVICE_SECRET_KEY,
                onStage: logModerationStage
            });
            const playerId = interaction.options.getString('player-id', true).trim();

            if (commandName === 'ban-status') {
                logModerationStage('status-read-start');
                const state = await moderationClient.readState(playerId);
                logModerationStage('status-read-complete');
                await sendModerationResult(
                    interaction,
                    `✅ Ban status read successfully.\n${formatModerationState(playerId, state, environment)}`,
                    logModerationStage
                );
                return;
            }

            const reason = interaction.options.getString('reason', true).trim();
            if (!reason) throw new Error('Reason cannot be blank.');
            const result = await applyModerationWrite(moderationClient, {
                commandName,
                playerId,
                date: interaction.options.getString('date'),
                days: interaction.options.getInteger('days'),
                reason
            });
            const warning = result.analyticsWarning
                ? '\n⚠️ Cloud Save was verified, but the Analytics audit event failed.'
                : '';
            logModerationStage('cloud-save-verified');
            const resultContent =
                `✅ /${commandName} completed and verified.\n` +
                `${formatModerationState(playerId, result.after, environment)}\n` +
                `**Reason:** ${reason}${warning}`;
            const auditContent = formatModerationAudit({
                interactionId: interaction.id,
                actorId: user.id,
                commandName,
                playerId,
                result,
                reason,
                environment
            });
            const [deliveryOutcome, auditOutcome] = await Promise.allSettled([
                sendModerationResult(interaction, resultContent, logModerationStage),
                sendDurableModerationAudit(auditContent, logModerationStage)
            ]);
            if (auditOutcome.status === 'rejected') {
                console.error('Verified moderation write could not be recorded in #banfeed:', auditOutcome.reason);
            }
            if (deliveryOutcome.status === 'rejected') {
                throw new Error(
                    'Cloud Save was verified, but Discord could not deliver the private result. ' +
                    `Do not retry this command. ${deliveryOutcome.reason.message}`
                );
            }
            console.log(`Moderation command /${commandName} completed by ${user.tag}`, {
                playerId,
                environment,
                analyticsWarning: Boolean(result.analyticsWarning)
            });
            return;
        }

        switch (commandName) {
            case 'set-star-target':
            case 'set-thumbs-target':
            case 'set-picasso-target': {
                if (!isAdmin) {
                    await interaction.reply({ content: '❌ This command requires administrator permissions.', ephemeral: true });
                    return;
                }

                const route = config.routes[SET_TARGET_COMMANDS[commandName]];
                const targetChannel = interaction.options.getChannel('channel');

                route.targetChannelName = targetChannel.name;
                route.targetChannelId = targetChannel.id;
                if (saveConfig(config)) {
                    await interaction.reply({
                        content: `✅ ${route.emoji} target updated to **#${targetChannel.name}**`,
                        ephemeral: true
                    });
                    console.log(`${route.emoji} target changed to #${targetChannel.name} by ${user.tag}`);
                } else {
                    await interaction.reply({ content: '❌ Failed to save configuration.', ephemeral: true });
                }
                break;
            }

            case 'get-targets': {
                const lines = Object.values(config.routes).map(
                    route => `${route.emoji} ${describeSources(route)} → ${describeTarget(route)}`
                );
                await interaction.reply({
                    content: `📍 Current cross-post targets:\n${lines.join('\n')}`,
                    ephemeral: true
                });
                break;
            }

            case 'inspect-message': {
                if (!isAdmin) {
                    await interaction.reply({
                        content: '❌ This command requires administrator permissions.',
                        ephemeral: true
                    });
                    return;
                }

                const messageLink = interaction.options.getString('message-link', true);
                const location = parseDiscordMessageLink(messageLink);
                if (location.guildId !== interaction.guildId) {
                    await interaction.reply({
                        content: '❌ The message must be in the same server where you run this command.',
                        ephemeral: true
                    });
                    return;
                }

                await interaction.deferReply({ ephemeral: true });
                const sourceChannel = await client.channels.fetch(location.channelId);
                if (!sourceChannel?.isTextBased?.() || !sourceChannel.messages?.fetch) {
                    throw new Error('That link does not point to a readable text channel.');
                }

                const sourceMessage = await sourceChannel.messages.fetch(location.messageId);
                const summary = summarizeMessageVisibility(sourceMessage);
                await interaction.editReply({
                    content: formatMessageInspection(summary),
                    allowedMentions: { parse: [] }
                });
                break;
            }

            case 'alert-add': {
                if (!isAdmin || !interaction.guild) {
                    await interaction.reply({
                        content: '❌ This command requires server administrator permissions.',
                        ephemeral: true
                    });
                    return;
                }

                const phrase = interaction.options.getString('phrase', true).trim();
                const recipient = interaction.options.getUser('recipient', true);
                const cooldownMinutes = interaction.options.getInteger('cooldown-minutes') ?? 10;
                if (recipient.bot) {
                    await interaction.reply({ content: '❌ Alert recipients must be people, not bots.', ephemeral: true });
                    return;
                }

                const currentRules = await ensureGuildAlertRules(interaction.guild);
                const result = upsertAlertRule(currentRules, {
                    channelId: interaction.channelId,
                    recipientId: recipient.id,
                    phrase,
                    cooldownMinutes
                });
                await saveGuildAlertRules(interaction.guild, result.rules);
                const action = result.created ? 'added' : 'updated';
                await interaction.reply({
                    content:
                        `✅ Alert ${action}: ping <@${recipient.id}> when **${phrase}** appears in ` +
                        `<#${interaction.channelId}> (cooldown: ${cooldownMinutes} minute${cooldownMinutes === 1 ? '' : 's'}).`,
                    ephemeral: true,
                    allowedMentions: { parse: [] }
                });
                break;
            }

            case 'alert-remove': {
                if (!isAdmin || !interaction.guild) {
                    await interaction.reply({
                        content: '❌ This command requires server administrator permissions.',
                        ephemeral: true
                    });
                    return;
                }

                const phrase = interaction.options.getString('phrase', true).trim();
                const recipient = interaction.options.getUser('recipient', true);
                const currentRules = await ensureGuildAlertRules(interaction.guild);
                const result = removeAlertRule(currentRules, {
                    channelId: interaction.channelId,
                    recipientId: recipient.id,
                    phrase
                });
                if (!result.removed) {
                    await interaction.reply({
                        content: `❌ No matching alert exists for <@${recipient.id}> and **${phrase}** in this channel.`,
                        ephemeral: true,
                        allowedMentions: { parse: [] }
                    });
                    return;
                }

                await saveGuildAlertRules(interaction.guild, result.rules);
                await interaction.reply({
                    content: `✅ Removed the **${phrase}** alert for <@${recipient.id}> from this channel.`,
                    ephemeral: true,
                    allowedMentions: { parse: [] }
                });
                break;
            }

            case 'alert-list': {
                if (!isAdmin || !interaction.guild) {
                    await interaction.reply({
                        content: '❌ This command requires server administrator permissions.',
                        ephemeral: true
                    });
                    return;
                }

                const rules = await ensureGuildAlertRules(interaction.guild);
                const lines = rules.map((rule, index) =>
                    `${index + 1}. <#${rule.channelId}> — **${rule.phrase}** → <@${rule.recipientId}> ` +
                    `(cooldown: ${rule.cooldownMinutes}m)`
                );
                await interaction.reply({
                    content: lines.length > 0
                        ? `🔔 **Unity alert rules**\n${lines.join('\n')}`.slice(0, 1900)
                        : '🔔 No Unity alert rules are configured for this server.',
                    ephemeral: true,
                    allowedMentions: { parse: [] }
                });
                break;
            }

            case 'alert-test': {
                if (!isAdmin || !interaction.guild) {
                    await interaction.reply({
                        content: '❌ This command requires server administrator permissions.',
                        ephemeral: true
                    });
                    return;
                }

                const location = parseDiscordMessageLink(
                    interaction.options.getString('message-link', true)
                );
                if (location.guildId !== interaction.guildId) {
                    await interaction.reply({
                        content: '❌ The message must be in the same server where you run this command.',
                        ephemeral: true
                    });
                    return;
                }

                await interaction.deferReply({ ephemeral: true });
                const sourceChannel = await client.channels.fetch(location.channelId);
                if (!sourceChannel?.isTextBased?.() || !sourceChannel.messages?.fetch) {
                    throw new Error('That link does not point to a readable text channel.');
                }
                const sourceMessage = await sourceChannel.messages.fetch(location.messageId);
                const rules = await ensureGuildAlertRules(interaction.guild);
                const matches = findMatchingAlertRules(rules, sourceMessage);
                const sourceWarning = sourceMessage.author.id === UNITY_ALERT_AUTHOR_ID
                    ? '✅ Source is the verified Unity app.'
                    : '⚠️ Source is not the verified Unity app, so live alerting would ignore it.';
                const matchLines = matches.map(rule =>
                    `• **${rule.phrase}** → <@${rule.recipientId}> (${rule.cooldownMinutes}m cooldown)`
                );
                await interaction.editReply({
                    content:
                        `${sourceWarning}\n` +
                        (matchLines.length > 0
                            ? `✅ Would match ${matches.length} rule(s):\n${matchLines.join('\n')}`
                            : 'No configured alert rules match this message.'),
                    allowedMentions: { parse: [] }
                });
                break;
            }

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

            case 'status': {
                const uptime = Math.floor(client.uptime / 1000); // uptime in seconds
                const hours = Math.floor(uptime / 3600);
                const minutes = Math.floor((uptime % 3600) / 60);
                const seconds = uptime % 60;
                const uptimeStr = `${hours}h ${minutes}m ${seconds}s`;

                // One row of inline fields per route, then a bot-health row
                const routeFields = Object.values(config.routes).flatMap(route => [
                    { name: `${route.emoji} Sources`, value: describeSources(route), inline: true },
                    { name: `${route.emoji} Target`, value: describeTarget(route), inline: true },
                    { name: `${route.emoji} Approval Emoji`, value: route.emoji, inline: true }
                ]);

                let dedupeField = { name: '🧹 Image dedupe', value: '⚠️ Status unavailable', inline: false };
                if (interaction.guild?.id === DOODLE_BOARDERS_GUILD_ID) {
                    const dedupeStatus = await dedupeController.status(interaction.guild);
                    const details = [
                        ...dedupeStatus.rows,
                        `Known rules: ${dedupeStatus.knownRuleCount}`,
                        `45-day memory index: ${dedupeStatus.indexSize}`,
                        dedupeStatus.lastFingerprintAt
                            ? `Last fingerprint: ${dedupeStatus.lastFingerprintMs}ms at ${dedupeStatus.lastFingerprintAt}`
                            : 'Last fingerprint: none since process start',
                        dedupeStatus.knownRulesError ? `Rules error: ${dedupeStatus.knownRulesError}` : null,
                        dedupeStatus.lastError ? `Last error: ${dedupeStatus.lastError}` : null
                    ].filter(Boolean);
                    dedupeField = {
                        name: '🧹 Image dedupe',
                        value: details.join('\n').slice(0, 1024),
                        inline: false
                    };
                }

                const statusEmbed = {
                    title: '🤖 Contest Bot Status',
                    fields: [
                        ...routeFields,
                        { name: '🔧 Bot Status', value: '✅ Online and Monitoring', inline: true },
                        { name: '⏱️ Uptime', value: uptimeStr, inline: true },
                        { name: '📊 Ping', value: `${client.ws.ping}ms`, inline: true },
                        dedupeField
                    ],
                    color: 0x00ff00,
                    timestamp: new Date(),
                    footer: { text: 'Status checked' }
                };

                await interaction.reply({ embeds: [statusEmbed], ephemeral: true });
                break;
            }

            default:
                await interaction.reply({ content: '❌ Unknown command.', ephemeral: true });
        }
    } catch (error) {
        console.error(`Error handling /${commandName}:`, error);

        const errorMessage = MODERATION_COMMAND_NAMES.has(commandName) ||
            GALLERY_SAFETY_COMMAND_NAMES.has(commandName)
            ? `❌ /${commandName} failed: ${error.message}`
            : '❌ An error occurred while processing the command.';

        if (interaction.deferred) {
            if (MODERATION_COMMAND_NAMES.has(commandName)) {
                await sendModerationResult(interaction, errorMessage).catch(console.error);
            } else {
                await interaction.editReply({ content: errorMessage }).catch(console.error);
            }
        } else if (interaction.replied) {
            await interaction.followUp({ content: errorMessage, ephemeral: true }).catch(console.error);
        } else {
            await interaction.reply({ content: errorMessage, ephemeral: true }).catch(console.error);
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
    diagnostics.disconnectCount += 1;
    logGatewayEvent(
        `disconnect:${shardId}:${event.code ?? 'unknown'}`,
        console.error,
        `Discord shard ${shardId} disconnected`,
        { code: event.code ?? 'unknown', disconnectCount: diagnostics.disconnectCount }
    );
});

client.on('shardError', (error, shardId) => {
    console.error(`Discord shard ${shardId} error:`, error);
});

client.on('shardReconnecting', shardId => {
    diagnostics.reconnectCount += 1;
    logGatewayEvent(
        `reconnecting:${shardId}`,
        console.warn,
        `Discord shard ${shardId} reconnecting...`,
        { reconnectCount: diagnostics.reconnectCount }
    );
});

client.on('shardResume', (shardId, replayedEvents) => {
    diagnostics.lastResumeAt = new Date().toISOString();
    diagnostics.resumeCount += 1;
    diagnostics.replayedEventCount += replayedEvents;
    logGatewayEvent(
        `resume:${shardId}`,
        console.log,
        `Discord shard ${shardId} resumed`,
        { replayedEvents, resumeCount: diagnostics.resumeCount, replayedEventCount: diagnostics.replayedEventCount }
    );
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

const token = process.env.DISCORD_TOKEN;

async function startDiscordClient() {
    diagnostics.loginStartedAt = new Date().toISOString();
    let fallbackBackoffMs = 5 * 60 * 1000;
    while (true) {
        try {
            const probe = await probeDiscordGateway({ token });
            diagnostics.gatewayProbeAt = new Date().toISOString();
            diagnostics.gatewayProbeStatus = 'ok';
            diagnostics.gatewayRetryAt = null;
            diagnostics.gatewayRateLimitScope = null;
            diagnostics.gatewayRateLimitGlobal = null;
            diagnostics.gatewayServerRetryAfterSeconds = null;
            diagnostics.gatewayRateLimitCfRay = null;
            const limit = probe.sessionStartLimit;
            console.log('Discord gateway preflight succeeded.', limit ? {
                remainingSessionStarts: limit.remaining,
                resetAfterMs: limit.reset_after,
                maxConcurrency: limit.max_concurrency
            } : {});
            break;
        } catch (error) {
            diagnostics.gatewayProbeAt = new Date().toISOString();
            if (error.statusCode !== 429) {
                diagnostics.gatewayProbeStatus = `failed: ${error.message}`;
                console.error('❌ FATAL: Discord gateway preflight failed:', error);
                process.exit(1);
                return;
            }

            const serverRetryAfterMs = Number.isFinite(error.retryAfterMs) && error.retryAfterMs > 0
                ? error.retryAfterMs
                : null;
            const retryDelayMs = gatewayRetryDelayMs({
                retryAfterMs: serverRetryAfterMs,
                fallbackBackoffMs
            });
            diagnostics.gatewayProbeStatus = 'rate-limited';
            diagnostics.gatewayRetryAt = new Date(Date.now() + retryDelayMs).toISOString();
            diagnostics.gatewayRateLimitScope = error.rateLimitScope ?? null;
            diagnostics.gatewayRateLimitGlobal = error.rateLimitGlobal ?? null;
            diagnostics.gatewayServerRetryAfterSeconds = serverRetryAfterMs == null
                ? null
                : Math.ceil(serverRetryAfterMs / 1000);
            diagnostics.gatewayRateLimitCfRay = error.cloudflareRay ?? null;
            console.warn('Discord gateway preflight was rate-limited; waiting without restarting.', {
                retryDelaySeconds: Math.ceil(retryDelayMs / 1000),
                retryAt: diagnostics.gatewayRetryAt,
                serverRetryAfterSeconds: diagnostics.gatewayServerRetryAfterSeconds,
                scope: diagnostics.gatewayRateLimitScope,
                global: diagnostics.gatewayRateLimitGlobal,
                cfRay: diagnostics.gatewayRateLimitCfRay
            });
            await new Promise(resolve => setTimeout(resolve, retryDelayMs));
            fallbackBackoffMs = Math.min(fallbackBackoffMs * 2, 30 * 60 * 1000);
        }
    }

    const loginTimeout = setTimeout(() => {
        diagnostics.loginTimedOutAt = new Date().toISOString();
        console.error(
            '❌ FATAL: Discord login did not complete within 60 seconds after a successful gateway preflight. ' +
            'Exiting so Render can replace the unhealthy instance.'
        );
        client.destroy();
        process.exit(1);
    }, 60000);

    try {
        await client.login(token.trim());
        clearTimeout(loginTimeout);
    } catch (error) {
        clearTimeout(loginTimeout);
        console.error('❌ FATAL: Discord login failed:', error);
        process.exit(1);
    }
}

startDiscordClient();
