const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');

const {
    UnityGallerySafetyRegistryClient,
    authorizeGallerySafetyCommand,
    buildManifest,
    computeCanonicalDigest,
    createEmptyRegistry,
    decodeCanonicalPng
} = require('../gallery-upload-safety');
const { KNOWN_BAD_INBOX_CHANNEL_ID } = require('../gallery-safety-channels');
const { DOODLE_BOARDERS_GUILD_ID, DOODLE_BOARD_DEVS_GUILD_ID } = require('../guilds');
const { MODERATION_ROLE_ID } = require('../moderation');

const PETER_ID = '213304642925363202';
const FIXTURE_DIGEST = '299bcb67d704185ad5e0f379079fde1e95a86d0d395d2d38d635cff73dba21f0';
const FIXTURE_RGBA = Buffer.from([
    255, 0, 0, 255,
    0, 255, 0, 255,
    0, 0, 255, 255,
    255, 255, 255, 0
]);

function jsonResponse(payload, status = 200) {
    return new Response(JSON.stringify(payload), {
        status,
        headers: { 'Content-Type': 'application/json' }
    });
}

function registryItem(registry, writeLock = 'lock-1') {
    return {
        results: [{ key: 'registry', value: registry, writeLock }]
    };
}

test('canonical digest matches the benign Unity RGBA fixture', () => {
    assert.equal(computeCanonicalDigest(2, 2, FIXTURE_RGBA), FIXTURE_DIGEST);
});

test('canonical digest rejects a mismatched pixel payload', () => {
    assert.throws(
        () => computeCanonicalDigest(2, 2, Buffer.alloc(4)),
        /RGBA byte count/
    );
});

test('PNG decoding produces the same top-to-bottom RGBA digest as Unity', async () => {
    const png = await sharp(FIXTURE_RGBA, {
        raw: { width: 2, height: 2, channels: 4 }
    }).png().toBuffer();

    const decoded = await decodeCanonicalPng(png, {
        expectedWidth: 2,
        expectedHeight: 2
    });

    assert.equal(decoded.width, 2);
    assert.equal(decoded.height, 2);
    assert.deepEqual(decoded.rgba, FIXTURE_RGBA);
    assert.equal(decoded.digest, FIXTURE_DIGEST);
});

test('default decoder accepts the full-size saved gallery PNG without changing its pixels', async () => {
    const png = await sharp({ create: {
        width: 4096, height: 2048, channels: 4,
        background: { r: 12, g: 34, b: 56, alpha: 1 }
    } }).png().toBuffer();
    const decoded = await decodeCanonicalPng(png);
    assert.equal(decoded.width, 4096);
    assert.equal(decoded.height, 2048);
    assert.equal(decoded.rgba.length, 4096 * 2048 * 4);
    assert.deepEqual([...decoded.rgba.subarray(0, 4)], [12, 34, 56, 255]);
    assert.equal(decoded.digest, computeCanonicalDigest(4096, 2048, decoded.rgba));
});

test('default decoder rejects the live canvas dimensions and oversized PNGs', async () => {
    for (const [width, height] of [[4098, 2045], [4097, 2048]]) {
        const png = await sharp({ create: {
            width, height, channels: 4, background: '#ffffff'
        } }).png().toBuffer();
        await assert.rejects(decodeCanonicalPng(png), /Expected a 4096x2048|pixel limit/);
    }
});

test('known-bad controls require the configured inbox plus an owner identity or role', () => {
    assert.equal(authorizeGallerySafetyCommand({
        guildId: DOODLE_BOARDERS_GUILD_ID,
        channelId: KNOWN_BAD_INBOX_CHANNEL_ID,
        userId: PETER_ID,
        roleIds: []
    }).allowed, true);
    assert.equal(authorizeGallerySafetyCommand({
        guildId: DOODLE_BOARDERS_GUILD_ID,
        channelId: 'known-bad-proposal-thread',
        parentChannelId: KNOWN_BAD_INBOX_CHANNEL_ID,
        userId: PETER_ID,
        roleIds: []
    }).allowed, true);
    assert.equal(authorizeGallerySafetyCommand({
        guildId: DOODLE_BOARDERS_GUILD_ID,
        channelId: KNOWN_BAD_INBOX_CHANNEL_ID,
        userId: 'strictly-via-role',
        roleIds: [MODERATION_ROLE_ID]
    }).allowed, true);
    assert.equal(authorizeGallerySafetyCommand({
        guildId: DOODLE_BOARDERS_GUILD_ID,
        channelId: 'same-name-wrong-id',
        userId: PETER_ID,
        roleIds: []
    }).allowed, false);
    assert.equal(authorizeGallerySafetyCommand({
        guildId: DOODLE_BOARD_DEVS_GUILD_ID,
        channelId: KNOWN_BAD_INBOX_CHANNEL_ID,
        userId: PETER_ID,
        roleIds: [MODERATION_ROLE_ID]
    }).allowed, false);
});

