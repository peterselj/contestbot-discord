const test = require('node:test');
const assert = require('node:assert/strict');

const {
    ADDITIONAL_MODERATION_CHANNEL_NAMES,
    MODERATION_CHANNEL_ID,
    MODERATION_ROLE_ID,
    UnityModerationClient,
    authorizeModerationCommand,
    formatModerationAudit,
    formatModerationState,
    getNewYorkMidnightUtc,
    parseEnvironment
} = require('../moderation');
const { DOODLE_BOARDERS_GUILD_ID, DOODLE_BOARD_DEVS_GUILD_ID } = require('../guilds');
const { BLOCKED_BOARDS_CHANNEL_ID } = require('../gallery-safety-channels');

const PETER_ID = '213304642925363202';
const PLAYER_ID = 'testUnityPlayer123';
const FIRST_TIME_PLAYER_ID = 'TestFirstTimePlayer123456789';

function cloudState(overrides = {}) {
    const state = {
        oculusId: 'TestQuestUser',
        tempBanUntilV2: '2026-08-01T04:00:00.000Z',
        permaBan: false,
        ...overrides
    };
    return {
        results: Object.entries(state).map(([key, value]) => ({ key, value: JSON.stringify(value) }))
    };
}

function jsonResponse(payload, status = 200) {
    return new Response(JSON.stringify(payload), {
        status,
        headers: { 'Content-Type': 'application/json' }
    });
}


// An in-memory Cloud Save service keeps the two access classes independent.
function fakeCloud(options = {}) {
    const defaults = { oculusId: 'TestQuestUser', tempBanUntilV2: '2026-08-01T04:00:00.000Z', permaBan: false };
    const stores = { protected: { ...(options.protectedState ?? defaults) }, default: { ...(options.defaultState ?? defaults) } };
    const locks = { protected: {}, default: {} };
    for (const kind of Object.keys(stores)) for (const key of Object.keys(stores[kind])) locks[kind][key] = 1;
    const calls = [];
    let protectedWrites = 0;
    const fetchImpl = async (input, init = {}) => {
        const url = new URL(input); calls.push({ url: String(url), options: init });
        if (url.hostname === 'collect.analytics.unity3d.com') return new Response(null, { status: options.analyticsStatus ?? 204 });
        assert.match(url.pathname, /\/players\/[^/]+\/(protected\/)?items$/);
        const kind = url.pathname.endsWith('/protected/items') ? 'protected' : 'default';
        if (init.method === 'POST') {
            const item = JSON.parse(init.body);
            if (kind === 'protected' && options.conflict) {
                stores.protected[item.key] = 'newer concurrent value'; locks.protected[item.key] += 1;
            }
            if (item.writeLock != null && item.writeLock !== `${item.key}:${locks[kind][item.key]}`) return jsonResponse({}, 409);
            if (kind === 'default' && options.failMirror) return jsonResponse({}, 503);
            stores[kind][item.key] = item.value; locks[kind][item.key] = (locks[kind][item.key] ?? 0) + 1;
            if (kind === 'protected') {
                protectedWrites += 1;
                if (options.failWrite) throw new Error('connection closed before response');
            }
            return new Response(null, { status: 204 });
        }
        if (kind === 'protected' && options.malformed) return jsonResponse({ unexpected: true });
        if (kind === 'protected' && protectedWrites && options.failReadback) throw new Error('network unavailable');
        if (kind === 'default' && protectedWrites && options.changeBeforeMirror && url.searchParams.get('keys') !== 'oculusId') {
            stores.protected.permaBan = false; locks.protected.permaBan += 1;
        }
        const results = url.searchParams.getAll('keys').filter(key => Object.hasOwn(stores[kind], key)).map(key => ({
            key, value: JSON.stringify(kind === 'protected' && protectedWrites && options.mismatch && key === 'permaBan' ? false : stores[kind][key]),
            ...(options.noLocks ? {} : { writeLock: `${key}:${locks[kind][key]}` })
        }));
        return jsonResponse({ results });
    };
    return { stores, calls, fetchImpl, writes: () => calls.filter(c => c.options.method === 'POST' && !c.url.includes('analytics')) };
}
function clientFor(server, options = {}) {
    return new UnityModerationClient({ environment: 'dev', keyId: 'key-id', secret: 'secret',
        now: () => new Date('2026-07-21T16:00:00.000Z'),
        uuid: () => '11111111-2222-4333-8444-555555555555', fetchImpl: server.fetchImpl, ...options });
}

