const assert = require('node:assert/strict');
const test = require('node:test');

const { DEFAULT_ROUTES, addMissingRoutes } = require('../routes');

test('thumbs-up approvals default to the permanent boards channel', () => {
    assert.equal(DEFAULT_ROUTES.thumbs.targetChannelName, '🎨〢boards');
    assert.deepEqual(
        DEFAULT_ROUTES.thumbs.sourceChannelNames,
        ['raw-submissions', 'raw-picasso', 's2j']
    );
});

test('Picasso approvals listen only in raw-picasso and default to the August target', () => {
    assert.deepEqual(DEFAULT_ROUTES.picasso, {
        emoji: '🎨',
        sourceChannelNames: ['raw-picasso'],
        targetChannelName: 'picasso-volcano-aug26',
        targetChannelId: null
    });
});

test('an existing config gains Picasso without overwriting live targets', () => {
    const existing = {
        routes: {
            star: {
                emoji: '⭐',
                sourceChannelNames: ['raw-submissions'],
                targetChannelName: 'live-regular-target',
                targetChannelId: '123'
            },
            thumbs: {
                emoji: '👍',
                sourceChannelNames: ['raw-submissions', 's2j'],
                targetChannelName: 'live-boards-target',
                targetChannelId: '456'
            }
        },
        adminUserIds: ['owner']
    };

    const result = addMissingRoutes(existing);

    assert.equal(result.changed, true);
    assert.equal(result.config.routes.star.targetChannelId, '123');
    assert.equal(result.config.routes.thumbs.targetChannelId, '456');
    assert.deepEqual(result.config.routes.picasso, DEFAULT_ROUTES.picasso);
    assert.equal(existing.routes.picasso, undefined);
});

test('a fully current config is returned unchanged', () => {
    const current = {
        routes: structuredClone(DEFAULT_ROUTES),
        adminUserIds: []
    };

    const result = addMissingRoutes(current);

    assert.equal(result.changed, false);
    assert.deepEqual(result.config, current);
});

test('an existing config gains new source channels without overwriting its live target', () => {
    const current = {
        routes: structuredClone(DEFAULT_ROUTES),
        adminUserIds: []
    };
    current.routes.thumbs.sourceChannelNames = ['raw-submissions', 's2j'];
    current.routes.thumbs.targetChannelName = 'live-boards-target';
    current.routes.thumbs.targetChannelId = '456';

    const result = addMissingRoutes(current);

    assert.equal(result.changed, true);
    assert.deepEqual(
        result.config.routes.thumbs.sourceChannelNames,
        ['raw-submissions', 's2j', 'raw-picasso']
    );
    assert.equal(result.config.routes.thumbs.targetChannelName, 'live-boards-target');
    assert.equal(result.config.routes.thumbs.targetChannelId, '456');
});
