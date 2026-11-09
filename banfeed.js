const { MODERATION_CHANNEL_ID } = require('./moderation');
const { DOODLE_BOARDERS_GUILD_ID } = require('./guilds');

const REVIEW_BAN = 'Review ban';

function discordExpiry(value) {
    const time = Date.parse(value);
    return Number.isFinite(time) ? `<t:${Math.floor(time / 1000)}:f>` : value || 'None';
}

async function resolveBanfeedCase(message, webhookId, botId) {
    if (!webhookId || message.webhookId !== webhookId || message.guildId !== DOODLE_BOARDERS_GUILD_ID ||
        message.channelId !== MODERATION_CHANNEL_ID || message.embeds.length !== 1) return null;

    const [embed] = message.embeds;
    const fields = new Map(embed.fields.map(field => [field.name, field.value]));
    const postedExpiry = fields.get('New expiry');
    if (/^Player timeout (started|extended)$/.test(embed.title)) {
        const player = /^(.*?)\r?\nOculus: `[^`\r\n]+`\r?\nUnity: `([a-zA-Z0-9_-]{1,128})`$/.exec(fields.get('Player') || '');
        const caseId = /^`([a-fA-F0-9]{32})`$/.exec(fields.get('Case') || '')?.[1];
        const environment = /^`(dev|production)`$/.exec(fields.get('Environment') || '')?.[1];
        if (!player || !caseId || !environment) return null;
        return { playerId: player[2], caseId, environment, name: player[1], postedExpiry };
    }

    const playerId = /^\*\*Unity ID\*\*\n```\n([a-zA-Z0-9_-]{1,128})\n```$/.exec(message.content)?.[1];
    if (!playerId || !postedExpiry) return null;
    const metadata = /^\|\|Case `([a-fA-F0-9]{32})` · Environment `(dev|production)`\|\|$/.exec(fields.get('Case details') || '');
    if (metadata) return { playerId, caseId: metadata[1], environment: metadata[2], name: embed.title, postedExpiry };

    // Read the attached note only for older posts formatted by ContestBot.
    const prefix = `https://discord.com/channels/${message.guildId}/${message.id}/`;
    if (!embed.url?.startsWith(prefix)) return null;
    const detailsId = embed.url.slice(prefix.length);
    if (!/^\d{17,20}$/.test(detailsId)) return null;
    const thread = await message.guild.channels.fetch(message.id);
    if (!thread?.isThread() || thread.parentId !== message.channelId) return null;
    const note = await thread.messages.fetch(detailsId);
    if (note.author.id !== botId || note.webhookId) return null;
    const match = /^Banfeed case details\nCase `([a-fA-F0-9]{32})` · Environment `(dev|production)`\nUnity `([a-zA-Z0-9_-]{1,128})`$/.exec(note.content);
    if (!match || match[3] !== playerId) return null;
    return { playerId, caseId: match[1], environment: match[2], name: embed.title, postedExpiry };
}

module.exports = { REVIEW_BAN, discordExpiry, resolveBanfeedCase };
