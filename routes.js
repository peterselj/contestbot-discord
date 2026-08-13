const DEFAULT_ROUTES = {
    star: {
        emoji: '⭐',
        sourceChannelNames: ['raw-submissions'],
        targetChannelName: 'volcano-aug25',
        targetChannelId: null
    },
    thumbs: {
        emoji: '👍',
        sourceChannelNames: ['raw-submissions', 'raw-picasso', 's2j'],
        targetChannelName: '🎨〢boards',
        targetChannelId: null
    },
    picasso: {
        emoji: '🎨',
        sourceChannelNames: ['raw-picasso'],
        targetChannelName: 'picasso-volcano-aug26',
        targetChannelId: null
    }
};

function addMissingRoutes(config) {
    const normalized = structuredClone(config);
    let changed = false;

    for (const [routeKey, defaultRoute] of Object.entries(DEFAULT_ROUTES)) {
        if (!normalized.routes[routeKey]) {
            normalized.routes[routeKey] = structuredClone(defaultRoute);
            changed = true;
            continue;
        }

        for (const sourceChannelName of defaultRoute.sourceChannelNames) {
            if (!normalized.routes[routeKey].sourceChannelNames.includes(sourceChannelName)) {
                normalized.routes[routeKey].sourceChannelNames.push(sourceChannelName);
                changed = true;
            }
        }
    }

    if (!Array.isArray(normalized.adminUserIds)) {
        normalized.adminUserIds = [];
        changed = true;
    }

    return { config: normalized, changed };
}

module.exports = { DEFAULT_ROUTES, addMissingRoutes };
