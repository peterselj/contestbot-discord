const test = require('node:test');
const assert = require('node:assert/strict');
const { formatBanfeedMessage, resolveBanfeedCase } = require('../banfeed');
const { DOODLE_BOARDERS_GUILD_ID } = require('../guilds');
const { MODERATION_CHANNEL_ID, UnityModerationClient } = require('../moderation');

const caseId = '8a150324f8db8987ea3eda45716619ed';
const webhookId = 'trusted-webhook';
const botId = 'contest-bot';
const ids = { guildId: DOODLE_BOARDERS_GUILD_ID, channelId: MODERATION_CHANNEL_ID, webhookId };
const legacy = {
    ...ids,
    id: '123456789123456789',
    embeds: [{
        title: 'Player timeout started',
        fields: Object.entries({
            Case: `\`${caseId}\``, Environment: '`production`', Player: 'Asher\nOculus: `Asher`\nUnity: `unityID1`',
            Category: 'Ruining the board', 'Recent incidents': '2', 'Previous expiry': 'None / expired',
            'New expiry': '2026-11-12T03:10:46.4304403Z', Reporters: 'Reporter', 'Players in room': 'Room roster'
        }).map(([name, value]) => ({ name, value }))
    }]
};

test('compaction archives details before editing and a compact post resolves to the same case', async () => {
    const noteId = '987654321987654321';
    const url = `https://discord.com/channels/${ids.guildId}/${legacy.id}/${noteId}`;
    let note;
    let edit;
    const thread = {
        send: async options => {
            note = { ...options, author: { id: botId } };
            return { url };
        },
        isThread: () => true,
        parentId: ids.channelId,
        messages: { fetch: async id => {
            assert.equal(id, noteId);
            return note;
        } }
    };
    await formatBanfeedMessage({ ...legacy, startThread: async () => thread }, {
        id: webhookId,
        editMessage: async (id, options) => {
            assert.equal(id, legacy.id);
            assert.ok(note);
            edit = options;
        }
    });
    assert.equal(edit.embeds[0].title, 'Asher');
    assert.match(edit.content, /```\nunityID1\n```/);
    assert.match(edit.embeds[0].fields.at(-1).value, /^<t:\d+:f>$/);
    assert.deepEqual(note.embeds[0].fields.map(field => field.name), ['Reporters', 'Players in room']);
    const compact = { ...legacy, ...edit, guild: { channels: { fetch: async () => thread } } };
    assert.deepEqual(await resolveBanfeedCase(compact, webhookId, botId), {
        playerId: 'unityID1', caseId, environment: 'production', name: 'Asher'
    });
    assert.equal(await resolveBanfeedCase({ ...compact, webhookId: 'lookalike' }, webhookId, botId), null);
    note.author.id = 'lookalike';
    assert.equal(await resolveBanfeedCase(compact, webhookId, botId), null);
});

test('failed thread archive leaves original post intact and available for review', async () => {
    await assert.rejects(formatBanfeedMessage({ ...legacy, startThread: async () => {
        throw new Error('no thread permission');
    } }, { id: webhookId, editMessage: () => assert.fail('edited before archiving') }), /no thread permission/);
    assert.equal((await resolveBanfeedCase(legacy, webhookId, botId)).playerId, 'unityID1');
});

test('evidence edit removes the caption while retaining the existing attachment', async () => {
    const evidence = {
        ...ids, id: 'evidence', attachments: new Map([['image', {}]]),
        embeds: [{ title: 'Board evidence', description: `Case \`${caseId}\` · captured before session removal` }]
    };
    await formatBanfeedMessage(evidence, { id: webhookId, editMessage: async (id, options) => {
        assert.equal(id, 'evidence');
        assert.deepEqual(options.embeds, []);
        assert.equal(Object.hasOwn(options, 'attachments'), false);
    } });
});

test('confirming a stale review stops before a Cloud Save write', async () => {
    const client = new UnityModerationClient({ environment: 'dev', keyId: 'key', secret: 'secret' });
    client.readSnapshot = async () => ({ state: { tempBanUntilV2: '2026-12-12T00:00:00Z', permaBan: false } });
    client.writeKey = async () => assert.fail('stale review reached Cloud Save');
    await assert.rejects(client.applyCommand({
        commandName: 'ban-extend', playerId: 'unityID1', days: 30, reason: 'Test review',
        expectedState: { tempBanUntilV2: '2026-11-12T00:00:00Z', permaBan: false }
    }), /ban changed/);
});