test('moderation authorization requires both an approved channel and an approved identity or role', () => {
    assert.deepEqual(
        [...ADDITIONAL_MODERATION_CHANNEL_NAMES],
        ['raw-submissions', 'raw-picasso', 's2j']
    );

    assert.equal(authorizeModerationCommand({
        userId: PETER_ID,
        roleIds: [],
        guildId: DOODLE_BOARDERS_GUILD_ID,
        channelId: BLOCKED_BOARDS_CHANNEL_ID,
        channelName: 'renamed-private-channel'
    }).allowed, true, 'the configured blocked-board channel is authorized by immutable ID');

    assert.equal(authorizeModerationCommand({
        userId: PETER_ID,
        roleIds: [],
        guildId: DOODLE_BOARDERS_GUILD_ID,
        channelId: 'spoofed-channel',
        channelName: 'blocked-boards'
    }).allowed, false, 'a same-named channel cannot authorize moderation commands');

    assert.equal(authorizeModerationCommand({
        userId: PETER_ID,
        roleIds: [],
        guildId: DOODLE_BOARDERS_GUILD_ID,
        channelId: MODERATION_CHANNEL_ID
    }).allowed, true);

    assert.equal(authorizeModerationCommand({
        userId: 'someone-else',
        roleIds: [MODERATION_ROLE_ID],
        guildId: DOODLE_BOARDERS_GUILD_ID,
        channelId: MODERATION_CHANNEL_ID
    }).allowed, true);

    for (const channelName of ADDITIONAL_MODERATION_CHANNEL_NAMES) {
        assert.equal(authorizeModerationCommand({
            userId: PETER_ID,
            roleIds: [],
            guildId: DOODLE_BOARDERS_GUILD_ID,
            channelId: 'forum-post-or-channel-id',
            channelName
        }).allowed, true, `expected #${channelName} to allow moderation commands`);
    }

    assert.equal(authorizeModerationCommand({
        userId: PETER_ID,
        roleIds: [],
        guildId: DOODLE_BOARDERS_GUILD_ID,
        channelId: 'wrong-channel',
        channelName: 'general-chatting'
    }).allowed, false);

    assert.equal(authorizeModerationCommand({
        userId: 'someone-else',
        roleIds: [],
        guildId: DOODLE_BOARDERS_GUILD_ID,
        channelId: MODERATION_CHANNEL_ID
    }).allowed, false);

    assert.equal(authorizeModerationCommand({
        userId: PETER_ID,
        roleIds: [MODERATION_ROLE_ID],
        guildId: DOODLE_BOARD_DEVS_GUILD_ID,
        channelId: MODERATION_CHANNEL_ID,
        channelName: 'raw-submissions'
    }).allowed, false, 'the same authorized identity and channel name must fail in another server');
});

test('ban-until dates become midnight America/New_York across EST and EDT', () => {
    assert.equal(getNewYorkMidnightUtc('2026-01-15'), '2026-01-15T05:00:00.000Z');
    assert.equal(getNewYorkMidnightUtc('2026-07-15'), '2026-07-15T04:00:00.000Z');
    assert.throws(() => getNewYorkMidnightUtc('2026-02-30'), /real calendar date/);
    assert.throws(() => getNewYorkMidnightUtc('07-15-2026'), /YYYY-MM-DD/);
});

test('environment selection rejects an implicit or unknown Unity target', () => {
    assert.equal(parseEnvironment('dev').id, 'e95188de-e280-45b7-b0e8-811ed405833f');
    assert.equal(parseEnvironment('production').id, 'cef86e19-3bef-4090-b068-d91a95e96acf');
    assert.throws(() => parseEnvironment(undefined), /must be set/);
});

