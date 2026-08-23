const { withHardTimeout } = require('./interaction-response');

const DISCORD_GATEWAY_BOT_URL = 'https://discord.com/api/v10/gateway/bot';

async function probeDiscordGateway({ token, fetchImpl = fetch, timeoutMs = 15000 }) {
    const normalizedToken = String(token ?? '').trim();
    if (!normalizedToken) throw new Error('DISCORD_TOKEN is missing.');

    return withHardTimeout(async signal => {
        const response = await fetchImpl(DISCORD_GATEWAY_BOT_URL, {
            method: 'GET',
            headers: { Authorization: `Bot ${normalizedToken}` },
            signal
        });
        const responseText = await response.text();
        if (!response.ok) {
            const error = new Error(
                `Discord gateway preflight returned HTTP ${response.status}` +
                `${responseText ? `: ${responseText.slice(0, 500)}` : ''}`
            );
            error.statusCode = response.status;
            if (response.status === 429) {
                let bodyRetryAfterMs = null;
                try {
                    const body = JSON.parse(responseText);
                    if (Number.isFinite(body.retry_after)) bodyRetryAfterMs = body.retry_after * 1000;
                } catch {
                    // Some global Discord blocks return JSON without retry_after.
                }
                const headerRetryAfter = Number(response.headers.get('retry-after'));
                const resetAfter = Number(response.headers.get('x-ratelimit-reset-after'));
                error.retryAfterMs = bodyRetryAfterMs ??
                    (Number.isFinite(headerRetryAfter) && headerRetryAfter > 0 ? headerRetryAfter * 1000 : null) ??
                    (Number.isFinite(resetAfter) && resetAfter > 0 ? resetAfter * 1000 : null);
            }
            throw error;
        }

        const payload = responseText ? JSON.parse(responseText) : {};
        if (!payload.url) throw new Error('Discord gateway preflight returned no gateway URL.');
        return {
            url: payload.url,
            sessionStartLimit: payload.session_start_limit ?? null
        };
    }, timeoutMs, 'Discord gateway preflight');
}

function healthHttpStatus({
    discordReady,
    uptimeSeconds,
    rateLimitCooldownActive = false,
    startupGraceSeconds = 60
}) {
    return discordReady || rateLimitCooldownActive || uptimeSeconds < startupGraceSeconds ? 200 : 503;
}

module.exports = {
    healthHttpStatus,
    probeDiscordGateway
};
