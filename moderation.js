const { randomUUID } = require('crypto');
const { DOODLE_BOARDERS_GUILD_ID } = require('./guilds');
const { BLOCKED_BOARDS_CHANNEL_ID } = require('./gallery-safety-channels');

const UNITY_PROJECT_ID = '78bb0c7c-645b-4cb2-ae06-d51d5c93420b';
const UNITY_ENVIRONMENT_IDS = {
    dev: 'e95188de-e280-45b7-b0e8-811ed405833f',
    production: 'cef86e19-3bef-4090-b068-d91a95e96acf'
};
const MODERATION_CHANNEL_ID = '1528581029651288244';
const ADDITIONAL_MODERATION_CHANNEL_NAMES = new Set([
    'raw-submissions',
    'raw-picasso',
    's2j'
]);
const MODERATION_USER_IDS = new Set([
    '213304642925363202',
    '1293731107459829851'
]);
const MODERATION_ROLE_ID = '1415893571151724586';
const MODERATION_KEYS = ['tempBanUntilV2', 'permaBan'];
const MODERATION_COMMAND_NAMES = new Set([
    'ban-status',
    'ban-until',
    'ban-extend',
    'ban-clear-temporary',
    'ban-permanent',
    'ban-remove-permanent'
]);

function decodeCloudSaveValue(value) {
    if (typeof value !== 'string') return value ?? null;
    try {
        return JSON.parse(value);
    } catch {
        return value;
    }
}

function normalizeRoleIds(roleIds) {
    if (!roleIds) return [];
    if (Array.isArray(roleIds)) return roleIds;
    if (roleIds.cache?.keys) return [...roleIds.cache.keys()];
    if (roleIds.keys) return [...roleIds.keys()];
    return [];
}

function isModerationChannel({ guildId, channelId, channelName }) {
    return guildId === DOODLE_BOARDERS_GUILD_ID &&
        (channelId === MODERATION_CHANNEL_ID ||
            channelId === BLOCKED_BOARDS_CHANNEL_ID ||
            ADDITIONAL_MODERATION_CHANNEL_NAMES.has(channelName));
}

function isModerationOwner({ userId, roleIds }) {
    return MODERATION_USER_IDS.has(userId) ||
        normalizeRoleIds(roleIds).includes(MODERATION_ROLE_ID);
}

function authorizeModerationCommand({ userId, roleIds, guildId, channelId, channelName }) {
    if (guildId !== DOODLE_BOARDERS_GUILD_ID) {
        return { allowed: false, message: 'Moderation commands are only available in Doodle Boarders.' };
    }

    if (!isModerationChannel({ guildId, channelId, channelName })) {
        const additionalChannels = [
            `<#${BLOCKED_BOARDS_CHANNEL_ID}>`,
            ...[...ADDITIONAL_MODERATION_CHANNEL_NAMES]
                .map(name => `#${name}`)
        ]
            .join(', ');
        return {
            allowed: false,
            message: `Moderation commands can only be used in <#${MODERATION_CHANNEL_ID}>, ${additionalChannels}.`
        };
    }

    if (!isModerationOwner({ userId, roleIds })) {
        return { allowed: false, message: 'This moderation command requires owner authorization.' };
    }

    return { allowed: true };
}

function parseEnvironment(environmentName) {
    if (!Object.hasOwn(UNITY_ENVIRONMENT_IDS, environmentName)) {
        throw new Error('UNITY_ENVIRONMENT must be set to dev or production.');
    }
    return {
        name: environmentName,
        id: UNITY_ENVIRONMENT_IDS[environmentName]
    };
}

function getNewYorkMidnightUtc(dateText) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateText || '');
    if (!match) throw new Error('Date must use YYYY-MM-DD format.');

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const calendarCheck = new Date(Date.UTC(year, month - 1, day));
    if (
        calendarCheck.getUTCFullYear() !== year ||
        calendarCheck.getUTCMonth() !== month - 1 ||
        calendarCheck.getUTCDate() !== day
    ) {
        throw new Error('Date must be a real calendar date.');
    }

    const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23'
    });
    const tentativeUtc = Date.UTC(year, month - 1, day);
    const parts = Object.fromEntries(
        formatter.formatToParts(new Date(tentativeUtc))
            .filter(part => part.type !== 'literal')
            .map(part => [part.type, Number(part.value)])
    );
    const representedAsUtc = Date.UTC(
        parts.year,
        parts.month - 1,
        parts.day,
        parts.hour,
        parts.minute,
        parts.second
    );
    const zoneOffsetMs = representedAsUtc - tentativeUtc;
    const result = new Date(tentativeUtc - zoneOffsetMs);

    const verification = Object.fromEntries(
        formatter.formatToParts(result)
            .filter(part => part.type !== 'literal')
            .map(part => [part.type, Number(part.value)])
    );
    if (
        verification.year !== year || verification.month !== month || verification.day !== day ||
        verification.hour !== 0 || verification.minute !== 0 || verification.second !== 0
    ) {
        throw new Error('Could not convert that date to midnight America/New_York.');
    }

    return result.toISOString();
}