test('adding a reference writes the private registry with a new manifest version and audit entry', async () => {
    const calls = [];
    const client = new UnityGallerySafetyRegistryClient({
        environment: 'dev',
        keyId: 'key-id',
        secret: 'secret',
        now: () => new Date('2026-09-28T12:00:00.000Z'),
        uuid: () => '11111111-2222-4333-8444-555555555555',
        fetchImpl: async (url, options = {}) => {
            calls.push({ url: String(url), options });
            if (calls.length === 1) return jsonResponse({ results: [] });
            if (calls.length === 3) return jsonResponse(registryItem(JSON.parse(calls[1].options.body).value));
            return jsonResponse({ writeLock: 'lock-2' });
        }
    });

    const result = await client.addReference({
        digest: FIXTURE_DIGEST,
        actorId: PETER_ID,
        sourceChannelId: KNOWN_BAD_INBOX_CHANNEL_ID,
        sourceMessageId: 'source-message'
    });

    assert.equal(result.changed, true);
    assert.equal(result.reference.referenceId, 'ref-11111111-2222-4333-8444-555555555555');
    assert.equal(result.registry.manifestVersion, 2);
    assert.equal(result.registry.audit[0].action, 'add');
    assert.match(calls[0].url, /gallery-upload-safety\/private\/items\?keys=registry$/);
    const write = JSON.parse(calls[1].options.body);
    assert.equal(write.key, 'registry');
    assert.equal(write.value.references[0].sha256, FIXTURE_DIGEST);
    assert.equal(write.writeLock, undefined);
});

test('adding an already-active digest is idempotent and performs no write', async () => {
    const registry = createEmptyRegistry();
    registry.manifestVersion = 4;
    registry.references.push({
        referenceId: 'ref-existing',
        sha256: FIXTURE_DIGEST,
        active: true
    });
    let calls = 0;
    const client = new UnityGallerySafetyRegistryClient({
        environment: 'production',
        keyId: 'key-id',
        secret: 'secret',
        fetchImpl: async () => {
            calls++;
            return jsonResponse(registryItem(registry));
        }
    });

    const result = await client.addReference({
        digest: FIXTURE_DIGEST,
        actorId: PETER_ID,
        sourceChannelId: KNOWN_BAD_INBOX_CHANNEL_ID,
        sourceMessageId: 'source-message'
    });

    assert.equal(result.changed, false);
    assert.equal(result.alreadyActive, true);
    assert.equal(result.registry.manifestVersion, 4);
    assert.equal(calls, 1);
});

test('revocation removes a reference from the manifest without deleting its audit history', async () => {
    const registry = createEmptyRegistry();
    registry.references.push({
        referenceId: 'ref-existing',
        sha256: FIXTURE_DIGEST,
        active: true
    });
    const calls = [];
    const client = new UnityGallerySafetyRegistryClient({
        environment: 'production',
        keyId: 'key-id',
        secret: 'secret',
        now: () => new Date('2026-09-28T13:00:00.000Z'),
        fetchImpl: async (url, options = {}) => {
            calls.push({ url: String(url), options });
            if (calls.length === 1) return jsonResponse(registryItem(registry));
            if (calls.length === 3) return jsonResponse(registryItem(JSON.parse(calls[1].options.body).value));
            return jsonResponse({ writeLock: 'lock-2' });
        }
    });

    const result = await client.revokeReference({
        referenceId: 'ref-existing',
        actorId: PETER_ID,
        reason: 'Owner correction'
    });

    assert.equal(result.changed, true);
    assert.equal(result.registry.references[0].active, false);
    assert.equal(result.registry.audit[0].action, 'revoke');
    assert.deepEqual(buildManifest(result.registry).entries, []);
    const write = JSON.parse(calls[1].options.body);
    assert.equal(write.writeLock, 'lock-1');
});

test('registry update retries an optimistic-write conflict against fresh state', async () => {
    const calls = [];
    let saved;
    const client = new UnityGallerySafetyRegistryClient({
        environment: 'dev',
        keyId: 'key-id',
        secret: 'secret',
        uuid: () => 'retry-reference',
        fetchImpl: async (url, options = {}) => {
            calls.push(options.method ?? 'GET');
            if (calls.length === 1) return jsonResponse(registryItem(createEmptyRegistry(), 'stale-lock'));
            if (calls.length === 2) return jsonResponse({ detail: 'conflict' }, 409);
            if (calls.length === 3) return jsonResponse(registryItem(createEmptyRegistry(), 'fresh-lock'));
            if (calls.length === 4) saved = JSON.parse(options.body).value;
            if (calls.length === 5) return jsonResponse(registryItem(saved));
            return jsonResponse({ writeLock: 'new-lock' });
        }
    });

    const result = await client.addReference({
        digest: FIXTURE_DIGEST,
        actorId: PETER_ID,
        sourceChannelId: KNOWN_BAD_INBOX_CHANNEL_ID,
        sourceMessageId: 'source-message'
    });

    assert.equal(result.changed, true);
    assert.deepEqual(calls, ['GET', 'POST', 'GET', 'POST', 'GET']);
});

