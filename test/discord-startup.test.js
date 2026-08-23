const test = require('node:test');
const assert = require('node:assert/strict');

const { healthHttpStatus, probeDiscordGateway } = require('../discord-startup');

test('Discord gateway preflight validates and trims the token', async () => {
    let captured;
    const result = await probeDiscordGateway({
        token: '  secret-token  ',
        fetchImpl: async (url, options) => {
            captured = { url, options };
            return new Response(JSON.stringify({
                url: 'wss://gateway.discord.gg',
                session_start_limit: { remaining: 997, reset_after: 1000, max_concurrency: 1 }
            }), { status: 200 });
        }
    });

    assert.equal(captured.url, 'https://discord.com/api/v10/gateway/bot');
    assert.equal(captured.options.headers.Authorization, 'Bot secret-token');
    assert.equal(result.url, 'wss://gateway.discord.gg');
    assert.equal(result.sessionStartLimit.remaining, 997);
});

test('Discord gateway preflight errors do not expose the bot token', async () => {
    await assert.rejects(
        probeDiscordGateway({
            token: 'sensitive-token',
            fetchImpl: async () => new Response('401: Unauthorized', { status: 401 })
        }),
        error => {
            assert.match(error.message, /HTTP 401/);
            assert.doesNotMatch(error.message, /sensitive-token/);
            return true;
        }
    );
});

test('Discord gateway preflight exposes safe retry metadata for HTTP 429', async () => {
    await assert.rejects(
        probeDiscordGateway({
            token: 'secret-token',
            fetchImpl: async () => new Response(
                JSON.stringify({ code: 0, message: 'Temporarily blocked', retry_after: 12.5 }),
                { status: 429, headers: { 'retry-after': '9' } }
            )
        }),
        error => {
            assert.equal(error.statusCode, 429);
            assert.equal(error.retryAfterMs, 12500);
            assert.doesNotMatch(error.message, /secret-token/);
            return true;
        }
    );
});

test('Discord gateway preflight has a hard timeout', async () => {
    await assert.rejects(
        probeDiscordGateway({
            token: 'secret-token',
            fetchImpl: async () => new Promise(() => {}),
            timeoutMs: 25
        }),
        /Discord gateway preflight timed out after 25ms/
    );
});

test('health stays available during startup but becomes unhealthy when Discord remains offline', () => {
    assert.equal(healthHttpStatus({ discordReady: false, uptimeSeconds: 20 }), 200);
    assert.equal(healthHttpStatus({ discordReady: false, uptimeSeconds: 60 }), 503);
    assert.equal(healthHttpStatus({
        discordReady: false,
        uptimeSeconds: 600,
        rateLimitCooldownActive: true
    }), 200);
    assert.equal(healthHttpStatus({ discordReady: true, uptimeSeconds: 600 }), 200);
});
