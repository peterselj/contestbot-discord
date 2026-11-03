const { escapeMarkdown } = require('discord.js');

const PLAYER_LABELS = ['user', 'player name', 'player username', 'username', 'player', 'oculus username', 'oculus name', 'oculus id'];

function cleanLabel(value) {
    return String(value ?? '').replace(/[*_`]/g, '').replace(/:$/, '').trim();
}

function cleanName(value) {
    const name = String(value ?? '').replace(/^[\s*`]+|[\s*`]+$/g, '');
    if (!name || name.length > 100 || /[\r\n<>]/.test(name)) return null;
    return name;
}

// Read explicitly labelled names, never an arbitrary ID or the whole submission body.
function submissionIdentity(message) {
    const candidates = [];
    for (const embed of message.embeds ?? []) {
        for (const field of embed.fields ?? []) {
            candidates.push([cleanLabel(field.name).toLowerCase(), cleanName(field.value)]);
        }
    }
    const textSources = [message.content, ...(message.embeds ?? []).map(embed => embed.description)];
    for (const text of textSources) {
        for (const line of String(text ?? '').split(/\r?\n/)) {
            const separator = line.indexOf(':');
            if (separator < 0) continue;
            candidates.push([
                cleanLabel(line.slice(0, separator)).toLowerCase(),
                cleanName(line.slice(separator + 1))
            ]);
        }
    }
    const findName = labels => {
        for (const label of labels) {
            const candidate = candidates.find(([key, name]) => key === label && name);
            if (candidate) return candidate[1];
        }
        return null;
    };
    return {
        playerName: findName(PLAYER_LABELS),
        oculusId: findName(['oculus id', 'oculus username', 'oculus name'])
    };
}

function submissionPlayerName(message) {
    return submissionIdentity(message).playerName;
}

function visibleText(value) {
    return escapeMarkdown(String(value).replace(/[\r\n\t]+/g, ' ').slice(0, 100), { maskedLink: true })
        .replace(/@/g, '@\u200b').replace(/</g, '‹').replace(/>/g, '›');
}

function crossPostContent(message, attribution) {
    const originalCaption = `Submitted by <@${attribution.userId}>`;
    const metadata = attribution.metadata;
    const automated = metadata ? metadata.submitterIsBot : (message.author.bot || Boolean(message.webhookId));
    // Old quarantine records lack the bot flag; their original title still carries context.
    if (!automated && !(metadata && metadata.submitterIsBot === undefined)) return originalCaption;
    const caption = `Submitted by **<@${attribution.userId}>**`;

    const identity = metadata || submissionIdentity(message);
    const { playerName, oculusId } = identity;
    if (playerName) {
        const account = oculusId && oculusId.toLowerCase() !== playerName.toLowerCase()
            ? ` (${visibleText(oculusId)})`
            : '';
        return `${caption} on behalf of **${visibleText(playerName)}**${account}`;
    }

    // Preserve the source title without guessing which part of an unknown format is a name.
    const title = metadata
        ? (metadata.sourceThreadId ? metadata.sourceTitle : null)
        : (message.channel?.isThread?.() ? message.channel.name : null);
    return title ? `${caption}\nOriginal post: **${visibleText(title)}**` : caption;
}

module.exports = { crossPostContent, submissionIdentity, submissionPlayerName };
