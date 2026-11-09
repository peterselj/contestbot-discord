const test = require('node:test');
const assert = require('node:assert/strict');
const { ChannelType } = require('discord.js');
const { DOODLE_BOARDERS_GUILD_ID } = require('../guilds');
const { readSubmission } = require('../submission-review');

function starter(forum = 'raw-picasso', webhookId = '1532892910549340310') {
    const embed = {
        title: 'OculusName',
        description: 'Picasso contest entry\nUser: Display Name\nOculus ID: OculusName\nUnity: `player123`\nSubmitted: 11-09-2026',
        fields: [{ name: 'Contest', value: 'nov26' }]
    };
    return {
        id: 'starter', channelId: 'starter', webhookId, embeds: [embed], attachments: { size: 1 },
        channel: {
            id: 'starter', guild: { id: DOODLE_BOARDERS_GUILD_ID }, isThread: () => true,
            parent: { name: forum, type: ChannelType.GuildForum }
        }
    };
}

test('all three existing submission webhooks are copy-only even when configured for verified review', () => {
    for (const [forum, webhookId] of [
        ['raw-submissions', '1403190677717909545'], ['raw-picasso', '1532892910549340310'], ['s2j', '1517259609159762012']
    ]) {
        const target = readSubmission(starter(forum, webhookId), { verifiedWebhookIds: new Set([webhookId]) });
        assert.equal(target.playerId, 'player123');
        assert.equal(target.verified, false);
    }
});

test('verified review requires a configured server webhook and the original forum starter', () => {
    const message = starter('s2j', 'server');
    assert.equal(readSubmission(message, { verifiedWebhookIds: new Set() }), null);
    const options = { verifiedWebhookIds: new Set(['server']) };
    assert.equal(readSubmission(message, options).verified, true);
    assert.equal(readSubmission({ ...message, id: 'reply' }, options), null);
    message.channel.parent.name = 'public-gallery';
    assert.equal(readSubmission(message, options), null);
});

test('review reads the fenced Unity ID sent by the game', () => {
    const message = starter();
    message.embeds[0].description = 'User: Display Name\nOculus ID: OculusName\n**Unity ID**\n```\nplayer123\n```\nSubmitted: 11-09-2026';
    const target = readSubmission(message, { verifiedWebhookIds: new Set() });
    assert.equal(target.playerId, 'player123');
    assert.equal(target.verified, false);
});
