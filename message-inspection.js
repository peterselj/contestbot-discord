const DISCORD_MESSAGE_LINK = /^https?:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/channels\/(\d+)\/(\d+)\/(\d+)(?:[/?#].*)?$/i;

function parseDiscordMessageLink(value) {
    const match = String(value ?? '').trim().match(DISCORD_MESSAGE_LINK);
    if (!match) {
        throw new Error('Use Copy Message Link on a Discord message and paste the complete link.');
    }

    return {
        guildId: match[1],
        channelId: match[2],
        messageId: match[3]
    };
}

function readableLength(value) {
    return typeof value === 'string' ? value.length : 0;
}

function summarizeMessageVisibility(message) {
    const embeds = Array.from(message.embeds ?? []).map((embed, index) => {
        const data = typeof embed?.toJSON === 'function' ? embed.toJSON() : embed ?? {};
        return {
            number: index + 1,
            titleLength: readableLength(data.title),
            descriptionLength: readableLength(data.description),
            fields: Array.from(data.fields ?? []).map(field => ({
                name: String(field?.name ?? '(unnamed)').slice(0, 80),
                valueLength: readableLength(field?.value)
            }))
        };
    });

    return {
        messageId: String(message.id),
        authorName: message.author?.username ?? 'unknown',
        authorId: message.author?.id ?? 'unknown',
        authorIsBot: Boolean(message.author?.bot),
        webhookId: message.webhookId ?? null,
        applicationId: message.applicationId ?? null,
        contentLength: readableLength(message.content),
        embeds
    };
}

function formatMessageInspection(summary) {
    const sourceBits = [
        `bot=${summary.authorIsBot ? 'yes' : 'no'}`,
        `webhook=${summary.webhookId ? 'yes' : 'no'}`,
        `application=${summary.applicationId ? 'yes' : 'no'}`
    ];
    const lines = [
        '✅ **ContestBot can read this message.**',
        `Author: **${summary.authorName}** (ID: \`${summary.authorId}\`)`,
        `Automated source: ${sourceBits.join(', ')}`,
        `Plain-text content: **${summary.contentLength} characters**`,
        `Embeds visible: **${summary.embeds.length}**`
    ];

    for (const embed of summary.embeds) {
        lines.push(
            `Embed ${embed.number}: title ${embed.titleLength} chars, ` +
            `description ${embed.descriptionLength} chars, ${embed.fields.length} fields`
        );
        if (embed.fields.length > 0) {
            lines.push(`Fields: ${embed.fields.map(field => `**${field.name}** (${field.valueLength} chars)`).join(', ')}`);
        }
    }

    lines.push(
        summary.embeds.some(embed => embed.fields.some(field => field.valueLength > 0))
            ? '✅ Embed field values are available for exact keyword matching.'
            : '⚠️ No non-empty embed field values were present in this message.'
    );

    return lines.join('\n').slice(0, 1900);
}

module.exports = {
    formatMessageInspection,
    parseDiscordMessageLink,
    summarizeMessageVisibility
};
