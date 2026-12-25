/**
 * Streaming macro delta projection state.
 *
 * SillyTavern renders Markdown. MemoryTable never invokes the host formatter or
 * replaces the message HTML; it publishes completed token patches to the
 * shared message projection coordinator.
 *
 * @module core/streamingMacroRender
 */

import { createStreamingMacroRunner } from '../message/compile/streamingMacroRunner.js';
import { createWorkingTableFromMessage } from '../table/tableManager.js';
import { collectImageMatches } from '../image/model/imageBlockSyntax.js';
import { bindTokenPatchesToSource, createSourceOccurrenceIndex } from '../message/model/tokenPatchBinding.js';
import { bindRawImageIntentsToSource, createRawImageTokenPatches, createRawImageProjectionGroups } from '../image/model/rawImageIntent.js';
import { setMessageProjectionLayer, clearMessageProjectionLayer } from '../projection/messageProjectionCoordinator.js';
import { rebaseImageProjectionGroupsForSourceExtension, readImageProjectionGroupState, mergeImageProjectionGroups, writeImageProjectionGroups, projectionGroupsToBlocks } from '../image/model/imageProjectionGroupState.js';

const STREAMING_MACRO_LAYER = 'streamingMacroTokens';

const CONTINUE_PREFIX_IMAGE_LAYER = 'continuePrefixImages';

const STREAMING_RAW_IMAGE_LAYER = 'streamingRawImages';

function createStreamingMacroRenderState(chatId, baseTable, settings, tableEvents = []) {
    return {
        chatId,
        occurrenceIndex: createSourceOccurrenceIndex(),
        runner: createStreamingMacroRunner({
            getBaseTableBeforeMessage: () => (
                baseTable !== undefined
                    ? baseTable
                    : createWorkingTableFromMessage(chatId)
            ),
            settings,
            tableEvents,
        }),
        rawText: '',
        existingPrefix: '',
        fullSourceText: '',
        imageIntents: [],
        projectionRevision: 0,
        continuePrefixProjection: null,
        continuePrefixImageSlotOffset: null,
        disposed: false,
    };
}