function parseExpiry(value) {
    if (!value) return null;
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function basicAuthorization(keyId, secret) {
    const normalizedKeyId = typeof keyId === 'string' ? keyId.trim() : '';
    const normalizedSecret = typeof secret === 'string' ? secret.trim() : '';
    if (!normalizedKeyId || !normalizedSecret) {
        throw new Error('Unity service-account credentials are not configured.');
    }
    return `Basic ${Buffer.from(`${normalizedKeyId}:${normalizedSecret}`, 'utf8').toString('base64')}`;
}

function canonicalAction(commandName) {
    const actions = {
        'ban-until': 'set-until',
        'ban-extend': 'extend',
        'ban-clear-temporary': 'clear',
        'ban-permanent': 'permanent',
        'ban-remove-permanent': 'remove-permanent'
    };
    return actions[commandName] ?? commandName;
}

function formatAuditValue(value) {
    if (value == null || value === '') return '';
    if (value === true) return 'True';
    if (value === false) return 'False';
    return String(value);
}

function safeAuditText(value, maxLength = 500) {
    return String(value ?? '')
        .replaceAll('`', 'ˋ')
        .replaceAll('@', '＠')
        .slice(0, maxLength);
}

class UnityModerationClient {
    constructor({
        environment,
        keyId,
        secret,
        fetchImpl = fetch,
        now = () => new Date(),
        uuid = randomUUID,
        onStage = () => {}
    }) {
        this.environment = parseEnvironment(environment);
        this.authorization = basicAuthorization(keyId, secret);
        this.fetch = fetchImpl;
        this.now = now;
        this.uuid = uuid;
        this.onStage = onStage;
    }

    playerItemsUrl(playerId, keys = [], protectedData = true) {
        const encodedPlayerId = encodeURIComponent(playerId);
        const url = new URL(
            `https://services.api.unity.com/cloud-save/v1/data/projects/${UNITY_PROJECT_ID}` +
            `/environments/${this.environment.id}/players/${encodedPlayerId}` +
            `${protectedData ? '/protected' : ''}/items`
        );
        for (const key of keys) url.searchParams.append('keys', key);
        return url;
    }

    async unityRequest(url, options = {}) {
        const response = await this.fetch(url, {
            ...options,
            headers: {
                Authorization: this.authorization,
                ...(options.body ? { 'Content-Type': 'application/json' } : {}),
                ...options.headers
            },
            signal: options.signal ?? AbortSignal.timeout(20000)
        });
        if (!response.ok) {
            const detail = (await response.text()).slice(0, 500);
            throw new Error(`Unity Cloud Save returned HTTP ${response.status}${detail ? `: ${detail}` : ''}`);
        }
        if (response.status === 204) return null;
        const text = await response.text();
        return text ? JSON.parse(text) : null;
    }

    async readItems(playerId, keys, protectedData = true) {
        const payload = await this.unityRequest(this.playerItemsUrl(playerId, keys, protectedData));
        const items = payload?.results ?? payload?.Results;
        if (!Array.isArray(items)) throw new Error('Cloud Save returned an unreadable item list.');
        return new Map(items.map(item => [item.key ?? item.Key, {
            value: decodeCloudSaveValue(item.value ?? item.Value),
            writeLock: item.writeLock ?? item.WriteLock
        }]));
    }

    async readSnapshot(playerId) {
        const items = await this.readItems(playerId, MODERATION_KEYS);
        const permanent = items.get('permaBan')?.value;
        const timeout = items.get('tempBanUntilV2')?.value;
        if ((permanent != null && typeof permanent !== 'boolean') ||
            (timeout != null && typeof timeout !== 'string')) {
            throw new Error('Protected moderation state has an unreadable value.');
        }
        const profile = await this.readItems(playerId, ['oculusId'], false);
        const state = {
            oculusId: profile.get('oculusId')?.value ?? null,
            tempBanUntilV2: items.get('tempBanUntilV2')?.value ?? null,
            permaBan: items.get('permaBan')?.value ?? null
        };
        return { state, items };
    }

    async readState(playerId) {
        return (await this.readSnapshot(playerId)).state;
    }

    async writeKey(playerId, key, value, writeLock, protectedData = true) {
        const item = { key, value };
        if (writeLock != null) item.writeLock = writeLock;
        await this.unityRequest(this.playerItemsUrl(playerId, [], protectedData), {
            method: 'POST',
            body: JSON.stringify(item)
        });
    }

    async mirrorKey(playerId, key, value) {
        // Read the mirror version first so a newer backend mirror wins a race.
        const legacy = await this.readItems(playerId, [key], false);
        const authority = await this.readItems(playerId, [key]);
        if (authority.get(key)?.value !== value) {
            throw new Error('Protected state changed before compatibility mirroring.');
        }
        if (legacy.get(key)?.value !== value) {
            if (legacy.has(key) && legacy.get(key).writeLock == null) {
                throw new Error('Default mirror has no write lock.');
            }
            await this.writeKey(playerId, key, value, legacy.get(key)?.writeLock, false);
        }
        const verified = await this.readItems(playerId, [key], false);
        if (verified.get(key)?.value !== value) throw new Error('Default mirror read-back differed.');
    }

    async emitAdjustmentEvent({
        playerId,
        oculusId,
        action,
        previousValue,
        newValue,
        reason,
        moderationCaseId
    }) {
        const now = this.now();
        const timestamp = now.toISOString().replace('T', ' ').replace('Z', ' +00:00');
        const payload = {
            eventName: 'moderationBanAdjusted',
            userID: oculusId || playerId,
            unityPlayerID: playerId,
            eventUUID: this.uuid(),
            eventTimestamp: timestamp,
            eventParams: {
                moderationCaseId,
                targetUnityPlayerId: playerId,
                targetOculusId: oculusId || '',
                deploymentEnvironment: this.environment.name,
                moderationSource: 'manual_admin',
                moderationAction: action,
                previousBanValue: formatAuditValue(previousValue),
                newBanValue: formatAuditValue(newValue),
                adjustmentReason: reason
            }
        };
        const response = await this.fetch(
            `https://collect.analytics.unity3d.com/api/analytics/collect/v1/projects/${UNITY_PROJECT_ID}` +
            `/environments/${this.environment.name}`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
                signal: AbortSignal.timeout(15000)
            }
        );
        if (response.status !== 204) {
            throw new Error(`Unity Analytics returned HTTP ${response.status}`);
        }
    }

    async applyCommand({ commandName, playerId, date, days, reason, expectedState }) {
        if (typeof playerId !== 'string' || !playerId.trim()) throw new Error('Player ID is required.');
        if (typeof reason !== 'string' || !reason.trim()) throw new Error('Reason cannot be blank.');
        this.onStage('pre-read-start');
        const { state: before, items } = await this.readSnapshot(playerId);
        this.onStage('pre-read-complete');
        if (expectedState && (before.tempBanUntilV2 !== expectedState.tempBanUntilV2 ||
            before.permaBan !== expectedState.permaBan)) {
            throw new Error('The ban changed after you opened this review. Reopen the review and try again.');
        }
        let key;
        let value;

        switch (commandName) {
            case 'ban-until':
                key = 'tempBanUntilV2';
                value = getNewYorkMidnightUtc(date);
                break;
            case 'ban-extend': {
                if (expectedState && before.permaBan === true) {
                    throw new Error('This player already has a permanent ban.');
                }
                if (!Number.isInteger(days) || days <= 0) throw new Error('Days must be a positive integer.');
                const currentExpiry = parseExpiry(before.tempBanUntilV2);
                if (!currentExpiry) {
                    throw new Error('The current temporary ban expiry is missing or unreadable; use /ban-until instead.');
                }
                const baseline = Math.max(currentExpiry.getTime(), this.now().getTime());
                value = new Date(baseline + days * 24 * 60 * 60 * 1000).toISOString();
                key = 'tempBanUntilV2';
                break;
            }
            case 'ban-clear-temporary':
                key = 'tempBanUntilV2';
                value = '';
                break;
            case 'ban-permanent':
                key = 'permaBan';
                value = true;
                break;
            case 'ban-remove-permanent':
                key = 'permaBan';
                value = false;
                break;
            default:
                throw new Error(`Unsupported moderation command: ${commandName}`);
        }

        const previousValue = before[key];
        if (items.has(key) && items.get(key).writeLock == null) {
            throw new Error('Protected state has no write lock; run /ban-status before retrying.');
        }
        this.onStage('write-start', { key });
        try {
            await this.writeKey(playerId, key, value, items.get(key)?.writeLock);
        } catch (error) {
            this.onStage('write-unconfirmed', { key, error: error.message });
            throw new Error(
                'Cloud Save did not confirm whether the write was accepted. ' +
                `Do not retry this command; run /ban-status first. ${error.message}`
            );
        }
        this.onStage('write-accepted', { key });
        let after;
        try {
            this.onStage('verification-read-start', { key });
            after = await this.readState(playerId);
            this.onStage('verification-read-complete', { key });
        } catch (error) {
            throw new Error(
                `Cloud Save accepted the write, but read-back failed. Do not retry this command; ` +
                `run /ban-status first. ${error.message}`
            );
        }
        if (after[key] !== value) {
            throw new Error(
                `Cloud Save accepted the write, but ${key} did not verify. ` +
                'Do not retry this command; run /ban-status first.'
            );
        }

        try {
            this.onStage('mirror-start', { key });
            await this.mirrorKey(playerId, key, value);
            this.onStage('mirror-verified', { key });
        } catch (error) {
            throw new Error(
                'Protected moderation was verified, but the Default compatibility mirror is incomplete or unconfirmed. ' +
                `Do not retry this command; run /ban-status first. ${error.message}`
            );
        }

        const moderationCaseId = this.uuid().replaceAll('-', '');
        let analyticsWarning = null;
        try {
            this.onStage('analytics-start');
            await this.emitAdjustmentEvent({
                playerId,
                oculusId: after.oculusId || before.oculusId,
                action: canonicalAction(commandName),
                previousValue,
                newValue: value,
                reason,
                moderationCaseId
            });
            this.onStage('analytics-complete');
        } catch (error) {
            analyticsWarning = error.message;
            this.onStage('analytics-warning', { error: error.message });
        }

        return {
            before,
            after,
            key,
            value,
            previousValue,
            moderationCaseId,
            analyticsWarning
        };
    }
}

