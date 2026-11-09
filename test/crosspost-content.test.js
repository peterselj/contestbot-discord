const assert = require('node:assert/strict');
const test = require('node:test');
const { crossPostContent, submissionPlayerName } = require('../crosspost-content');
const { DedupeController, submissionAttribution } = require('../dedupe-controller');
const { encodeDedupeMetadata } = require('../submission-dedupe');

function s2jMessage(overrides = {}) {
    return {
        id: 'source-message',
        guild: { id: 'guild' },
        author: { id: 's2jbot', bot: true, toString: () => '<@s2jbot>' },
        content: '',
        channel: { name: 'ONYX844354', isThread: () => true },
        embeds: [{
            title: 'Send to Josh',
            description: 'User: leo444\nOculus ID: ONYX844354\nUnity: ZF9TT1jSGkmwpylvxpHdeEMVIDxk\nSubmitted: 11-02-2026'
        }],
        ...overrides
    };
}

test('S2J caption includes User and Oculus ID without exposing the Unity ID', () => {
    const message = s2jMessage();
    assert.equal(submissionPlayerName(message), 'leo444');
    assert.equal(crossPostContent(message, { userId: 's2jbot' }),
        'Submitted by **<@s2jbot>** on behalf of **leo444** (ONYX844354)');
});

test('requested display format bolds the bot and display name, followed by the Oculus ID', () => {
    const message = s2jMessage({ embeds: [{
        description: 'User: Daisy Malcom\nOculus ID: Brayleze145\nUnity: private-player-id'
    }] });
    assert.equal(crossPostContent(message, { userId: 's2jbot' }),
        'Submitted by **<@s2jbot>** on behalf of **Daisy Malcom** (Brayleze145)');
});

test('separate embed fields keep both identities and escape account formatting', () => {
    const message = s2jMessage({ embeds: [{ fields: [
        { name: 'Oculus ID', value: '@everyone_[link](https://example.com)' },
        { name: 'User', value: 'Daisy Malcom' }
    ] }] });
    const caption = crossPostContent(message, { userId: 's2jbot' });
    assert.ok(caption.includes('**Daisy Malcom** ('));
    assert.ok(!caption.includes('@everyone'));
    assert.ok(caption.includes('\\_'));
    assert.ok(caption.includes('\\['));
});

test('missing User or Oculus ID produces a complete caption without empty parentheses', () => {
    for (const description of ['User: Daisy Malcom', 'Oculus ID: Daisy Malcom']) {
        assert.equal(crossPostContent(s2jMessage({ embeds: [{ description }] }), { userId: 's2jbot' }),
            'Submitted by **<@s2jbot>** on behalf of **Daisy Malcom**');
    }
});

test('older metadata with only a player name does not invent an Oculus ID', () => {
    assert.equal(crossPostContent(s2jMessage(), {
        userId: 's2jbot', metadata: { playerName: 'Daisy Malcom', submitterIsBot: true }
    }), 'Submitted by **<@s2jbot>** on behalf of **Daisy Malcom**');
});

test('labelled fields and markdown text are supported, with User preferred across sources', () => {
    assert.equal(submissionPlayerName(s2jMessage({
        content: '**User:** `leo444`',
        embeds: [{ fields: [{ name: 'Oculus ID', value: 'ONYX844354' }] }]
    })), 'leo444');
    assert.equal(submissionPlayerName(s2jMessage({
        embeds: [{ fields: [{ name: 'Username', value: 'C00lkidd3885' }] }]
    })), 'C00lkidd3885');
});

test('missing names retain source title context, never the private submission body', () => {
    const message = s2jMessage({ embeds: [], content: 'Unity: private-player-id\nSubmitted: 11-02-2026' });
    assert.equal(crossPostContent(message, { userId: 's2jbot' }),
        'Submitted by **<@s2jbot>**\nOriginal post: **ONYX844354**');
    message.channel = { name: 's2j', isThread: () => false };
    assert.equal(crossPostContent(message, { userId: 's2jbot' }), 'Submitted by **<@s2jbot>**');
});

test('direct human submissions retain the Discord submitter caption', () => {
    const message = s2jMessage({ author: { id: 'human', bot: false } });
    assert.equal(crossPostContent(message, { userId: 'human' }), 'Submitted by <@human>');
});

test('player names cannot inject Discord mentions or markdown links into captions', () => {
    const message = s2jMessage({ content: 'User: @everyone_[click](https://example.com)', embeds: [] });
    const caption = crossPostContent(message, { userId: 's2jbot' });
    assert.ok(!caption.includes('@everyone'));
    assert.ok(caption.includes('\\_'));
    assert.ok(caption.includes('\\['));
    assert.equal(submissionPlayerName(s2jMessage({ content: 'User: <@12345>', embeds: [] })), null);
});

test('quarantine metadata keeps the extracted player and original bot attribution for restore', () => {
    const controller = new DedupeController({ client: { user: { id: 'contestbot' } }, guildId: 'guild' });
    const metadata = controller.createMetadata(s2jMessage(), {
        sourceChannelId: 'source-forum', sourceChannelName: 's2j',
        sourceThreadId: 'source-thread', sourceTitle: 'ONYX844354'
    }, 'fingerprint');
    assert.equal(metadata.playerName, 'leo444');
    assert.equal(metadata.oculusId, 'ONYX844354');
    assert.equal(metadata.submitterIsBot, true);
    const restored = s2jMessage({
        author: { id: 'contestbot', bot: true },
        channel: { name: 'Quarantine title', parentId: 'dupes', parent: { name: 'dupes' } },
        embeds: [{ footer: { text: encodeDedupeMetadata(metadata) } }]
    });
    assert.equal(crossPostContent(restored, submissionAttribution(restored, 'contestbot', 'dupes')),
        'Submitted by **<@s2jbot>** on behalf of **leo444** (ONYX844354)');
});

test('older quarantine metadata uses the stored source title rather than the quarantine title', () => {
    const message = s2jMessage();
    assert.equal(crossPostContent(message, {
        userId: 's2jbot', metadata: { sourceThreadId: 'original-thread', sourceTitle: 'C00lkidd3885' }
    }), 'Submitted by **<@s2jbot>**\nOriginal post: **C00lkidd3885**');
});
