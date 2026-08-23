const DISCORD_API_BASE_URL = 'https://discord.com/api/v10';

async function withHardTimeout(operation, timeoutMs, description) {
    const controller = new AbortController();
    let timeoutId;
    const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
            const error = new Error(`${description} timed out after ${timeoutMs}ms.`);
            error.code = 'DISCORD_RESPONSE_TIMEOUT';
            controller.abort(error);
            reject(error);
        }, timeoutMs);
    });

    try {
        return await Promise.race([
            operation(controller.signal),
            timeoutPromise
        ]);
    } finally {
        clearTimeout(timeoutId);
    }
}

async function editOriginalInteractionResponse({
    applicationId,
    interactionToken,
    content,
    fetchImpl = fetch,
    timeoutMs = 15000
}) {
    if (!applicationId || !interactionToken) {
        throw new Error('Discord interaction response credentials are missing.');
    }
    if (typeof content !== 'string' || content.length === 0) {
        throw new Error('Discord interaction response content is empty.');
    }
    if (content.length > 2000) {
        throw new Error('Discord interaction response exceeds 2000 characters.');
    }

    const url = `${DISCORD_API_BASE_URL}/webhooks/${encodeURIComponent(applicationId)}/` +
        `${encodeURIComponent(interactionToken)}/messages/@original`;

    return withHardTimeout(async signal => {
        const response = await fetchImpl(url, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                content,
                allowed_mentions: { parse: [] }
            }),
            signal
        });
        const responseText = await response.text();
        if (!response.ok) {
            throw new Error(
                `Discord interaction response returned HTTP ${response.status}` +
                `${responseText ? `: ${responseText.slice(0, 500)}` : ''}`
            );
        }
        return responseText ? JSON.parse(responseText) : null;
    }, timeoutMs, 'Discord interaction response');
}

module.exports = {
    editOriginalInteractionResponse,
    withHardTimeout
};