function formatModerationState(playerId, state, environment) {
    const permanentState = state.permaBan == null
        ? 'not set'
        : state.permaBan === true ? 'yes' : 'no';
    return [
        `**Unity Player ID:** \`${playerId}\``,
        `**Oculus ID:** ${state.oculusId ? `\`${state.oculusId}\`` : 'not indexed'}`,
        `**Temporary ban until:** ${state.tempBanUntilV2 ? `\`${state.tempBanUntilV2}\`` : 'none'}`,
        `**Permanent ban:** ${permanentState}`,
        `**Environment:** \`${environment}\``
    ].join('\n');
}

function formatModerationAudit({
    interactionId,
    actorId,
    commandName,
    playerId,
    result,
    reason,
    environment
}) {
    const previousValue = formatAuditValue(result.previousValue) || '(empty)';
    const newValue = formatAuditValue(result.value) || '(empty)';
    const analyticsState = result.analyticsWarning
        ? `warning: ${safeAuditText(result.analyticsWarning, 250)}`
        : 'submitted';
    const oculusId = result.after.oculusId
        ? `\`${safeAuditText(result.after.oculusId, 128)}\``
        : 'not indexed';

    return [
        '🛡️ **ContestBot moderation audit**',
        `**Case:** \`${safeAuditText(result.moderationCaseId, 64)}\``,
        `**Command:** \`/${safeAuditText(commandName, 40)}\``,
        `**Moderator:** <@${actorId}> (\`${actorId}\`)`,
        `**Unity Player ID:** \`${safeAuditText(playerId, 128)}\``,
        `**Oculus ID:** ${oculusId}`,
        `**Changed key:** \`${safeAuditText(result.key, 64)}\``,
        `**Previous:** \`${safeAuditText(previousValue)}\``,
        `**New:** \`${safeAuditText(newValue)}\``,
        `**Reason:** ${safeAuditText(reason)}`,
        `**Environment:** \`${safeAuditText(environment, 32)}\``,
        `**Analytics:** ${analyticsState}`,
        `**Discord interaction:** \`${safeAuditText(interactionId, 64)}\``
    ].join('\n');
}

module.exports = {
    ADDITIONAL_MODERATION_CHANNEL_NAMES,
    MODERATION_CHANNEL_ID,
    MODERATION_COMMAND_NAMES,
    MODERATION_ROLE_ID,
    MODERATION_USER_IDS,
    UnityModerationClient,
    authorizeModerationCommand,
    basicAuthorization,
    decodeCloudSaveValue,
    formatModerationAudit,
    formatModerationState,
    getNewYorkMidnightUtc,
    isModerationOwner,
    isModerationChannel,
    parseEnvironment,
    UNITY_PROJECT_ID
};
