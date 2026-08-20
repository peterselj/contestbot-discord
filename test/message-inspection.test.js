const test = require('node:test');
const assert = require('node:assert/strict');
const {
    formatMessageInspection,
    parseDiscordMessageLink,
    summarizeMessageVisibility
} = require('../message-inspection');

test('parseDiscordMessageLink extracts guild, channel, and message IDs', () => {
    assert.deepEqual(
        parseDiscordMessageLink('https://discord.com/channels/111/222/333'),
        { guildId: '111', channelId: '222', messageId: '333' }
    );
});

test('parseDiscordMessageLink rejects non-message URLs', () => {
    assert.throws(
        () => parseDiscordMessageLink('https://discord.com/channels/111/222'),
        /Copy Message Link/
    );
});

test('summarizeMessageVisibility exposes structure without field values', () => {
    const summary = summarizeMessageVisibility({
        id: '333',
        content: '',
        author: { id: '444', username: 'Unity', bot: true },
        webhookId: '555',
        applicationId: '666',
        embeds: [{
            title: '[Exception]',
            description: null,
            fields: [
                { name: 'Message', value: 'Secret exception details' },
                { name: 'Version', value: '0.422' }
            ]
        }]
    });

    assert.equal(summary.contentLength, 0);
    assert.equal(summary.embeds[0].fields[0].name, 'Message');
    assert.equal(summary.embeds[0].fields[0].valueLength, 24);
    assert.equal(JSON.stringify(summary).includes('Secret exception details'), false);
});

test('formatMessageInspection confirms readable embed fields', () => {
    const output = formatMessageInspection({
        authorName: 'Unity',
        authorId: '444',
        authorIsBot: true,
        webhookId: '555',
        applicationId: null,
        contentLength: 0,
        embeds: [{
            number: 1,
            titleLength: 11,
            descriptionLength: 0,
            fields: [{ name: 'Message', valueLength: 24 }]
        }]
    });

    assert.match(output, /ContestBot can read this message/);
    assert.match(output, /Message.*24 chars/);
    assert.match(output, /available for exact keyword matching/);
});
