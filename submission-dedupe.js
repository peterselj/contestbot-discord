const DEDUPE_METADATA_PREFIX = 'contestbot-dedupe:v1:';
const DEFAULT_TTL_MS = 45 * 24 * 60 * 60 * 1000;
const DEDUPE_SOURCE_CHANNEL_NAMES = new Set(['raw-submissions', 'raw-picasso', 's2j']);

class ExactImageIndex {
    constructor({ ttlMs = DEFAULT_TTL_MS } = {}) {
        this.ttlMs = ttlMs;
        this.entries = new Map();
    }

    prune(now = Date.now()) {
        for (const [fingerprint, entry] of this.entries) {
            if (now - entry.firstSeenAtMs >= this.ttlMs) {
                this.entries.delete(fingerprint);
            }
        }
    }

    observe(fingerprint, observation, now = Date.now()) {
        this.prune(now);
        const existing = this.entries.get(fingerprint);
        if (existing) {
            return { duplicate: true, first: existing };
        }

        const stored = { ...observation, firstSeenAtMs: now };
        this.entries.set(fingerprint, stored);
        return { duplicate: false, first: stored };
    }

    size(now = Date.now()) {
        this.prune(now);
        return this.entries.size;
    }
}

function isDedupeSourceName(channelName) {
    return DEDUPE_SOURCE_CHANNEL_NAMES.has(channelName);
}

function encodeDedupeMetadata(metadata) {
    const json = JSON.stringify(metadata);
    return `${DEDUPE_METADATA_PREFIX}${Buffer.from(json, 'utf8').toString('base64url')}`;
}

function decodeDedupeMetadata(value) {
    if (typeof value !== 'string' || !value.startsWith(DEDUPE_METADATA_PREFIX)) return null;
    try {
        const encoded = value.slice(DEDUPE_METADATA_PREFIX.length);
        const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
        if (
            parsed?.version !== 1 ||
            typeof parsed.sourceChannelId !== 'string' ||
            typeof parsed.sourceChannelName !== 'string' ||
            typeof parsed.sourceMessageId !== 'string' ||
            typeof parsed.submitterUserId !== 'string' ||
            !isDedupeSourceName(parsed.sourceChannelName)
        ) return null;
        return parsed;
    } catch {
        return null;
    }
}

function metadataFromMessage(message, botUserId, dupesChannelId) {
    if (message?.author?.id !== botUserId) return null;
    const parentId = message.channel?.parentId ?? message.channel?.parent?.id;
    const inTrustedChannel = parentId === dupesChannelId || message.channel?.id === dupesChannelId;
    const isRestoredSource = isDedupeSourceName(message.channel?.parent?.name ?? message.channel?.name);
    if (!inTrustedChannel && !isRestoredSource) return null;

    for (const embed of message.embeds ?? []) {
        const metadata = decodeDedupeMetadata(embed.footer?.text);
        if (metadata) return metadata;
    }
    return null;
}

function validateKnownImageRules(document, fingerprintVersion) {
    if (!document || document.fingerprintVersion !== fingerprintVersion || !Array.isArray(document.images)) {
        throw new Error('Known-image rules have an invalid fingerprint version or images list.');
    }

    const rules = new Map();
    for (const image of document.images) {
        if (!/^[a-f0-9]{64}$/i.test(image.sha256 ?? '')) {
            throw new Error(`Known-image rule "${image.label ?? 'unknown'}" has an invalid SHA-256.`);
        }
        if (typeof image.label !== 'string' || !image.label.trim()) {
            throw new Error('Known-image rules require a label.');
        }
        if (!['quarantine', 'delete'].includes(image.action)) {
            throw new Error(`Known-image rule "${image.label}" has an invalid action.`);
        }
        rules.set(`${fingerprintVersion}:${image.sha256.toLowerCase()}`, {
            label: image.label.trim(),
            action: image.action
        });
    }
    return rules;
}

module.exports = {
    DEDUPE_METADATA_PREFIX,
    DEDUPE_SOURCE_CHANNEL_NAMES,
    DEFAULT_TTL_MS,
    ExactImageIndex,
    decodeDedupeMetadata,
    encodeDedupeMetadata,
    isDedupeSourceName,
    metadataFromMessage,
    validateKnownImageRules
};
