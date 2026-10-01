const { createHash, randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const sharp = require('sharp');

const { DOODLE_BOARDERS_GUILD_ID } = require('./guilds');
const { KNOWN_BAD_INBOX_CHANNEL_ID } = require('./gallery-safety-channels');
const {
    UNITY_PROJECT_ID,
    basicAuthorization,
    decodeCloudSaveValue,
    isModerationOwner,
    parseEnvironment
} = require('./moderation');

const CANONICALIZATION_VERSION = 1;
const MANIFEST_SCHEMA_VERSION = 1;
const REGISTRY_SCHEMA_VERSION = 1;
const REGISTRY_CUSTOM_ID = 'gallery-upload-safety';
const REGISTRY_KEY = 'registry';
// Match the saved gallery PNG, not the differently sized live canvas texture.
const EXPECTED_BOARD_WIDTH = 4096;
const EXPECTED_BOARD_HEIGHT = 2048;
const MAX_PNG_BYTES = 12 * 1024 * 1024;
const DIGEST_MAGIC = Buffer.from('DoodleBoardGalleryPixels\0', 'ascii');
// The initial registry has no write lock yet. Serialize owner mutations within
// the single bot process so two first approvals cannot overwrite one another.
let registryUpdateQueue = Promise.resolve();

const GALLERY_SAFETY_COMMAND_NAMES = new Set([
    'known-bad-add',
    'known-bad-list',
    'known-bad-revoke'
]);

function computeCanonicalDigest(width, height, topToBottomRgba) {
    if (!Number.isSafeInteger(width) || width <= 0) {
        throw new TypeError('width must be a positive integer');
    }
    if (!Number.isSafeInteger(height) || height <= 0) {
        throw new TypeError('height must be a positive integer');
    }

    const pixels = Buffer.from(topToBottomRgba);
    if (pixels.length !== width * height * 4) {
        throw new RangeError('RGBA byte count does not match the supplied dimensions');
    }

    const header = Buffer.alloc(DIGEST_MAGIC.length + 12);
    DIGEST_MAGIC.copy(header);
    header.writeUInt32BE(CANONICALIZATION_VERSION, DIGEST_MAGIC.length);
    header.writeUInt32BE(width, DIGEST_MAGIC.length + 4);
    header.writeUInt32BE(height, DIGEST_MAGIC.length + 8);

    return createHash('sha256')
        .update(header)
        .update(pixels)
        .digest('hex');
}

async function decodeCanonicalPng(pngBytes, {
    expectedWidth = EXPECTED_BOARD_WIDTH,
    expectedHeight = EXPECTED_BOARD_HEIGHT
} = {}) {
    const source = Buffer.from(pngBytes);
    if (source.length === 0 || source.length > MAX_PNG_BYTES) {
        throw new Error(`PNG must be between 1 byte and ${MAX_PNG_BYTES} bytes.`);
    }

    const image = sharp(source, {
        limitInputPixels: EXPECTED_BOARD_WIDTH * EXPECTED_BOARD_HEIGHT,
        sequentialRead: true
    });
    const metadata = await image.metadata();
    if (metadata.format !== 'png') {
        throw new Error('The proposed reference must be a PNG.');
    }
    if ((metadata.pages ?? 1) !== 1) {
        throw new Error('Animated or multi-page PNGs are not supported.');
    }

    const { data, info } = await image
        .toColourspace('srgb')
        .ensureAlpha()
        .raw({ depth: 'uchar' })
        .toBuffer({ resolveWithObject: true });

    if ((expectedWidth != null && info.width !== expectedWidth) ||
        (expectedHeight != null && info.height !== expectedHeight)) {
        throw new Error(
            `Expected a ${expectedWidth}x${expectedHeight} Doodle Board PNG; received ${info.width}x${info.height}.`
        );
    }
    if (info.channels !== 4) {
        throw new Error(`Expected RGBA pixels; decoder returned ${info.channels} channels.`);
    }

    return {
        width: info.width,
        height: info.height,
        rgba: data,
        digest: computeCanonicalDigest(info.width, info.height, data)
    };
}

function authorizeGallerySafetyCommand({ guildId, channelId, parentChannelId, userId, roleIds }) {
    if (guildId !== DOODLE_BOARDERS_GUILD_ID) {
        return { allowed: false, message: 'Known-bad controls are only available in Doodle Boarders.' };
    }
    if (channelId !== KNOWN_BAD_INBOX_CHANNEL_ID &&
        parentChannelId !== KNOWN_BAD_INBOX_CHANNEL_ID) {
        return {
            allowed: false,
            message: `Known-bad controls can only be used in <#${KNOWN_BAD_INBOX_CHANNEL_ID}>.`
        };
    }
    if (!isModerationOwner({ userId, roleIds })) {
        return { allowed: false, message: 'Known-bad controls require the owner role.' };
    }
    return { allowed: true };
}

function createEmptyRegistry() {
    return {
        schemaVersion: REGISTRY_SCHEMA_VERSION,
        manifestVersion: 1,
        references: [],
        audit: []
    };
}

function normalizeRegistry(value) {
    const registry = decodeCloudSaveValue(value);
    if (registry == null) return createEmptyRegistry();
    if (registry.schemaVersion !== REGISTRY_SCHEMA_VERSION ||
        !Number.isSafeInteger(registry.manifestVersion) || registry.manifestVersion < 1 ||
        !Array.isArray(registry.references) || !Array.isArray(registry.audit)) {
        throw new Error('The gallery-safety registry has an unsupported or invalid schema.');
    }
    return structuredClone(registry);
}

function buildManifest(registry) {
    const normalized = normalizeRegistry(registry);
    return {
        schemaVersion: MANIFEST_SCHEMA_VERSION,
        canonicalizationVersion: CANONICALIZATION_VERSION,
        manifestVersion: normalized.manifestVersion,
        entries: normalized.references
            .filter(reference => reference.active)
            .map(reference => ({
                referenceId: reference.referenceId,
                sha256: reference.sha256
            }))
            .sort((left, right) => left.referenceId.localeCompare(right.referenceId))
    };
}

class UnityGallerySafetyRegistryClient {
    constructor({
        environment,
        keyId,
        secret,
        fetchImpl = fetch,
        now = () => new Date(),
        uuid = randomUUID
    }) {
        this.environment = parseEnvironment(environment);
        this.authorization = basicAuthorization(keyId, secret);
        this.fetch = fetchImpl;
        this.now = now;
        this.uuid = uuid;
    }

    registryUrl() {
        return new URL(
            `https://services.api.unity.com/cloud-save/v1/data/projects/${UNITY_PROJECT_ID}` +
            `/environments/${this.environment.id}/custom/${REGISTRY_CUSTOM_ID}/private/items`
        );
    }

    async unityRequest(url, options = {}, allowedStatuses = []) {
        const response = await this.fetch(url, {
            ...options,
            headers: {
                Authorization: this.authorization,
                ...(options.body ? { 'Content-Type': 'application/json' } : {}),
                ...options.headers
            },
            signal: options.signal ?? AbortSignal.timeout(20000)
        });
        if (!response.ok && !allowedStatuses.includes(response.status)) {
            const detail = (await response.text()).slice(0, 500);
            const error = new Error(
                `Unity Cloud Save returned HTTP ${response.status}${detail ? `: ${detail}` : ''}`
            );
            error.status = response.status;
            throw error;
        }
        if (response.status === 204 || response.status === 404) {
            return { status: response.status, data: null };
        }
        const text = await response.text();
        return { status: response.status, data: text ? JSON.parse(text) : null };
    }

    async readRegistry() {
        const url = this.registryUrl();
        url.searchParams.append('keys', REGISTRY_KEY);
        const response = await this.unityRequest(url, {}, [404]);
        if (response.status !== 404 && !Array.isArray(response.data?.results)) {
            throw new Error('Cloud Save returned an unreadable gallery-safety registry response.');
        }
        const item = response.data?.results?.find(result => (result.key ?? result.Key) === REGISTRY_KEY);
        if (!item) {
            return { registry: createEmptyRegistry(), writeLock: null };
        }
        const writeLock = item.writeLock ?? item.WriteLock;
        if (!writeLock) {
            throw new Error('The existing gallery-safety registry has no write lock; no changes were made.');
        }
        return {
            registry: normalizeRegistry(item.value ?? item.Value),
            writeLock
        };
    }

    async writeRegistry(registry, writeLock) {
        const body = {
            key: REGISTRY_KEY,
            value: normalizeRegistry(registry)
        };
        if (writeLock) body.writeLock = writeLock;
        await this.unityRequest(this.registryUrl(), {
            method: 'POST',
            body: JSON.stringify(body)
        });
    }

    updateRegistry(mutate) {
        const result = registryUpdateQueue.then(() => this.updateRegistrySerialized(mutate));
        registryUpdateQueue = result.catch(() => undefined);
        return result;
    }

    async updateRegistrySerialized(mutate) {
        let lastConflict = null;
        for (let attempt = 0; attempt < 3; attempt++) {
            const { registry, writeLock } = await this.readRegistry();
            const outcome = mutate(registry);
            if (!outcome.changed) return { registry, ...outcome };

            try {
                await this.writeRegistry(registry, writeLock);
            } catch (error) {
                if (error.status !== 409) {
                    throw new Error(
                        'Cloud Save did not confirm the registry write. Run /known-bad-list before retrying. ' +
                        error.message
                    );
                }
                lastConflict = error;
                continue;
            }

            try {
                const { registry: verified } = await this.readRegistry();
                // Cloud Save can reorder object keys; compare values, retaining array order and types.
                if (!isDeepStrictEqual(verified, registry)) {
                    throw new Error('The saved registry differs from the requested change.');
                }
            } catch (error) {
                throw new Error(
                    'Cloud Save accepted the write, but read-back did not verify it. ' +
                    'Run /known-bad-list before retrying. ' + error.message
                );
            }
            return { registry, ...outcome };
        }
        throw new Error(`Gallery-safety registry changed repeatedly; try the command again. ${lastConflict?.message ?? ''}`);
    }

    async addReference({ digest, actorId, sourceChannelId, sourceMessageId }) {
        if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('Reference digest is invalid.');
        return this.updateRegistry(registry => {
            const now = this.now().toISOString();
            let reference = registry.references.find(item => item.sha256 === digest);
            if (reference?.active) {
                return { changed: false, reference, alreadyActive: true };
            }

            if (reference) {
                reference.active = true;
                reference.addedAt = now;
                reference.addedBy = actorId;
                reference.sourceChannelId = sourceChannelId;
                reference.sourceMessageId = sourceMessageId;
                delete reference.revokedAt;
                delete reference.revokedBy;
                delete reference.revocationReason;
            } else {
                reference = {
                    referenceId: `ref-${this.uuid()}`,
                    sha256: digest,
                    active: true,
                    addedAt: now,
                    addedBy: actorId,
                    sourceChannelId,
                    sourceMessageId
                };
                registry.references.push(reference);
            }

            registry.manifestVersion++;
            registry.audit.push({
                action: 'add',
                referenceId: reference.referenceId,
                actorId,
                at: now,
                sourceChannelId,
                sourceMessageId,
                manifestVersion: registry.manifestVersion
            });
            return { changed: true, reference, alreadyActive: false };
        });
    }

    async revokeReference({ referenceId, actorId, reason }) {
        return this.updateRegistry(registry => {
            const reference = registry.references.find(item => item.referenceId === referenceId);
            if (!reference) throw new Error(`Reference ${referenceId} was not found.`);
            if (!reference.active) return { changed: false, reference, alreadyRevoked: true };

            const now = this.now().toISOString();
            reference.active = false;
            reference.revokedAt = now;
            reference.revokedBy = actorId;
            reference.revocationReason = reason;
            registry.manifestVersion++;
            registry.audit.push({
                action: 'revoke',
                referenceId,
                actorId,
                at: now,
                reason,
                manifestVersion: registry.manifestVersion
            });
            return { changed: true, reference, alreadyRevoked: false };
        });
    }
}

module.exports = {
    CANONICALIZATION_VERSION,
    EXPECTED_BOARD_HEIGHT,
    EXPECTED_BOARD_WIDTH,
    GALLERY_SAFETY_COMMAND_NAMES,
    MANIFEST_SCHEMA_VERSION,
    MAX_PNG_BYTES,
    UnityGallerySafetyRegistryClient,
    authorizeGallerySafetyCommand,
    buildManifest,
    computeCanonicalDigest,
    createEmptyRegistry,
    decodeCanonicalPng,
    normalizeRegistry
};
