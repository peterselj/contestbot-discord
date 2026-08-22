const test = require('node:test');
const assert = require('node:assert/strict');

const {
    ADDITIONAL_MODERATION_CHANNEL_NAMES,
    MODERATION_CHANNEL_ID,
    MODERATION_ROLE_ID,
    UnityModerationClient,
    authorizeModerationCommand,
    getNewYorkMidnightUtc,
    parseEnvironment
} = require('../moderation');
const { DOODLE_BOARDERS_GUILD_ID, DOODLE_BOARD_DEVS_GUILD_ID } = require('../guilds');

const PETER_ID = '213304642925363202';
const PLAYER_ID = 'testUnityPlayer123';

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

test('moderation authorization requires both an approved channel and an approved identity or role', () => {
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
        channelName: 'general'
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

test('a moderation write uses the enforced key, verifies it, and emits the approved audit shape', async () => {
    const calls = [];
    const fetchImpl = async (url, options = {}) => {
        calls.push({ url: String(url), options });
        if (calls.length === 1) return jsonResponse(cloudState());
        if (calls.length === 2) return new Response(null, { status: 204 });
        if (calls.length === 3) return jsonResponse(cloudState({ permaBan: true }));
        return new Response(null, { status: 204 });
    };
    const client = new UnityModerationClient({
        environment: 'dev',
        keyId: 'key-id',
        secret: 'secret',
        fetchImpl,
        now: () => new Date('2026-07-21T16:00:00.000Z'),
        uuid: () => '11111111-2222-4333-8444-555555555555'
    });

    const result = await client.applyCommand({
        commandName: 'ban-permanent',
        playerId: PLAYER_ID,
        reason: 'Confirmed owner review'
    });

    assert.equal(result.after.permaBan, true);
    assert.equal(result.analyticsWarning, null);
    assert.deepEqual(
        new URL(calls[0].url).searchParams.getAll('keys'),
        ['oculusId', 'tempBanUntilV2', 'permaBan']
    );
    assert.deepEqual(JSON.parse(calls[1].options.body), { key: 'permaBan', value: true });
    assert.match(calls[1].options.headers.Authorization, /^Basic /);
    assert.doesNotMatch(calls[1].options.headers.Authorization, /secret/);

    const audit = JSON.parse(calls[3].options.body);
    assert.equal(audit.eventName, 'moderationBanAdjusted');
    assert.deepEqual(audit.eventParams, {
        moderationCaseId: '11111111222243338444555555555555',
        targetUnityPlayerId: PLAYER_ID,
        targetOculusId: 'TestQuestUser',
        deploymentEnvironment: 'dev',
        moderationSource: 'manual_admin',
        moderationAction: 'permanent',
        previousBanValue: '',
        newBanValue: 'True',
        adjustmentReason: 'Confirmed owner review'
    });
});

test('a verified Cloud Save write remains successful when Analytics fails', async () => {
    let call = 0;
    const fetchImpl = async () => {
        call += 1;
        if (call === 1) return jsonResponse(cloudState());
        if (call === 2) return new Response(null, { status: 204 });
        if (call === 3) return jsonResponse(cloudState({ tempBanUntilV2: '' }));
        return new Response('unavailable', { status: 503 });
    };
    const client = new UnityModerationClient({
        environment: 'production',
        keyId: 'key-id',
        secret: 'secret',
        fetchImpl
    });

    const result = await client.applyCommand({
        commandName: 'ban-clear-temporary',
        playerId: PLAYER_ID,
        reason: 'Appeal approved'
    });

    assert.equal(result.after.tempBanUntilV2, '');
    assert.match(result.analyticsWarning, /HTTP 503/);
});

test('a write is not reported as successful when Cloud Save read-back differs', async () => {
    let call = 0;
    const fetchImpl = async () => {
        call += 1;
        if (call === 2) return new Response(null, { status: 204 });
        return jsonResponse(cloudState({ permaBan: false }));
    };
    const client = new UnityModerationClient({
        environment: 'dev',
        keyId: 'key-id',
        secret: 'secret',
        fetchImpl
    });

    await assert.rejects(
        client.applyCommand({
            commandName: 'ban-permanent',
            playerId: PLAYER_ID,
            reason: 'Test verification'
        }),
        /did not verify/
    );
    assert.equal(call, 3);
});

test('a failed read-back warns operators not to repeat a potentially accepted write', async () => {
    let call = 0;
    const fetchImpl = async () => {
        call += 1;
        if (call === 1) return jsonResponse(cloudState());
        if (call === 2) return new Response(null, { status: 204 });
        throw new Error('network unavailable');
    };
    const client = new UnityModerationClient({
        environment: 'dev',
        keyId: 'key-id',
        secret: 'secret',
        fetchImpl
    });

    await assert.rejects(
        client.applyCommand({
            commandName: 'ban-extend',
            playerId: PLAYER_ID,
            days: 1,
            reason: 'Test uncertain write result'
        }),
        /Do not retry this command; run \/ban-status first/
    );
});
