const DOODLE_BOARDERS_GUILD_ID = '1293727489088290816';
const DOODLE_BOARD_DEVS_GUILD_ID = '1470133337891930197';

const DOODLE_BOARD_COMMAND_NAMES = new Set([
    'set-star-target',
    'set-thumbs-target',
    'set-picasso-target',
    'get-targets',
    'status',
    'cleanup-old-threads',
    'known-bad-add',
    'known-bad-list',
    'known-bad-revoke',
    'review-submission',
    'ban-status',
    'ban-until',
    'ban-extend',
    'ban-clear-temporary',
    'ban-permanent',
    'ban-remove-permanent'
]);

const DOODLE_BOARD_DEVS_COMMAND_NAMES = new Set([
    'inspect-message',
    'alert-add',
    'alert-remove',
    'alert-list',
    'alert-test'
]);

function commandAllowedInGuild(commandName, guildId) {
    if (DOODLE_BOARD_COMMAND_NAMES.has(commandName)) return guildId === DOODLE_BOARDERS_GUILD_ID;
    if (DOODLE_BOARD_DEVS_COMMAND_NAMES.has(commandName)) return guildId === DOODLE_BOARD_DEVS_GUILD_ID;
    return false;
}

module.exports = {
    commandAllowedInGuild,
    DOODLE_BOARD_COMMAND_NAMES,
    DOODLE_BOARD_DEVS_COMMAND_NAMES,
    DOODLE_BOARDERS_GUILD_ID,
    DOODLE_BOARD_DEVS_GUILD_ID
};