test('simultaneous first approvals retain both references across command clients', async () => {
    let saved = null;
    let nextId = 0;
    const fetchImpl = async (url, options = {}) => {
        await new Promise(resolve => setTimeout(resolve, 1));
        if (options.method === 'POST') {
            saved = JSON.parse(options.body).value;
            return jsonResponse({ writeLock: 'lock' });
        }
        return jsonResponse(saved ? registryItem(saved) : { results: [] });
    };
    const createClient = () => new UnityGallerySafetyRegistryClient({
        environment: 'dev', keyId: 'key', secret: 'secret', fetchImpl,
        uuid: () => String(++nextId)
    });
    await Promise.all([FIXTURE_DIGEST, 'a'.repeat(64)].map(digest => createClient().addReference({
        digest, actorId: PETER_ID, sourceChannelId: KNOWN_BAD_INBOX_CHANNEL_ID, sourceMessageId: 'benign'
    })));
    assert.equal(saved.references.length, 2);
    assert.equal(saved.audit.length, 2);
    assert.equal(saved.manifestVersion, 3);
});

test('an unreadable response or missing existing write lock never overwrites the registry', async () => {
    for (const payload of [{}, { results: [{ key: 'registry', value: createEmptyRegistry() }] }]) {
        let writes = 0;
        const client = new UnityGallerySafetyRegistryClient({
            environment: 'dev', keyId: 'key', secret: 'secret',
            fetchImpl: async (url, options = {}) => {
                if (options.method === 'POST') writes++;
                return jsonResponse(payload);
            }
        });
        await assert.rejects(client.addReference({ digest: FIXTURE_DIGEST }), /unreadable|write lock/);
        assert.equal(writes, 0);
    }
});

test('read-back verification accepts reordered object keys from Cloud Save', async () => {
    const reorderKeys = value => {
        if (Array.isArray(value)) return value.map(reorderKeys);
        if (value && typeof value === 'object') {
            return Object.fromEntries(Object.keys(value).sort().map(key => [key, reorderKeys(value[key])]));
        }
        return value;
    };
    let saved;
    let writes = 0;
    const client = new UnityGallerySafetyRegistryClient({
        environment: 'dev', keyId: 'key', secret: 'secret',
        fetchImpl: async (url, options = {}) => {
            if (options.method === 'POST') {
                writes++;
                saved = reorderKeys(JSON.parse(options.body).value);
                return jsonResponse({ writeLock: 'lock' });
            }
            return jsonResponse(saved ? registryItem(saved) : { results: [] });
        }
    });
    const result = await client.addReference({
        digest: FIXTURE_DIGEST, actorId: PETER_ID,
        sourceChannelId: KNOWN_BAD_INBOX_CHANNEL_ID, sourceMessageId: 'benign'
    });
    assert.equal(result.changed, true);
    assert.equal(writes, 1);
});

test('read-back verification still rejects changed hashes, audit values, and value types', async () => {
    for (const corrupt of [
        registry => { registry.references[0].sha256 = 'a'.repeat(64); },
        registry => { registry.audit[0].actorId = 'wrong-owner'; },
        registry => { registry.references[0].active = 'true'; }
    ]) {
        let saved;
        let writes = 0;
        const client = new UnityGallerySafetyRegistryClient({
            environment: 'dev', keyId: 'key', secret: 'secret',
            fetchImpl: async (url, options = {}) => {
                if (options.method === 'POST') {
                    writes++;
                    saved = JSON.parse(options.body).value;
                    corrupt(saved);
                    return jsonResponse({ writeLock: 'lock' });
                }
                return jsonResponse(saved ? registryItem(saved) : { results: [] });
            }
        });
        await assert.rejects(client.addReference({
            digest: FIXTURE_DIGEST, actorId: PETER_ID,
            sourceChannelId: KNOWN_BAD_INBOX_CHANNEL_ID, sourceMessageId: 'benign'
        }), /accepted.*read-back.*saved registry differs/);
        assert.equal(writes, 1);
    }
});

test('accepted writes with failed verification warn the owner and are not repeated', async () => {
    let reads = 0;
    let writes = 0;
    const client = new UnityGallerySafetyRegistryClient({
        environment: 'dev', keyId: 'key', secret: 'secret',
        fetchImpl: async (url, options = {}) => {
            if (options.method === 'POST') {
                writes++;
                return jsonResponse({ writeLock: 'lock' });
            }
            reads++;
            return jsonResponse({ results: [] });
        }
    });
    await assert.rejects(client.addReference({ digest: FIXTURE_DIGEST }), /accepted.*read-back.*known-bad-list/);
    assert.equal(writes, 1);
    assert.equal(reads, 2);
});