test('Unity credentials are trimmed before Basic authorization is constructed', async () => {
    let authorization;
    const client = new UnityModerationClient({
        environment: 'dev',
        keyId: '  key-id\n',
        secret: '\tsecret  ',
        fetchImpl: async (url, options) => {
            authorization = options.headers.Authorization;
            return jsonResponse(cloudState());
        }
    });

    await client.readState(PLAYER_ID);

    assert.equal(
        Buffer.from(authorization.slice('Basic '.length), 'base64').toString('utf8'),
        'key-id:secret'
    );
});

test('a first-time player can receive a permanent ban without existing Cloud Save keys', async () => {
    const server = fakeCloud({ protectedState: {}, defaultState: {} });
    const result = await clientFor(server, { environment: 'production' }).applyCommand({ commandName: 'ban-permanent', playerId: FIRST_TIME_PLAYER_ID, reason: 'Owner review' });
    assert.deepEqual(result.before, { oculusId: null, tempBanUntilV2: null, permaBan: null });
    assert.equal(result.after.permaBan, true);
    assert.equal(server.stores.protected.permaBan, true); assert.equal(server.stores.default.permaBan, true);
    assert.match(server.writes()[0].url, /\/protected\/items$/);
    assert.doesNotMatch(server.writes()[1].url, /\/protected\//);
    const audit = JSON.parse(server.calls.find(c => c.url.includes('analytics')).options.body);
    assert.equal(audit.userID, FIRST_TIME_PLAYER_ID); assert.equal(audit.eventParams.targetOculusId, '');
});

test('a permanent ban can be removed when Oculus metadata is still absent', async () => {
    const server = fakeCloud({ protectedState: { permaBan: true, tempBanUntilV2: '2026-09-01T00:00:00Z' }, defaultState: { permaBan: true } });
    const result = await clientFor(server).applyCommand({ commandName: 'ban-remove-permanent', playerId: FIRST_TIME_PLAYER_ID, reason: 'Appeal approved' });
    assert.equal(result.after.oculusId, null); assert.equal(result.after.permaBan, false);
    assert.equal(server.stores.default.permaBan, false); assert.equal(server.stores.protected.tempBanUntilV2, '2026-09-01T00:00:00Z');
});

test('a first-time player can receive a temporary ban without existing Cloud Save keys', async () => {
    const server = fakeCloud({ protectedState: {}, defaultState: {} });
    const result = await clientFor(server).applyCommand({ commandName: 'ban-until', playerId: FIRST_TIME_PLAYER_ID, date: '2026-09-30', reason: 'Owner review' });
    assert.equal(result.after.oculusId, null); assert.equal(result.after.tempBanUntilV2, '2026-09-30T04:00:00.000Z');
    assert.equal(server.stores.default.tempBanUntilV2, result.after.tempBanUntilV2);
});

test('empty moderation state is displayed as unindexed and unset', () => {
    const content = formatModerationState(FIRST_TIME_PLAYER_ID, {
        oculusId: null,
        tempBanUntilV2: null,
        permaBan: null
    }, 'production');

    assert.match(content, /Oculus ID:\*\* not indexed/);
    assert.match(content, /Temporary ban until:\*\* none/);
    assert.match(content, /Permanent ban:\*\* not set/);
});

test('a moderation write uses the enforced key, verifies it, and emits the approved audit shape', async () => {
    const server = fakeCloud();
    const result = await clientFor(server).applyCommand({ commandName: 'ban-permanent', playerId: PLAYER_ID, reason: 'Confirmed owner review' });
    assert.equal(result.after.permaBan, true); assert.equal(result.analyticsWarning, null);
    assert.deepEqual(new URL(server.calls[0].url).searchParams.getAll('keys'), ['tempBanUntilV2', 'permaBan']);
    assert.match(server.calls[0].url, /\/protected\/items\?/);
    assert.deepEqual(JSON.parse(server.writes()[0].options.body), { key: 'permaBan', value: true, writeLock: 'permaBan:1' });
    assert.deepEqual(JSON.parse(server.writes()[1].options.body), { key: 'permaBan', value: true, writeLock: 'permaBan:1' });
    assert.match(server.writes()[0].options.headers.Authorization, /^Basic /);
    assert.doesNotMatch(server.writes()[0].options.headers.Authorization, /secret/);
    const audit = JSON.parse(server.calls.find(c => c.url.includes('analytics')).options.body);
    assert.equal(audit.eventName, 'moderationBanAdjusted'); assert.equal(audit.unityPlayerID, PLAYER_ID);
    assert.deepEqual(audit.eventParams, { moderationCaseId: '11111111222243338444555555555555', targetUnityPlayerId: PLAYER_ID,
        targetOculusId: 'TestQuestUser', deploymentEnvironment: 'dev', moderationSource: 'manual_admin', moderationAction: 'permanent',
        previousBanValue: 'False', newBanValue: 'True', adjustmentReason: 'Confirmed owner review' });
});

test('durable Discord moderation audit contains the verified indexed target and case', () => {
    const content = formatModerationAudit({
        interactionId: '1540857558871314563',
        actorId: PETER_ID,
        commandName: 'ban-until',
        playerId: '2rJgUl8LRD3ELBMqSwprkobRXl6M',
        result: {
            moderationCaseId: 'case123',
            key: 'tempBanUntilV2',
            previousValue: '2026-08-23T04:00:00.000Z',
            value: '2027-09-01T04:00:00.000Z',
            after: { oculusId: 'BUBBA_4_LIFE' },
            analyticsWarning: 'event schema unavailable'
        },
        reason: 'Owner review @everyone',
        environment: 'production'
    });

    assert.match(content, /Unity Player ID:\*\* `2rJgUl8LRD3ELBMqSwprkobRXl6M`/);
    assert.match(content, /Oculus ID:\*\* `BUBBA_4_LIFE`/);
    assert.match(content, /Case:\*\* `case123`/);
    assert.match(content, /Owner review ＠everyone/);
    assert.match(content, /Analytics:\*\* warning: event schema unavailable/);
});

test('durable Discord moderation audit labels missing Oculus metadata as not indexed', () => {
    const content = formatModerationAudit({
        interactionId: '1540857558871314563',
        actorId: PETER_ID,
        commandName: 'ban-permanent',
        playerId: FIRST_TIME_PLAYER_ID,
        result: {
            moderationCaseId: 'case456',
            key: 'permaBan',
            previousValue: null,
            value: true,
            after: { oculusId: null },
            analyticsWarning: null
        },
        reason: 'Inappropriate contest submission',
        environment: 'production'
    });

    assert.match(content, /Oculus ID:\*\* not indexed/);
    assert.doesNotMatch(content, /Oculus ID:\*\* ``/);
});

test('a verified Cloud Save write remains successful when Analytics fails', async () => {
    const server = fakeCloud({ analyticsStatus: 503 });
    const result = await clientFor(server).applyCommand({ commandName: 'ban-clear-temporary', playerId: PLAYER_ID, reason: 'Appeal approved' });
    assert.equal(result.after.tempBanUntilV2, ''); assert.equal(server.stores.default.tempBanUntilV2, '');
    assert.match(result.analyticsWarning, /HTTP 503/);
});

test('a write is not reported as successful when Cloud Save read-back differs', async () => {
    const server = fakeCloud({ mismatch: true });
    await assert.rejects(clientFor(server).applyCommand({ commandName: 'ban-permanent', playerId: PLAYER_ID, reason: 'Test verification' }), /did not verify/);
    assert.equal(server.writes().length, 1);
});

test('a failed read-back warns operators not to repeat a potentially accepted write', async () => {
    const server = fakeCloud({ failReadback: true });
    await assert.rejects(clientFor(server).applyCommand({ commandName: 'ban-extend', playerId: PLAYER_ID, days: 1, reason: 'Test uncertainty' }), /Do not retry this command; run \/ban-status first/);
    assert.equal(server.writes().length, 1);
});

test('a failed write request is treated as an unknown outcome and must not be retried blindly', async () => {
    const server = fakeCloud({ failWrite: true });
    await assert.rejects(clientFor(server).applyCommand({ commandName: 'ban-permanent', playerId: PLAYER_ID, reason: 'Test uncertainty' }), /did not confirm whether the write was accepted.*Do not retry.*\/ban-status/);
    assert.equal(server.writes().length, 1);
});


test('Default bans cannot replace missing Protected authority', async () => {
    const server = fakeCloud({ protectedState: {}, defaultState: { oculusId: 'Label', permaBan: true, tempBanUntilV2: '2099-01-01' } });
    assert.deepEqual(await clientFor(server).readState(PLAYER_ID), { oculusId: 'Label', permaBan: null, tempBanUntilV2: null });
});

test('all existing mutation commands retain their names and mirror only the intended key', async () => {
    for (const [commandName, args, key, expected] of [
        ['ban-until', { date: '2026-09-30' }, 'tempBanUntilV2', '2026-09-30T04:00:00.000Z'],
        ['ban-extend', { days: 2 }, 'tempBanUntilV2', '2026-08-03T04:00:00.000Z'],
        ['ban-clear-temporary', {}, 'tempBanUntilV2', ''], ['ban-permanent', {}, 'permaBan', true],
        ['ban-remove-permanent', {}, 'permaBan', false]
    ]) {
        const server = fakeCloud(); const result = await clientFor(server).applyCommand({ commandName, ...args, playerId: PLAYER_ID, reason: 'Owner decision' });
        assert.equal(result.after[key], expected); assert.equal(server.stores.default[key], expected);
        assert.ok(server.writes().every(c => JSON.parse(c.options.body).key === key));
    }
});

test('a concurrent Protected write is preserved and not mirrored away', async () => {
    const server = fakeCloud({ conflict: true });
    await assert.rejects(clientFor(server).applyCommand({ commandName: 'ban-permanent', playerId: PLAYER_ID, reason: 'Review' }), /HTTP 409/);
    assert.equal(server.stores.protected.permaBan, 'newer concurrent value'); assert.equal(server.writes().length, 1);
});

test('an existing Protected item without a lock cannot be overwritten', async () => {
    const server = fakeCloud({ noLocks: true });
    await assert.rejects(clientFor(server).applyCommand({ commandName: 'ban-permanent', playerId: PLAYER_ID, reason: 'Review' }), /no write lock/);
    assert.equal(server.writes().length, 0);
});

test('mirror failure reports the verified Protected result without rollback or retry', async () => {
    const server = fakeCloud({ failMirror: true });
    await assert.rejects(clientFor(server).applyCommand({ commandName: 'ban-permanent', playerId: PLAYER_ID, reason: 'Review' }), /Protected moderation was verified.*mirror.*Do not retry/);
    assert.equal(server.stores.protected.permaBan, true); assert.equal(server.stores.default.permaBan, false);
    assert.equal(server.writes().length, 2);
});

test('a newer Protected value prevents publishing a stale compatibility mirror', async () => {
    const server = fakeCloud({ changeBeforeMirror: true });
    await assert.rejects(clientFor(server).applyCommand({ commandName: 'ban-permanent', playerId: PLAYER_ID, reason: 'Review' }), /Protected state changed/);
    assert.equal(server.stores.protected.permaBan, false); assert.equal(server.writes().length, 1);
});

test('malformed or mistyped Protected reads stop before any mutation', async () => {
    for (const options of [{ malformed: true }, { protectedState: { permaBan: 'unknown' } }]) {
        const server = fakeCloud(options);
        await assert.rejects(clientFor(server).applyCommand({ commandName: 'ban-permanent', playerId: PLAYER_ID, reason: 'Review' }), /unreadable/);
        assert.equal(server.writes().length, 0); assert.equal(server.calls.length, 1);
    }
});

test('a missing reason is rejected before any credential-bearing request', async () => {
    const server = fakeCloud();
    await assert.rejects(clientFor(server).applyCommand({ commandName: 'ban-permanent', playerId: PLAYER_ID, reason: '  ' }), /Reason cannot be blank/);
    assert.equal(server.calls.length, 0);
});
