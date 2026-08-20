const test = require('node:test');
const assert = require('node:assert/strict');
const {
    deserializeAlertRules,
    findMatchingAlertRules,
    flattenDiscordMessage,
    removeAlertRule,
    serializeAlertRules,
    upsertAlertRule
} = require('../alert-rules');

const baseRule = {
    channelId: '111',
    recipientId: '222',
    phrase: 'WebSocket is already closed',
    cooldownMinutes: 10
};

test('upsertAlertRule treats phrases case-insensitively and updates cooldowns', () => {
    const created = upsertAlertRule([], baseRule);
    assert.equal(created.created, true);

    const updated = upsertAlertRule(created.rules, {
        ...baseRule,
        phrase: 'websocket IS already CLOSED',
        cooldownMinutes: 30
    });
    assert.equal(updated.created, false);
    assert.equal(updated.rules.length, 1);
    assert.equal(updated.rules[0].cooldownMinutes, 30);
});

test('removeAlertRule removes only the matching channel, recipient, and phrase', () => {
    const otherRecipient = { ...baseRule, recipientId: '333' };
    const result = removeAlertRule([baseRule, otherRecipient], baseRule);
    assert.equal(result.removed, true);
    assert.deepEqual(result.rules, [otherRecipient]);
});

test('flattenDiscordMessage includes visible embed labels and values', () => {
    const flattened = flattenDiscordMessage({
        content: '',
        embeds: [{
            title: '[Exception]',
            fields: [{ name: 'Message', value: 'Contest submission failed' }]
        }]
    });
    assert.match(flattened, /\[Exception\]/);
    assert.match(flattened, /Message/);
    assert.match(flattened, /Contest submission failed/);
});

test('findMatchingAlertRules is case-insensitive and channel-scoped', () => {
    const otherChannel = { ...baseRule, channelId: '999' };
    const matches = findMatchingAlertRules([baseRule, otherChannel], {
        channelId: '111',
        content: '',
        embeds: [{ fields: [{ name: 'Message', value: 'WEBSOCKET IS ALREADY CLOSED' }] }]
    });
    assert.deepEqual(matches, [baseRule]);
});

test('alert rules round-trip through the Discord config message description', () => {
    assert.deepEqual(deserializeAlertRules(serializeAlertRules([baseRule])), [baseRule]);
});
