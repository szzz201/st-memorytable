/**
 * Merges transient image-projection layers without letting an older append-only
 * source overwrite a newer rebase of the same persisted ProjectionGroup.
 *
 * @module core/projectionBlockMerge
 */

export function mergeProjectionBlockLayers(...layers) {
    const result = [];
    const entriesByGroupId = new Map();

    for (let layerIndex = 0; layerIndex < layers.length; layerIndex++) {
        const layer = normalizeLayer(layers[layerIndex]);
        for (const block of layer.blocks) {
            const groupId = String(block?.groupId || '');
            if (!groupId) {
                result.push(block);
                continue;
            }

            const incoming = {
                block,
                sourceLength: layer.sourceLength,
                layerIndex,
            };
            const existing = entriesByGroupId.get(groupId);
            if (!existing) {
                const resultIndex = result.length;
                result.push(block);
                entriesByGroupId.set(groupId, { ...incoming, resultIndex });
                continue;
            }

            if (!isIncomingLayerNewer(existing, incoming)) continue;
            result[existing.resultIndex] = block;
            entriesByGroupId.set(groupId, {
                ...incoming,
                resultIndex: existing.resultIndex,
            });
        }
    }

    return result;
}

function normalizeLayer(value) {
    if (Array.isArray(value)) {
        return { blocks: value, sourceLength: 0 };
    }
    return {
        blocks: Array.isArray(value?.blocks) ? value.blocks : [],
        sourceLength: String(value?.sourceText ?? '').length,
    };
}

function isIncomingLayerNewer(existing, incoming) {
    return incoming.sourceLength > existing.sourceLength
        || (
            incoming.sourceLength === existing.sourceLength
            && incoming.layerIndex >= existing.layerIndex
        );
}
