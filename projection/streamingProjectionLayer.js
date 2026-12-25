/**
 * Streaming projection-layer source reconciliation.
 *
 * SillyTavern emits STREAM_TOKEN_RECEIVED before it updates chat.mes and the
 * rendered `.mes_text`. A MemoryTable streaming layer may therefore be one host
 * frame ahead. This module rebinds only completed token patches that still
 * match the host source exactly; every ambiguous or stale patch fails closed.
 *
 * @module core/streamingProjectionLayer
 */

import { bindTokenPatchesToSource } from '../message/model/tokenPatchBinding.js';

const STREAMING_MACRO_LAYER_KIND = 'streamingMacroTokens';

export function resolveProjectionLayerForMessageSource(layer, messageObj) {
    if (!hasProjectionLayerSource(layer)) return null;

    const sourceText = String(layer.sourceText ?? '');
    const currentSource = typeof messageObj?.mes === 'string' ? messageObj.mes : '';
    if (!currentSource) return null;

    if (layer.kind === STREAMING_MACRO_LAYER_KIND) {
        return createStreamingTokenLayerForSource(layer, currentSource);
    }

    if (layer.sourceMode === 'exact') return currentSource === sourceText ? layer : null;
    return currentSource.startsWith(sourceText) ? layer : null;
}

export function hasActiveStreamingMacroLayer(layer) {
    return layer?.kind === STREAMING_MACRO_LAYER_KIND && hasProjectionLayerSource(layer);
}

function hasProjectionLayerSource(layer) {
    return typeof layer?.sourceText === 'string' && layer.sourceText.length > 0;
}

function createStreamingTokenLayerForSource(layer, currentSource) {
    const layerSource = String(layer.sourceText ?? '');
    if (currentSource === layerSource) return layer;
    if (!layerSource.startsWith(currentSource) && !currentSource.startsWith(layerSource)) return null;

    const applicablePatches = (Array.isArray(layer.patches) ? layer.patches : [])
        .filter(patch => isTokenPatchApplicableToSource(patch, currentSource));
    if (applicablePatches.length === 0) return null;

    return Object.freeze({
        ...layer,
        sourceText: currentSource,
        sourceRevision: `${String(layer.sourceRevision ?? '')}:host:${currentSource.length}`,
        sourceMode: 'exact',
        patches: bindTokenPatchesToSource(applicablePatches, currentSource),
    });
}

function isTokenPatchApplicableToSource(patch, sourceText) {
    const sourceStart = Number(patch?.sourceStart);
    const sourceEnd = Number(patch?.sourceEnd);
    const tokenText = String(patch?.sourceText ?? '');
    if (
        !Number.isInteger(sourceStart)
        || !Number.isInteger(sourceEnd)
        || sourceStart < 0
        || sourceEnd < sourceStart
        || sourceEnd > sourceText.length
        || !tokenText
    ) {
        return false;
    }
    return sourceText.slice(sourceStart, sourceEnd) === tokenText;
}
