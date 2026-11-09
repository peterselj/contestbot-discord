const fs = require('node:fs');
const path = require('node:path');
const { submissionIdentity } = require('./crosspost-content');
const {
    AttachmentBuilder,
    ChannelType,
    PermissionFlagsBits
} = require('discord.js');
const {
    FINGERPRINT_VERSION,
    fingerprintImageQueued
} = require('./image-fingerprint');
const {
    DEDUPE_SOURCE_CHANNEL_NAMES,
    ExactImageIndex,
    encodeDedupeMetadata,
    isDedupeSourceName,
    metadataFromMessage,
    validateKnownImageRules
} = require('./submission-dedupe');

const DEFAULT_DUPES_CHANNEL_ID = '1553881412036464801';
const RESTORE_EMOJI = '↩️';
const PROCESSED_EVENT_TTL_MS = 45 * 24 * 60 * 60 * 1000;
const KNOWN_RULES_FILE = path.join(__dirname, 'known-image-fingerprints.json');

function channelSourceContext(message) {
    const channel = message?.channel;
    const container = channel?.parent ?? channel;
    const sourceChannelName = container?.name;
    if (!isDedupeSourceName(sourceChannelName)) return null;

    return {
        sourceChannelId: container.id,
        sourceChannelName,
        sourceThreadId: channel?.isThread?.() ? channel.id : null,
        sourceTitle: channel?.isThread?.() ? channel.name : `Submission ${message.id}`
    };
}

function metadataFooter(metadata) {
    return { text: encodeDedupeMetadata(metadata) };
}

