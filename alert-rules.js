const ALERT_CONFIG_MARKER = 'CONTESTBOT_ALERT_RULES_V1';
const MAX_CONFIG_BODY_LENGTH = 1800;

function normalizePhrase(value) {
    return String(value ?? '').trim().toLocaleLowerCase();
}

function ruleKey(rule) {
    return `${rule.channelId}:${rule.recipientId}:${normalizePhrase(rule.phrase)}`;
}

function upsertAlertRule(rules, candidate) {
    const normalizedPhrase = normalizePhrase(candidate.phrase);
    if (!normalizedPhrase) throw new Error('Alert phrase cannot be blank.');

    const normalized = {
        channelId: String(candidate.channelId),
        recipientId: String(candidate.recipientId),
        phrase: String(candidate.phrase).trim(),
        cooldownMinutes: Number(candidate.cooldownMinutes)
    };
    const key = ruleKey(normalized);
    const existingIndex = rules.findIndex(rule => ruleKey(rule) === key);
    const nextRules = rules.map(rule => ({ ...rule }));

    if (existingIndex >= 0) {
        nextRules[existingIndex] = normalized;
        return { rules: nextRules, created: false };
    }

    nextRules.push(normalized);
    return { rules: nextRules, created: true };
}

function removeAlertRule(rules, candidate) {
    const key = ruleKey(candidate);
    const nextRules = rules.filter(rule => ruleKey(rule) !== key);
    return { rules: nextRules, removed: nextRules.length !== rules.length };
}

function flattenDiscordMessage(message) {
    const parts = [message.content];
    for (const embed of message.embeds ?? []) {
        const data = typeof embed?.toJSON === 'function' ? embed.toJSON() : embed ?? {};
        parts.push(data.title, data.description, data.author?.name, data.footer?.text);
        for (const field of data.fields ?? []) {
            parts.push(field?.name, field?.value);
        }
    }

    return parts
        .filter(value => typeof value === 'string' && value.length > 0)
        .join('\n');
}

function findMatchingAlertRules(rules, message) {
    const searchableText = flattenDiscordMessage(message).toLocaleLowerCase();
    return rules.filter(rule =>
        rule.channelId === message.channelId &&
        searchableText.includes(normalizePhrase(rule.phrase))
    );
}

function serializeAlertRules(rules) {
    const serialized = JSON.stringify({ version: 1, rules });
    const body = `\`\`\`json\n${serialized}\n\`\`\``;
    if (body.length > MAX_CONFIG_BODY_LENGTH) {
        throw new Error('The alert configuration is full. Remove an old rule before adding another.');
    }
    return body;
}

function deserializeAlertRules(description) {
    const raw = String(description ?? '')
        .replace(/^```json\s*/i, '')
        .replace(/\s*```$/, '');
    if (!raw) return [];

    const parsed = JSON.parse(raw);
    if (parsed?.version !== 1 || !Array.isArray(parsed.rules)) {
        throw new Error('Unsupported alert configuration format.');
    }

    return parsed.rules.map(rule => ({
        channelId: String(rule.channelId),
        recipientId: String(rule.recipientId),
        phrase: String(rule.phrase),
        cooldownMinutes: Number(rule.cooldownMinutes)
    }));
}

module.exports = {
    ALERT_CONFIG_MARKER,
    deserializeAlertRules,
    findMatchingAlertRules,
    flattenDiscordMessage,
    normalizePhrase,
    removeAlertRule,
    ruleKey,
    serializeAlertRules,
    upsertAlertRule
};
