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
            throw new Error(
                `Discord gateway preflight returned HTTP ${response.status}` +
                `${responseText ? `: ${responseText.slice(0, 500)}` : ''}`
            );
        }

        const payload = responseText ? JSON.parse(responseText) : {};
        if (!payload.url) throw new Error('Discord gateway preflight returned no gateway URL.');
        return {
            url: payload.url,
            sessionStartLimit: payload.session_start_limit ?? null
        };
    }, timeoutMs, 'Discord gateway preflight');
}

function healthHttpStatus({ discordReady, uptimeSeconds, startupGraceSeconds = 60 }) {
    return discordReady || uptimeSeconds < startupGraceSeconds ? 200 : 503;
}

module.exports = {
    healthHttpStatus,
    probeDiscordGateway
};