function truncate(value, max) {
    const text = String(value ?? '');
    return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function submissionAttribution(message, botUserId, dupesChannelId) {
    const metadata = metadataFromMessage(message, botUserId, dupesChannelId);
    if (metadata) {
        return {
            userId: metadata.submitterUserId,
            label: metadata.submitterLabel || `<@${metadata.submitterUserId}>`,
            metadata
        };
    }
    return {
        userId: message.author.id,
        label: message.author.toString(),
        metadata: null
    };
}

function effectiveSourceName(message, botUserId, dupesChannelId) {
    return metadataFromMessage(message, botUserId, dupesChannelId)?.sourceChannelName ??
        (message.channel?.parent?.name ?? message.channel?.name);
}

class DedupeController {
    constructor({
        client,
        guildId,
        getAdminUserIds,
        downloadAttachment,
        dupesChannelId = process.env.DUPES_CHANNEL_ID || DEFAULT_DUPES_CHANNEL_ID,
        knownRulesFile = KNOWN_RULES_FILE
    }) {
        this.client = client;
        this.guildId = guildId;
        this.getAdminUserIds = getAdminUserIds;
        this.downloadAttachment = downloadAttachment;
        this.dupesChannelId = dupesChannelId;
        this.index = new ExactImageIndex();
        this.processingSubmissionIds = new Set();
        this.processedSubmissionIds = new Map();
        this.lastFingerprintAt = null;
        this.lastFingerprintMs = null;
        this.lastFingerprintRssDeltaBytes = null;
        this.lastError = null;
        this.knownRulesError = null;
        this.knownRules = new Map();

        try {
            const document = JSON.parse(fs.readFileSync(knownRulesFile, 'utf8'));
            this.knownRules = validateKnownImageRules(document, FINGERPRINT_VERSION);
        } catch (error) {
            this.knownRulesError = error.message;
            console.error('Known-image rules disabled:', error);
        }
    }

    sourceKey(message) {
        return message.channel?.isThread?.() ? message.channel.id : message.id;
    }

    wasProcessed(key, now = Date.now()) {
        for (const [processedKey, processedAt] of this.processedSubmissionIds) {
            if (now - processedAt >= PROCESSED_EVENT_TTL_MS) {
                this.processedSubmissionIds.delete(processedKey);
            }
        }
        return this.processedSubmissionIds.has(key);
    }

    async resolveDupesForum() {
        const channel = await this.client.channels.fetch(this.dupesChannelId).catch(() => null);
        if (!channel || channel.guild?.id !== this.guildId || channel.type !== ChannelType.GuildForum) {
            throw new Error(`Configured #dupes channel ${this.dupesChannelId} is not a forum in Doodle Boarders.`);
        }
        return channel;
    }

    tagIds(forum, names) {
        const requested = new Set(names);
        return (forum.availableTags ?? [])
            .filter(tag => requested.has(tag.name))
            .map(tag => tag.id)
            .slice(0, 5);
    }

    sourceTagNames(message) {
        const thread = message.channel;
        const parentTags = thread?.parent?.availableTags ?? [];
        const applied = new Set(thread?.appliedTags ?? []);
        return parentTags.filter(tag => applied.has(tag.id)).map(tag => tag.name);
    }

    createMetadata(message, source, fingerprint, state = 'quarantined') {
        const identity = submissionIdentity(message);
        return {
            version: 1,
            state,
            sourceGuildId: message.guild.id,
            sourceChannelId: source.sourceChannelId,
            sourceChannelName: source.sourceChannelName,
            sourceThreadId: source.sourceThreadId,
            sourceMessageId: message.id,
            sourceTitle: source.sourceTitle,
            sourceAppliedTagNames: this.sourceTagNames(message),
            submitterUserId: message.author.id,
            submitterLabel: message.author.toString(),
            submitterIsBot: Boolean(message.author.bot || message.webhookId),
            playerName: identity.playerName,
            oculusId: identity.oculusId,
            submittedAt: message.createdAt?.toISOString?.() ?? new Date().toISOString(),
            fingerprint
        };
    }

    buildEmbed(metadata, originalContent, details = {}) {
        const fields = [
            { name: 'Submitted by', value: truncate(metadata.submitterLabel, 1024), inline: true },
            { name: 'Source', value: `#${metadata.sourceChannelName}`, inline: true },
            { name: 'Submitted', value: `<t:${Math.floor(Date.parse(metadata.submittedAt) / 1000)}:f>`, inline: true }
        ];
        if (details.first?.sourceUrl) {
            fields.push({
                name: 'First matching submission',
                value: `[Open original](${details.first.sourceUrl}) — ${truncate(details.first.submitterLabel, 900)}`
            });
        }
        if (details.knownLabel) {
            fields.push({ name: 'Known image', value: truncate(details.knownLabel, 1024) });
        }

        return {
            title: details.knownLabel ? 'Known image quarantined' : 'Exact duplicate quarantined',
            description: truncate(originalContent || '*No submission text*', 4096),
            fields,
            color: details.knownLabel ? 0xe67e22 : 0xf1c40f,
            footer: metadataFooter(metadata),
            timestamp: new Date()
        };
    }

    async fingerprint(buffer, messageId) {
        const startedAt = Date.now();
        const rssBefore = process.memoryUsage().rss;
        const result = await fingerprintImageQueued(buffer);
        const rssAfter = process.memoryUsage().rss;
        this.lastFingerprintAt = new Date().toISOString();
        this.lastFingerprintMs = Date.now() - startedAt;
        this.lastFingerprintRssDeltaBytes = rssAfter - rssBefore;
        console.log('Dedupe fingerprint complete', {
            messageId,
            fingerprint: result.fingerprint.slice(0, 32),
            width: result.width,
            height: result.height,
            inputBytes: result.inputBytes,
            durationMs: this.lastFingerprintMs,
            rssBefore,
            rssAfter,
            rssDeltaBytes: this.lastFingerprintRssDeltaBytes
        });
        return result;
    }

    async handleMessage(message) {
        if (message.guild?.id !== this.guildId || message.author?.id === this.client.user?.id) return false;
        const source = channelSourceContext(message);
        if (!source || source.sourceChannelName === 'banfeed' || !message.attachments?.size) return false;

        const key = this.sourceKey(message);
        if (this.processingSubmissionIds.has(key) || this.wasProcessed(key)) return true;
        this.processingSubmissionIds.add(key);

        try {
            const downloaded = await this.downloadAttachment(message);
            const result = await this.fingerprint(downloaded.buffer, message.id);
            const knownRule = this.knownRules.get(result.fingerprint);
            const observation = {
                sourceMessageId: message.id,
                sourceUrl: message.url,
                submitterUserId: message.author.id,
                submitterLabel: message.author.toString(),
                sourceChannelName: source.sourceChannelName
            };

            if (knownRule) {
                if (knownRule.action === 'delete') {
                    await this.deleteSource(message, `Known image: ${knownRule.label}`);
                } else {
                    await this.quarantine(message, source, downloaded, result, {
                        knownLabel: knownRule.label
                    });
                }
                return true;
            }

            const match = this.index.observe(result.fingerprint, observation);
            if (match.duplicate && match.first.sourceMessageId !== message.id) {
                await this.quarantine(message, source, downloaded, result, { first: match.first });
            }
            return true;
        } catch (error) {
            this.lastError = `${new Date().toISOString()} ${error.code ?? 'ERROR'}: ${error.message}`;
            console.error('Dedupe processing failed open; source submission was left untouched.', {
                messageId: message.id,
                sourceChannelName: source.sourceChannelName,
                errorCode: error?.code,
                errorMessage: error?.message
            });
            return true;
        } finally {
            this.processingSubmissionIds.delete(key);
            this.processedSubmissionIds.set(key, Date.now());
        }
    }

    async quarantine(message, source, downloaded, fingerprintResult, details) {
        const forum = await this.resolveDupesForum();
        const metadata = this.createMetadata(message, source, fingerprintResult.fingerprint);
        const tags = this.tagIds(forum, [source.sourceChannelName, details.knownLabel ? 'known-image' : 'exact-match']);
        const thread = await forum.threads.create({
            name: truncate(`[${source.sourceChannelName}] ${source.sourceTitle}`, 100),
            appliedTags: tags,
            message: {
                content: 'Automatically quarantined by ContestBot. React ↩️ to restore it to its source feed.',
                embeds: [this.buildEmbed(metadata, message.content, details)],
                files: [new AttachmentBuilder(downloaded.buffer, { name: downloaded.attachment.name || 'image.png' })],
                allowedMentions: { parse: [] }
            }
        });

        try {
            await this.deleteSource(message, 'Exact decoded-pixel duplicate quarantined by ContestBot');
        } catch (error) {
            console.error('Quarantine copy succeeded but source deletion failed.', {
                sourceMessageId: message.id,
                quarantineThreadId: thread.id,
                errorMessage: error.message
            });
            throw error;
        }
        console.log('Submission quarantined', {
            sourceMessageId: message.id,
            sourceChannelName: source.sourceChannelName,
            quarantineThreadId: thread.id,
            reason: details.knownLabel ?? 'exact-match'
        });
        return thread;
    }

    async deleteSource(message, reason) {
        if (message.channel?.isThread?.()) {
            await message.channel.delete(reason);
        } else if (message.deletable !== false && message.delete) {
            await message.delete();
        } else {
            throw new Error('Source submission is not deletable by ContestBot.');
        }
    }

    async authorizedOperator(message, userId) {
        if (this.getAdminUserIds().includes(userId)) return true;
        const member = await message.guild.members.fetch(userId).catch(() => null);
        return Boolean(member?.permissions?.has(PermissionFlagsBits.Administrator));
    }

    async handleRestoreReaction(reaction, user) {
        const message = reaction.message;
        const parentId = message.channel?.parentId ?? message.channel?.parent?.id;
        const emojiName = reaction.emoji.name?.replace(/\uFE0F/g, '');
        if (emojiName !== RESTORE_EMOJI.replace(/\uFE0F/g, '') || parentId !== this.dupesChannelId) return false;

        if (!await this.authorizedOperator(message, user.id)) {
            console.warn('Ignored unauthorized dedupe restore reaction.', { userId: user.id, messageId: message.id });
            return true;
        }

        const metadata = metadataFromMessage(message, this.client.user.id, this.dupesChannelId);
        if (!metadata || metadata.sourceChannelName === 'banfeed') {
            console.error('Cannot restore dedupe post: trusted source metadata is missing.', { messageId: message.id });
            return true;
        }

        try {
            const sourceChannel = await this.client.channels.fetch(metadata.sourceChannelId);
            if (
                sourceChannel?.guild?.id !== this.guildId ||
                sourceChannel.name !== metadata.sourceChannelName ||
                !DEDUPE_SOURCE_CHANNEL_NAMES.has(sourceChannel.name)
            ) {
                throw new Error('Stored restore destination is not an allowed source channel.');
            }

            const downloaded = await this.downloadAttachment(message);
            const restoredMetadata = { ...metadata, state: 'restored', restoredAt: new Date().toISOString() };
            const originalContent = message.embeds?.[0]?.description === '*No submission text*'
                ? ''
                : message.embeds?.[0]?.description ?? '';
            // The footer carries trusted attribution for later approval reactions.
            // Keep the visible text in message.content so it is not shown twice.
            const restoredEmbed = { footer: metadataFooter(restoredMetadata) };
            let restored;

            if (sourceChannel.type === ChannelType.GuildForum) {
                const sourceTags = this.tagIds(sourceChannel, metadata.sourceAppliedTagNames ?? []);
                restored = await sourceChannel.threads.create({
                    name: truncate(metadata.sourceTitle || 'Restored submission', 100),
                    appliedTags: sourceTags,
                    message: {
                        content: originalContent || undefined,
                        embeds: [restoredEmbed],
                        files: [new AttachmentBuilder(downloaded.buffer, { name: downloaded.attachment.name || 'image.png' })],
                        allowedMentions: { parse: [] }
                    }
                });
            } else if (sourceChannel.isTextBased?.() && sourceChannel.send) {
                restored = await sourceChannel.send({
                    content: originalContent || undefined,
                    embeds: [restoredEmbed],
                    files: [new AttachmentBuilder(downloaded.buffer, { name: downloaded.attachment.name || 'image.png' })],
                    allowedMentions: { parse: [] }
                });
            } else {
                throw new Error('Stored restore destination is not writable.');
            }

            const restoredTag = message.channel.parent?.availableTags?.find(tag => tag.name === 'restored');
            if (restoredTag && message.channel.setAppliedTags) {
                const applied = new Set(message.channel.appliedTags ?? []);
                applied.add(restoredTag.id);
                await message.channel.setAppliedTags([...applied].slice(0, 5));
            }
            await message.channel.setArchived(true, `Restored by ${user.tag ?? user.id}`);
            console.log('Quarantined submission restored', {
                quarantineMessageId: message.id,
                restoredId: restored.id,
                sourceChannelName: sourceChannel.name,
                restoredBy: user.id
            });
        } catch (error) {
            this.lastError = `${new Date().toISOString()} RESTORE: ${error.message}`;
            console.error('Failed to restore quarantined submission; quarantine copy remains active.', {
                messageId: message.id,
                errorMessage: error.message
            });
            await message.reply({
                content: `❌ Restore failed; this quarantine copy was left untouched. ${truncate(error.message, 500)}`,
                allowedMentions: { parse: [] }
            }).catch(console.error);
        }
        return true;
    }

    attribution(message) {
        return submissionAttribution(message, this.client.user.id, this.dupesChannelId);
    }

    effectiveSourceName(message) {
        return effectiveSourceName(message, this.client.user.id, this.dupesChannelId);
    }

    permissionNames(channel, required) {
        const permissions = channel?.permissionsFor?.(this.client.user);
        if (!permissions) return required.map(([name]) => name);
        return required.filter(([, flag]) => !permissions.has(flag)).map(([name]) => name);
    }

    async status(guild) {
        const channels = await guild.channels.fetch();
        const rows = [];
        for (const sourceName of DEDUPE_SOURCE_CHANNEL_NAMES) {
            const channel = channels.find(candidate => candidate?.name === sourceName && candidate.guild?.id === this.guildId);
            if (!channel) {
                rows.push(`❌ #${sourceName}: not found`);
                continue;
            }
            const required = [
                ['View Channel', PermissionFlagsBits.ViewChannel],
                ['Read History', PermissionFlagsBits.ReadMessageHistory],
                ['Attach Files', PermissionFlagsBits.AttachFiles]
            ];
            if (channel.type === ChannelType.GuildForum) {
                required.push(
                    ['Create Posts', PermissionFlagsBits.CreatePublicThreads],
                    ['Send in Threads', PermissionFlagsBits.SendMessagesInThreads],
                    ['Manage Threads', PermissionFlagsBits.ManageThreads]
                );
            } else {
                required.push(
                    ['Send Messages', PermissionFlagsBits.SendMessages],
                    ['Manage Messages', PermissionFlagsBits.ManageMessages]
                );
            }
            const missing = this.permissionNames(channel, required);
            rows.push(`${missing.length ? '❌' : '✅'} #${sourceName}${missing.length ? `: missing ${missing.join(', ')}` : ''}`);
        }

        const dupes = channels.get(this.dupesChannelId);
        if (!dupes || dupes.type !== ChannelType.GuildForum) {
            rows.push('❌ #dupes: configured forum not found');
        } else {
            const missing = this.permissionNames(dupes, [
                ['View Channel', PermissionFlagsBits.ViewChannel],
                ['Read History', PermissionFlagsBits.ReadMessageHistory],
                ['Create Posts', PermissionFlagsBits.CreatePublicThreads],
                ['Send in Threads', PermissionFlagsBits.SendMessagesInThreads],
                ['Attach Files', PermissionFlagsBits.AttachFiles],
                ['Add Reactions', PermissionFlagsBits.AddReactions],
                ['Manage Threads', PermissionFlagsBits.ManageThreads]
            ]);
            rows.push(`${missing.length ? '❌' : '✅'} #dupes${missing.length ? `: missing ${missing.join(', ')}` : ''}`);
        }

        return {
            healthy: rows.every(row => row.startsWith('✅')) && !this.knownRulesError,
            rows,
            knownRuleCount: this.knownRules.size,
            knownRulesError: this.knownRulesError,
            indexSize: this.index.size(),
            lastFingerprintAt: this.lastFingerprintAt,
            lastFingerprintMs: this.lastFingerprintMs,
            lastError: this.lastError
        };
    }
}

module.exports = {
    DEFAULT_DUPES_CHANNEL_ID,
    DedupeController,
    PROCESSED_EVENT_TTL_MS,
    RESTORE_EMOJI,
    channelSourceContext,
    effectiveSourceName,
    submissionAttribution
};
