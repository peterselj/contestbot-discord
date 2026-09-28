const test = require('node:test');
const assert = require('node:assert/strict');
const {
    commandAllowedInGuild,
    DOODLE_BOARDERS_GUILD_ID,
    DOODLE_BOARD_DEVS_GUILD_ID
} = require('../guilds');

test('Doodle Board commands are unavailable in Doodle Board Devs', () => {
    assert.equal(commandAllowedInGuild('cleanup-old-threads', DOODLE_BOARDERS_GUILD_ID), true);
    assert.equal(commandAllowedInGuild('cleanup-old-threads', DOODLE_BOARD_DEVS_GUILD_ID), false);
    assert.equal(commandAllowedInGuild('ban-permanent', DOODLE_BOARD_DEVS_GUILD_ID), false);
    assert.equal(commandAllowedInGuild('known-bad-add', DOODLE_BOARDERS_GUILD_ID), true);
    assert.equal(commandAllowedInGuild('known-bad-add', DOODLE_BOARD_DEVS_GUILD_ID), false);
});

test('alert commands are unavailable in Doodle Boarders', () => {
    assert.equal(commandAllowedInGuild('alert-add', DOODLE_BOARD_DEVS_GUILD_ID), true);
    assert.equal(commandAllowedInGuild('alert-add', DOODLE_BOARDERS_GUILD_ID), false);
    assert.equal(commandAllowedInGuild('inspect-message', DOODLE_BOARDERS_GUILD_ID), false);
});

test('unknown commands fail closed in every server', () => {
    assert.equal(commandAllowedInGuild('future-command', DOODLE_BOARDERS_GUILD_ID), false);
    assert.equal(commandAllowedInGuild('future-command', DOODLE_BOARD_DEVS_GUILD_ID), false);
});
