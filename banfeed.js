const { MODERATION_CHANNEL_ID } = require('./moderation');
const { DOODLE_BOARDERS_GUILD_ID } = require('./guilds');

const REVIEW_BAN = 'Review ban';
const DETAILS_PREFIX = 'Banfeed case details';
const NO_MENTIONS = { parse: [] };

function trustedBanfeedMessage(message, webhookId) {
    return Boolean(webhookId && message.webhookId === webhookId &&
        message.guildId === DOODLE_BOARDERS_GUILD_ID && message.channelId === MODERATION_CHANNEL_ID);
}

function readLegacyCase(message) {
    const [embed] = message.embeds;
    if (message.embeds.length !== 1 || !/^Player timeout (started|extended)$/.test(embed.title)) return null;
    const fields = new Map(embed.fields.map(field => [field.name, field.value]));
    const player = /^(.*?)\r?\nOculus: `([^`\r\n]+)`\r?\nUnity: `([a-zA-Z0-9_-]{1,128})`$/.exec(fields.get('Player') || '');
    const caseId = /^`([a-f0-9]{32})`$/i.exec(fields.get('Case') || '')?.[1];
    const environment = /^`(dev|production)`$/.exec(fields.get('Environment') || '')?.[1];
    if (!player || !caseId || !environment) return null;
    const [, name, oculusId, playerId] = player;
    return { embed, fields, name, oculusId, playerId, caseId, environment };
}

function discordExpiry(value) {
    const time = Date.parse(value);
    return Number.isFinite(time) ? `<t:${Math.floor(time / 1000)}:f>` : value || 'None';
}

async function formatBanfeedMessage(message, webhook) {
    if (!trustedBanfeedMessage(message, webhook.id)) return;
    const incident = readLegacyCase(message);
    if (!incident) {
        const [embed] = message.embeds;
        if (message.embeds.length === 1 && embed.title === 'Board evidence' &&
            /^Case `[a-f0-9]{32}`/i.test(embed.description || '') && message.attachments.size > 0) {
            await webhook.editMessage(message.id, { embeds: [], allowedMentions: NO_MENTIONS });
        }
        return;
    }

    const { embed, fields, name, oculusId, playerId, caseId, environment } = incident;
    const thread = await message.startThread({ name: 'Case details' });
    const details = await thread.send({
        content: `${DETAILS_PREFIX}\nCase \`${caseId}\` · Environment \`${environment}\`\nUnity \`${playerId}\``,
        embeds: [{ fields: ['Source', 'Reporters', 'Players in room']
            .filter(label => fields.has(label))
            .map(label => ({ name: label, value: fields.get(label) })) }],
        allowedMentions: NO_MENTIONS
    });
    await webhook.editMessage(message.id, {
        content: `**Unity ID**\n\`\`\`\n${playerId}\n\`\`\``,
        embeds: [{
            title: name,
            url: details.url,
            color: embed.color,
            fields: [
                { name: 'Oculus ID', value: `\`${oculusId}\`` },
                { name: 'Category', value: fields.get('Category') || 'Unknown', inline: true },
                { name: 'Recent incidents', value: fields.get('Recent incidents') || 'Unknown', inline: true },
                { name: 'Previous expiry', value: discordExpiry(fields.get('Previous expiry')), inline: true },
                { name: 'New expiry', value: discordExpiry(fields.get('New expiry')), inline: true }
            ],
            footer: { text: 'Message menu → Apps → Review ban' }
        }],
        allowedMentions: NO_MENTIONS
    });
}

async function resolveBanfeedCase(message, webhookId, botId) {
    if (!trustedBanfeedMessage(message, webhookId)) return null;
    const legacy = readLegacyCase(message);
    if (legacy) return legacy;

    const playerId = /^\*\*Unity ID\*\*\n```\n([a-zA-Z0-9_-]{1,128})\n```$/.exec(message.content)?.[1];
    if (!playerId) return null;
    // A thread started from a message has the same ID as the parent message.
    const detailsUrl = message.embeds[0]?.url;
    const prefix = `https://discord.com/channels/${message.guildId}/${message.id}/`;
    if (!detailsUrl?.startsWith(prefix)) return null;
    const detailsId = detailsUrl.slice(prefix.length);
    if (!/^\d{17,20}$/.test(detailsId)) return null;
    const thread = await message.guild.channels.fetch(message.id);
    if (!thread?.isThread() || thread.parentId !== message.channelId) return null;
    const note = await thread.messages.fetch(detailsId);
    if (note.author.id !== botId || note.webhookId) return null;
    const match = /^Banfeed case details\nCase `([a-f0-9]{32})` · Environment `(dev|production)`\nUnity `([a-zA-Z0-9_-]{1,128})`$/.exec(note.content);
    if (!match || match[3] !== playerId) return null;
    return { playerId, caseId: match[1], environment: match[2], name: message.embeds[0].title };
}

module.exports = { REVIEW_BAN, discordExpiry, formatBanfeedMessage, resolveBanfeedCase };
