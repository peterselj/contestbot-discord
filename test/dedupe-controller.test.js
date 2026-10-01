const assert = require('node:assert/strict');
const test = require('node:test');
const { ChannelType } = require('discord.js');
const {
    DedupeController,
    PROCESSED_EVENT_TTL_MS,
    channelSourceContext
} = require('../dedupe-controller');
const { decodeDedupeMetadata, encodeDedupeMetadata } = require('../submission-dedupe');

function makeController(overrides = {}) {
    const forum = overrides.forum ?? {
        type: ChannelType.GuildForum,
        guild: { id: 'guild-1' },
        availableTags: [],
        threads: { create: async () => ({ id: 'dupe-thread-1' }) }
    };
    return new DedupeController({
        client: overrides.client ?? {
            user: { id: 'bot-1' },
            channels: { fetch: async () => forum }
        },
        guildId: 'guild-1',
        getAdminUserIds: overrides.getAdminUserIds ?? (() => []),
        downloadAttachment: overrides.downloadAttachment ?? (async () => ({}))
    });
}

function sourceMessage(overrides = {}) {
    let deleteCalls = 0;
    const channel = {
        id: 'source-thread-1',
        name: 'Drawing title',
        parent: { id: 'raw-1', name: 'raw-submissions', availableTags: [] },
        appliedTags: [],
        isThread: () => true,
        delete: async () => { deleteCalls += 1; }
    };
    return {
        id: 'message-1',
        guild: { id: 'guild-1' },
        channel,
        author: { id: 'player-1', toString: () => '<@player-1>' },
        content: 'original caption',
        createdAt: new Date('2026-09-27T12:00:00Z'),
        get deleteCalls() { return deleteCalls; },
        ...overrides
    };
}

test('only the three approved feeds produce dedupe source context', () => {
    assert.equal(channelSourceContext(sourceMessage()).sourceChannelName, 'raw-submissions');
    const blocked = sourceMessage();
    blocked.channel.parent.name = 'banfeed';
    assert.equal(channelSourceContext(blocked), null);
});

test('a failed quarantine copy never deletes the source', async () => {
    const message = sourceMessage();
    const controller = makeController({
        forum: {
            type: ChannelType.GuildForum,
            guild: { id: 'guild-1' },
            availableTags: [],
            threads: { create: async () => { throw new Error('Discord unavailable'); } }
        }
    });

    await assert.rejects(
        controller.quarantine(
            message,
            channelSourceContext(message),
            { buffer: Buffer.from('image'), attachment: { name: 'drawing.png' } },
            { fingerprint: 'pixel-sha256:v1:abc' },
            { first: { sourceUrl: 'https://discord.test/first', submitterLabel: '<@first>' } }
        ),
        /Discord unavailable/
    );
    assert.equal(message.deleteCalls, 0);
});

test('a successful quarantine copy deletes the source exactly once', async () => {
    const message = sourceMessage();
    const controller = makeController();

    await controller.quarantine(
        message,
        channelSourceContext(message),
        { buffer: Buffer.from('image'), attachment: { name: 'drawing.png' } },
        { fingerprint: 'pixel-sha256:v1:abc' },
        { first: { sourceUrl: 'https://discord.test/first', submitterLabel: '<@first>' } }
    );
    assert.equal(message.deleteCalls, 1);
});

test('processed Discord event keys expire with the dedupe window', () => {
    const controller = makeController();
    controller.processedSubmissionIds.set('old', 1_000);
    controller.processedSubmissionIds.set('recent', 1_000 + PROCESSED_EVENT_TTL_MS);

    assert.equal(controller.wasProcessed('old', 1_001 + PROCESSED_EVENT_TTL_MS), false);
    assert.equal(controller.wasProcessed('recent', 1_001 + PROCESSED_EVENT_TTL_MS), true);
    assert.equal(controller.processedSubmissionIds.has('old'), false);
});

test('restore accepts Discord emoji names with or without variation selector', async () => {
    const controller = makeController();
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args);
    const message = {
        id: 'quarantine-message-1',
        channel: { parentId: controller.dupesChannelId },
        guild: { members: { fetch: async () => null } }
    };

    try {
        assert.equal(await controller.handleRestoreReaction({ emoji: { name: '↩' }, message }, { id: 'viewer' }), true);
        assert.equal(await controller.handleRestoreReaction({ emoji: { name: '↩️' }, message }, { id: 'viewer' }), true);
        assert.equal(warnings.length, 2);
    } finally {
        console.warn = originalWarn;
    }
});

test('authorized restore recreates the source before archiving the quarantine thread', async () => {
    const events = [];
    let restorePayload;
    const sourceForum = {
        id: 'raw-1',
        name: 'raw-submissions',
        type: ChannelType.GuildForum,
        guild: { id: 'guild-1' },
        availableTags: [{ id: 'art-tag', name: 'art' }],
        threads: {
            create: async payload => {
                events.push('source-created');
                restorePayload = payload;
                return { id: 'restored-thread-1' };
            }
        }
    };
    const controller = makeController({
        getAdminUserIds: () => ['operator-1'],
        client: {
            user: { id: 'bot-1' },
            channels: { fetch: async id => id === 'raw-1' ? sourceForum : null }
        },
        downloadAttachment: async () => ({
            buffer: Buffer.from('image'),
            attachment: { name: 'drawing.png' }
        })
    });
    const metadata = {
        version: 1,
        state: 'quarantined',
        sourceChannelId: 'raw-1',
        sourceChannelName: 'raw-submissions',
        sourceMessageId: 'original-message-1',
        sourceTitle: 'Original drawing',
        sourceAppliedTagNames: ['art'],
        submitterUserId: 'player-1',
        submitterLabel: '<@player-1>',
        submittedAt: '2026-09-27T12:00:00.000Z',
        fingerprint: 'pixel-sha256:v1:abc'
    };
    const quarantineThread = {
        parentId: controller.dupesChannelId,
        parent: { availableTags: [{ id: 'restored-tag', name: 'restored' }] },
        appliedTags: ['exact-tag'],
        setAppliedTags: async tags => {
            events.push('quarantine-tagged');
            assert.deepEqual(tags, ['exact-tag', 'restored-tag']);
        },
        setArchived: async value => {
            events.push('quarantine-archived');
            assert.equal(value, true);
        }
    };
    const message = {
        id: 'quarantine-message-1',
        author: { id: 'bot-1' },
        guild: { members: { fetch: async () => null } },
        channel: quarantineThread,
        embeds: [{
            description: 'original caption',
            footer: { text: encodeDedupeMetadata(metadata) }
        }]
    };

    assert.equal(await controller.handleRestoreReaction(
        { emoji: { name: '↩' }, message },
        { id: 'operator-1', tag: 'operator' }
    ), true);

    assert.deepEqual(events, ['source-created', 'quarantine-tagged', 'quarantine-archived']);
    assert.equal(restorePayload.name, 'Original drawing');
    assert.equal(restorePayload.message.content, 'original caption');
    assert.deepEqual(restorePayload.appliedTags, ['art-tag']);
    const restoredMetadata = decodeDedupeMetadata(restorePayload.message.embeds[0].footer.text);
    assert.equal(restoredMetadata.submitterUserId, 'player-1');
    assert.equal(restoredMetadata.state, 'restored');
});
