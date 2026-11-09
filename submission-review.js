const { ChannelType, escapeMarkdown } = require('discord.js');
const { DOODLE_BOARDERS_GUILD_ID } = require('./guilds');

const REVIEW_SUBMISSION = 'Review submission';
// These IDs identify the existing feeds for display only. Their tokens ship in the game client.
const CLIENT_WEBHOOK_IDS = new Map([
    ['raw-submissions', '1403190677717909545'],
    ['raw-picasso', '1532892910549340310'],
    ['s2j', '1517259609159762012']
]);

function submissionForum(channel) {
    if (channel?.guild?.id !== DOODLE_BOARDERS_GUILD_ID || !channel.isThread?.()) return null;
    const forum = channel.parent;
    return forum?.type === ChannelType.GuildForum && CLIENT_WEBHOOK_IDS.has(forum.name) ? forum : null;
}

function readSubmission(message, { verifiedWebhookIds }) {
    const forum = submissionForum(message.channel);
    if (!forum || message.id !== message.channel.id || !message.attachments?.size || !message.webhookId) return null;
    const knownClientId = [...CLIENT_WEBHOOK_IDS.values()].includes(message.webhookId);
    const verified = !knownClientId && verifiedWebhookIds.has(message.webhookId);
    if (!verified && message.webhookId !== CLIENT_WEBHOOK_IDS.get(forum.name)) return null;

    const [embed] = message.embeds;
    if (message.embeds.length !== 1 || !embed.description) return null;
    const identity = /(?:^|\n)User: ([^\r\n]+)\r?\nOculus ID: ([^\r\n]+)\r?\n(?:Unity: `([A-Za-z0-9_-]{1,128})`|\*\*Unity ID\*\*\n```\n([A-Za-z0-9_-]{1,128})\n```)(?=\r?\nSubmitted: \d{2}-\d{2}-\d{4}$)/.exec(embed.description);
    if (!identity || /\n(?:Unity:|\*\*Unity ID\*\*)/.test(embed.description.slice(0, identity.index))) return null;
    const [, name, oculusId, legacyId, compactId] = identity;
    const playerId = legacyId || compactId;
    if (playerId.toLowerCase() === 'unknown') return null;
    return { name, oculusId, playerId, verified };
}

function formatSubmissionIdentity({ name, oculusId }) {
    return `**${escapeMarkdown(name)}**\nOculus ID: ${escapeMarkdown(oculusId)}`;
}

module.exports = {
    REVIEW_SUBMISSION, submissionForum, readSubmission, formatSubmissionIdentity
};
