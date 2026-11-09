const test = require('node:test');
const assert = require('node:assert/strict');
const { ChannelType } = require('discord.js');
const { DOODLE_BOARDERS_GUILD_ID } = require('../guilds');
const { readSubmission, formatSubmission, markSubmissionForwarded } = require('../submission-review');

function starter(forum = 'raw-picasso', webhookId = '1532892910549340310') {
    const embed = {
        title: 'OculusName',
        description: 'Picasso contest entry\nUser: Display Name\nOculus ID: OculusName\nUnity: `player123`\nSubmitted: 11-09-2026',
        fields: [{ name: 'Contest', value: 'nov26' }],
        toJSON() { return { title: this.title, description: this.description, fields: this.fields }; }
    };
    return {
        id: 'starter', channelId: 'starter', webhookId, embeds: [embed], attachments: { size: 1 },
        channel: {
            id: 'starter', guild: { id: DOODLE_BOARDERS_GUILD_ID }, isThread: () => true,
            parent: { name: forum, type: ChannelType.GuildForum, availableTags: [{ id: 'forwarded', name: 'Forwarded' }] }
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

test('formatting keeps metadata and attachment and remains readable by review', async () => {
    const message = starter();
    await formatSubmission(message, {
        id: message.webhookId,
        editMessage: async (id, edit) => {
            assert.equal(id, message.id);
            assert.equal(edit.threadId, message.channelId);
            assert.equal(Object.hasOwn(edit, 'attachments'), false);
            assert.equal(edit.embeds[0].title, 'Display Name');
            assert.deepEqual(edit.embeds[0].fields, message.embeds[0].fields);
            assert.match(edit.embeds[0].description, /\*\*Unity ID\*\*\n```\nplayer123\n```/);
            const target = readSubmission({ ...message, embeds: edit.embeds }, { verifiedWebhookIds: new Set() });
            assert.equal(target.playerId, 'player123');
            assert.equal(target.legacy, false);
        }
    });
});

test('Forwarded appends to existing forum tags and skips replies and repeat marks', async () => {
    const message = starter();
    let tags = ['contest'];
    let edits = 0;
    message.channel.fetch = async () => ({
        appliedTags: tags,
        setAppliedTags: async next => { tags = next; edits++; }
    });
    await markSubmissionForwarded({ ...message, id: 'reply' });
    assert.equal(edits, 0);
    await markSubmissionForwarded(message);
    await markSubmissionForwarded(message);
    assert.deepEqual(tags, ['contest', 'forwarded']);
    assert.equal(edits, 1);
});
