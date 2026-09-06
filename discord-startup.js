const { withHardTimeout } = require('./interaction-response');

const DISCORD_GATEWAY_BOT_URL = 'https://discord.com/api/v10/gateway/bot';
const DISCORD_USER_AGENT = 'DiscordBot (https://github.com/peterselj/contestbot-discord, 1.0.0)';

function positiveSecondsToMs(value) {
    const seconds = Number(value);
    return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
}

function gatewayRetryDelayMs({ retryAfterMs, fallbackBackoffMs, minimumDelayMs = 60 * 1000 }) {
    const serverDelayMs = Number(retryAfterMs);
    if (Number.isFinite(serverDelayMs) && serverDelayMs > 0) return serverDelayMs;
    return Math.max(fallbackBackoffMs, minimumDelayMs);
}

async function probeDiscordGateway({ token, fetchImpl = fetch, timeoutMs = 15000 }) {
    const normalizedToken = String(token ?? '').trim();
    if (!normalizedToken) throw new Error('DISCORD_TOKEN is missing.');

    return withHardTimeout(async signal => {
        const response = await fetchImpl(DISCORD_GATEWAY_BOT_URL, {
            method: 'GET',
            headers: {
                Authorization: `Bot ${normalizedToken}`,
                'User-Agent': DISCORD_USER_AGENT
            },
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
                let body = {};
                try {
                    body = JSON.parse(responseText);
                } catch {
                    // Some global Discord blocks return JSON without retry_after.
                }
                const bodyRetryAfterMs = positiveSecondsToMs(body.retry_after);
                const headerRetryAfterMs = positiveSecondsToMs(response.headers.get('retry-after'));
                const resetAfterMs = positiveSecondsToMs(response.headers.get('x-ratelimit-reset-after'));
                error.retryAfterMs = bodyRetryAfterMs ?? headerRetryAfterMs ?? resetAfterMs;
                error.rateLimitScope = response.headers.get('x-ratelimit-scope');
                error.rateLimitGlobal = body.global === true ||
                    response.headers.get('x-ratelimit-global') === 'true';
                error.cloudflareRay = response.headers.get('cf-ray');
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
    DISCORD_USER_AGENT,
    gatewayRetryDelayMs,
    healthHttpStatus,
    probeDiscordGateway
};
