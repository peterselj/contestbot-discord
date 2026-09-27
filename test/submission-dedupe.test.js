const assert = require('node:assert/strict');
const test = require('node:test');

const {
    ExactImageIndex,
    decodeDedupeMetadata,
    encodeDedupeMetadata,
    isDedupeSourceName,
    metadataFromMessage,
    validateKnownImageRules
} = require('../submission-dedupe');

const metadata = {
    version: 1,
    sourceGuildId: 'guild',
    sourceChannelId: 'source-channel',
    sourceChannelName: 'raw-submissions',
    sourceMessageId: 'message',
    submitterUserId: 'player'
};

test('exact index remembers only the first observation for its TTL', () => {
    const index = new ExactImageIndex({ ttlMs: 100 });
    const first = index.observe('hash', { sourceMessageId: 'one' }, 1000);
    const duplicate = index.observe('hash', { sourceMessageId: 'two' }, 1050);
    const expired = index.observe('hash', { sourceMessageId: 'three' }, 1100);

    assert.equal(first.duplicate, false);
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.first.sourceMessageId, 'one');
    assert.equal(expired.duplicate, false);
    assert.equal(expired.first.sourceMessageId, 'three');
});

test('metadata round-trips and rejects banfeed', () => {
    assert.deepEqual(decodeDedupeMetadata(encodeDedupeMetadata(metadata)), metadata);
    assert.equal(isDedupeSourceName('banfeed'), false);
    assert.equal(decodeDedupeMetadata(encodeDedupeMetadata({ ...metadata, sourceChannelName: 'banfeed' })), null);
});

test('message metadata is trusted only from ContestBot in dupes or an allowed source', () => {
    const message = {
        author: { id: 'bot' },
        channel: { parentId: 'dupes', parent: { name: 'dupes' } },
        embeds: [{ footer: { text: encodeDedupeMetadata(metadata) } }]
    };

    assert.deepEqual(metadataFromMessage(message, 'bot', 'dupes'), metadata);
    assert.equal(metadataFromMessage({ ...message, author: { id: 'player' } }, 'bot', 'dupes'), null);
    assert.equal(metadataFromMessage({ ...message, channel: { parentId: 'other', parent: { name: 'other' } } }, 'bot', 'dupes'), null);
});

test('known-image rules require versioned full hashes and safe actions', () => {
    const rules = validateKnownImageRules({
        fingerprintVersion: 'pixel-sha256:v1',
        images: [{ sha256: 'a'.repeat(64), label: 'Blank board', action: 'quarantine' }]
    }, 'pixel-sha256:v1');

    assert.deepEqual(rules.get(`pixel-sha256:v1:${'a'.repeat(64)}`), {
        label: 'Blank board',
        action: 'quarantine'
    });
    assert.throws(() => validateKnownImageRules({
        fingerprintVersion: 'pixel-sha256:v1',
        images: [{ sha256: 'short', label: 'Bad', action: 'delete' }]
    }, 'pixel-sha256:v1'));
});
