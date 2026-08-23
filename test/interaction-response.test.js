const test = require('node:test');
const assert = require('node:assert/strict');

const { editOriginalInteractionResponse } = require('../interaction-response');

test('direct interaction delivery edits the original ephemeral response without bot authorization', async () => {
    let captured;
    const result = await editOriginalInteractionResponse({
        applicationId: '123456789',
        interactionToken: 'interaction-token',
        content: '✅ Moderation result',
        fetchImpl: async (url, options) => {
            captured = { url, options };
            return new Response(JSON.stringify({ id: 'message-id' }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' }
            });
        }
    });

    assert.equal(
        captured.url,
        'https://discord.com/api/v10/webhooks/123456789/interaction-token/messages/@original'
    );
    assert.equal(captured.options.method, 'PATCH');
    assert.deepEqual(captured.options.headers, { 'Content-Type': 'application/json' });
    assert.deepEqual(JSON.parse(captured.options.body), {
        content: '✅ Moderation result',
        allowed_mentions: { parse: [] }
    });
    assert.equal(result.id, 'message-id');
});

test('direct interaction delivery releases a hung request at the hard timeout', async () => {
    await assert.rejects(
        editOriginalInteractionResponse({
            applicationId: '123456789',
            interactionToken: 'interaction-token',
            content: 'result',
            fetchImpl: async () => new Promise(() => {}),
            timeoutMs: 25
        }),
        /Discord interaction response timed out after 25ms/
    );
});

test('direct interaction delivery reports Discord error details without exposing its URL', async () => {
    await assert.rejects(
        editOriginalInteractionResponse({
            applicationId: '123456789',
            interactionToken: 'sensitive-token',
            content: 'result',
            fetchImpl: async () => new Response('Unknown interaction', { status: 404 })
        }),
        error => {
            assert.match(error.message, /HTTP 404: Unknown interaction/);
            assert.doesNotMatch(error.message, /sensitive-token/);
            return true;
        }
    );
});
