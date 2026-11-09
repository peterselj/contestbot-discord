const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveBanfeedCase } = require('../banfeed');
const { DOODLE_BOARDERS_GUILD_ID } = require('../guilds');
const { MODERATION_CHANNEL_ID, UnityModerationClient } = require('../moderation');

const caseId = '8a150324f8db8987ea3eda45716619ed';
const webhookId = 'trusted-webhook';
const botId = 'contest-bot';
const ids = { guildId: DOODLE_BOARDERS_GUILD_ID, channelId: MODERATION_CHANNEL_ID, webhookId };
const legacy = {
    ...ids,
    embeds: [{
        title: 'Player timeout started',
        fields: Object.entries({
            Case: `\`${caseId}\``, Environment: '`production`', Player: 'Asher\nOculus: `Asher`\nUnity: `unityID1`',
            'New expiry': '2026-11-12T03:10:46.4304403Z'
        }).map(([name, value]) => ({ name, value }))
    }]
};

test('review reads the posted expiry and case from old and new webhook payloads', async () => {
    const compact = {
        ...ids,
        content: '**Unity ID**\n```\nunityID1\n```',
        embeds: [{ title: 'Asher', fields: [
            { name: 'New expiry', value: '<t:1794453046:f>' },
            { name: 'Case details', value: `||Case \`${caseId}\` · Environment \`production\`||` }
        ] }]
    };
    for (const message of [legacy, compact]) {
        const target = await resolveBanfeedCase(message, webhookId, botId);
        assert.deepEqual(target, {
            playerId: 'unityID1', caseId, environment: 'production', name: 'Asher',
            postedExpiry: message.embeds[0].fields.find(field => field.name === 'New expiry').value
        });
        assert.equal(await resolveBanfeedCase({ ...message, webhookId: 'lookalike' }, webhookId, botId), null);
    }
});

test('the older thread layout still resolves only from a bot-authored note', async () => {
    const id = '123456789123456789';
    const noteId = '987654321987654321';
    const note = { author: { id: botId }, content: `Banfeed case details\nCase \`${caseId}\` · Environment \`production\`\nUnity \`unityID1\`` };
    const thread = {
        isThread: () => true, parentId: ids.channelId,
        messages: { fetch: async requestedId => {
            assert.equal(requestedId, noteId);
            return note;
        } }
    };
    const message = {
        ...ids, id, content: '**Unity ID**\n```\nunityID1\n```',
        embeds: [{ title: 'Asher', url: `https://discord.com/channels/${ids.guildId}/${id}/${noteId}`,
            fields: [{ name: 'New expiry', value: '<t:1794453046:f>' }] }],
        guild: { channels: { fetch: async () => thread } }
    };
    assert.equal((await resolveBanfeedCase(message, webhookId, botId)).caseId, caseId);
    note.author.id = 'lookalike';
    assert.equal(await resolveBanfeedCase(message, webhookId, botId), null);
});

test('confirmed reviews check live state and stop before writing if already permanently banned', async () => {
    const client = new UnityModerationClient({ environment: 'dev', keyId: 'key', secret: 'secret' });
    client.readSnapshot = async () => ({ state: { permaBan: true } });
    client.writeKey = async () => assert.fail('already banned player reached Cloud Save write');
    for (const commandName of ['ban-extend', 'ban-permanent']) {
        await assert.rejects(client.applyCommand({
            commandName, playerId: 'unityID1', days: 30, reason: 'Test review', fromReview: true
        }), /already has a permanent ban/);
    }
});