export function renderStreamingMacroFrame({
    currentState,
    chatId,
    generatedText,
    existingPrefix = '',
    chatMsg = null,
    baseTable,
    settings,
    sourceRevision = 0,
    persistProjection = false,
    reconcileImageIntents = intents => intents,
    tableEvents = [],
}) {
    const rawText = String(generatedText ?? '');
    const prefix = String(existingPrefix ?? '');
    const previousReadyPrompts = new Map(
        (currentState?.chatId === chatId && !currentState.disposed ? currentState.imageIntents : [])
            .filter(intent => intent.ready === true)
            .map(intent => [intent.slotKey, intent.projectionText]),
    );
    let state = currentState;
    // The compiler rewinds changed suffixes to token checkpoints. Only a new
    // continue prefix changes its coordinate system and requires a new runner.
    if (state && state.existingPrefix !== prefix) {
        disposeStreamingMacroRenderState(state);
        state = null;
    }
    if (!state || state.chatId !== chatId || state.disposed) {
        state = createStreamingMacroRenderState(chatId, baseTable, settings, tableEvents);
    }

    state.rawText = rawText;
    state.existingPrefix = prefix;
    if (!state.continuePrefixProjection) {
        state.continuePrefixProjection = createContinuePrefixProjection({
            existingPrefix,
            messageObj: chatMsg,
        });
    }
    const result = state.runner.process(
        state.rawText,
        chatId,
        {
            includeWorkingTable: false,
            includePublicState: false,
            cloneCollectionItems: false,
        },
    );

    const fullSourceText = prefix + state.rawText;
    if (state.continuePrefixImageSlotOffset === null) {
        state.continuePrefixImageSlotOffset = collectImageMatches(prefix).length;
    }
    const generatedMacroPatches = bindTokenPatchesToSource(
        result.patches.filter(patch => patch?.kind !== 'image'),
        fullSourceText,
        { sourceOffset: prefix.length, occurrenceIndex: state.occurrenceIndex },
    );
    const prefixPatches = bindTokenPatchesToSource(
        state.continuePrefixProjection?.patches || [],
        fullSourceText,
        { occurrenceIndex: state.occurrenceIndex },
    );
    const imageIntents = reconcileImageIntents(bindRawImageIntentsToSource(result.imageIntents, fullSourceText, {
        sourceOffset: prefix.length,
        slotOffset: state.continuePrefixImageSlotOffset,
        previousIntents: state.imageIntents,
        stableSourceLength: prefix.length + result.stableSourceLength,
    }));
    const newImageIntentIds = new Set(result.newImageIntents.map(intent => intent.id));
    const newImageIntents = imageIntents.filter(intent => newImageIntentIds.has(intent.id));
    const readyImageIntents = imageIntents.filter(intent => intent.ready === true);
    const newReadyImageIntents = readyImageIntents.filter(intent => (
        previousReadyPrompts.get(intent.slotKey) !== intent.projectionText
    ));
    const imagePatches = bindTokenPatchesToSource(
        createRawImageTokenPatches(imageIntents),
        fullSourceText,
        { occurrenceIndex: state.occurrenceIndex },
    );
    const patches = [
        ...prefixPatches,
        ...generatedMacroPatches,
        ...imagePatches,
    ];
    const persistedTokenPatches = patches;
    state.projectionRevision++;

    setMessageProjectionLayer(chatId, STREAMING_MACRO_LAYER, Object.freeze({
        kind: STREAMING_MACRO_LAYER,
        sourceText: fullSourceText,
        sourceRevision: `${Number(sourceRevision) || 0}:${state.projectionRevision}`,
        sourceMode: 'prefix',
        patches,
        imageIntents,
    }), {
        // The host stream adapter commits projection after compiling this frame.
        schedule: false,
    });

    const rebasedPrefixGroups = rebaseImageProjectionGroupsForSourceExtension(
        state.continuePrefixProjection?.persistedGroups || [],
        {
            previousSourceText: prefix,
            nextSourceText: fullSourceText,
        },
    );
    const rawImageGroups = createRawImageProjectionGroups(imageIntents, { includeUnresolved: true });
    // Plain text deltas only update the live layers. Reconcile stored groups
    // at a commit boundary so the latest async results are included once.
    let persistedGroups;
    let projectionStateChanged = false;
    const imagesChanged = newReadyImageIntents.length > 0 || previousReadyPrompts.size > readyImageIntents.length;
    if (persistProjection || imagesChanged) {
        const current = readImageProjectionGroupState(chatMsg, { sourceText: fullSourceText });
        persistedGroups = mergeImageProjectionGroups(
            (current?.groups || []).filter(group => !group.groupId.startsWith('raw-image:')),
            rebasedPrefixGroups,
            rawImageGroups,
        );
        if (chatMsg && (persistedGroups.length || persistedTokenPatches.length || current)) {
            projectionStateChanged = writeImageProjectionGroups(chatMsg, persistedGroups, {
                sourceText: fullSourceText,
                tokenPatches: persistedTokenPatches,
            });
        }
    }

    const rawImageBlocks = projectionGroupsToBlocks(rawImageGroups);
    if (rawImageBlocks.length > 0) {
        setMessageProjectionLayer(chatId, STREAMING_RAW_IMAGE_LAYER, Object.freeze({
            kind: STREAMING_RAW_IMAGE_LAYER,
            sourceText: fullSourceText,
            sourceRevision: `${Number(sourceRevision) || 0}:${state.projectionRevision}`,
            sourceMode: 'prefix',
            blocks: rawImageBlocks,
            tokenPatches: persistedTokenPatches,
        }), {
            schedule: false,
        });
    } else {
        clearMessageProjectionLayer(chatId, STREAMING_RAW_IMAGE_LAYER, { schedule: false });
    }

    const continueBlocks = projectionGroupsToBlocks(rebasedPrefixGroups);
    if (continueBlocks.length > 0) {
        setMessageProjectionLayer(chatId, CONTINUE_PREFIX_IMAGE_LAYER, Object.freeze({
            kind: CONTINUE_PREFIX_IMAGE_LAYER,
            sourceText: fullSourceText,
            sourceRevision: `${Number(sourceRevision) || 0}:${state.projectionRevision}`,
            sourceMode: 'prefix',
            blocks: continueBlocks,
            tokenPatches: patches,
        }), {
            schedule: false,
        });
    } else {
        clearMessageProjectionLayer(chatId, CONTINUE_PREFIX_IMAGE_LAYER, { schedule: false });
    }

    state.fullSourceText = fullSourceText;
    state.imageIntents = imageIntents;

    return {
        state,
        rendered: result.newPatches.length > 0 || newImageIntents.length > 0,
        patches,
        persistedTokenPatches,
        newPatches: result.newPatches,
        imageIntents,
        newImageIntents,
        readyImageIntents,
        newReadyImageIntents,
        persistedGroups,
        projectionStateChanged,
    };
}

/**
 * Final continue commit uses the same compiler/projection commit as live frames.
 */
export function finalizeContinueProjectionState(options = {}) {
    const result = renderStreamingMacroFrame({
        ...options,
        persistProjection: true,
    });
    return {
        ...result,
        groups: result.persistedGroups,
    };
}

export function disposeStreamingMacroRenderState(state) {
    if (!state || state.disposed) return;
    state.disposed = true;
    clearMessageProjectionLayer(state.chatId, STREAMING_MACRO_LAYER, { schedule: false });
    clearMessageProjectionLayer(state.chatId, STREAMING_RAW_IMAGE_LAYER, { schedule: false });
    clearMessageProjectionLayer(state.chatId, CONTINUE_PREFIX_IMAGE_LAYER, { schedule: false });
}

function createContinuePrefixProjection({ existingPrefix = '', messageObj = null } = {}) {
    const state = readImageProjectionGroupState(messageObj, { sourceText: existingPrefix });
    const persistedGroups = state?.groups || [];
    return {
        patches: state?.tokenPatches || [],
        persistedGroups,
    };
}
