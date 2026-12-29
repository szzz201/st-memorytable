import { IMAGE_BLOCK_START } from '../image/model/imageBlockSyntax.js';
/** Apply compiled source projections to one message rendered by SillyTavern. */
import { getContext } from '/scripts/extensions.js';
import { commitMessageDom } from './messageDomCommit.js';
import { beginChatReadingPosition, discardReadingPosition } from './chatReadingPosition.js';
import { compileMessageSource, hasTableDependentTokens } from '../message/compile/messageCompiler.js';
import { compileStoredMessage, getTableDataRevision, getTableHistoryConflict } from '../table/tableManager.js';
import { createCompiledMessageProjection, createRenderedProjectionBlocks, mergeCompiledMessageProjection } from '../message/compile/compiledMessageProjection.js';
import { projectionGroupsToBlocks, readImageProjectionGroupState } from '../image/model/imageProjectionGroupState.js';
import { getMessageId, normalizeChatId } from '../host/messageDom.js';
import { getActiveMessageBranchId } from '../message/model/messageSwipeState.js';
import { getOrCreateRenderedMessageIndex, invalidateRenderedMessageIndex } from './renderedMessageIndex.js';
import { mergeProjectionBlockLayers } from './projectionBlockMerge.js';
import { projectTokenPatchesIntoElement } from './tokenPatchProjection.js';
import { withMemoryTableOwnedDomMutation } from './domMutationOwnership.js';
import { hasActiveStreamingMacroLayer, resolveProjectionLayerForMessageSource } from './streamingProjectionLayer.js';

const sourceCompilations = new WeakMap();
// 每个正文容器当前显示的是哪条回复。滑动候选共用同一个容器。
const displayedReplies = new WeakMap();

/** Prepare a host-rendered frame off-document, then commit only DOM changes. */
export function commitHostMessageRoot(root, renderTarget, options = null) {
    // Final Markdown/highlighting can legitimately change earlier structure.
    // Capture once for that transition; ordinary stream frames never measure it.
    const changesReply = Boolean(options) && !showsReply(root, options.messageObj);
    if (changesReply) discardReadingPosition(root);
    const releaseReading = options?.preserveReading && !changesReply && root.querySelector('.memorytable-nai-wrapper')
        ? beginChatReadingPosition(root, { rewritesText: true }) : null;
    try {
        return withMemoryTableOwnedDomMutation(root, () => {
            // Image-runtime loading is handled by the regular projection queue;
            // a network/module wait must never hold up the host's visible text.
            if (options) postProcessMessageRoot(renderTarget, { ...options, liveRoot: root, loadImageRuntime: null });
            // Stable nodes preserve native scroll anchoring. Measuring and
            // restoring the viewport on every text frame would force layout.
            commitMessageDom(root, renderTarget, { onNodeDiscarded: options?.onNodeDiscarded, hostBody: options?.hostBody });
            invalidateRenderedMessageIndex(root);
        });
    } finally {
        releaseReading?.();
        options?.imageRuntime?.disposeUncommittedImageWrappers(renderTarget);
    }
}

function showsReply(root, message) {
    const shown = displayedReplies.get(root);
    return !shown || (shown.message === message && shown.swipeId === message.swipe_id);
}

export function postProcessMessageRoot(root, {
    messageId = null,
    state = {},
    messageObj = null,
    imageRuntime = null,
    liveRoot = null,
    loadImageRuntime = null,
    requestImageRuntime = null,
    prepareContent = null,
    projectVoice,
    sourcePending = false,
    isCurrent = () => true,
    getCurrentState = () => state,
} = {}) {
    if (!root || sourcePending || !isCurrent()) return false;
    const id = messageId === null ? getMessageId(root) : normalizeChatId(messageId);
    if (id === null) return false;
    const message = messageObj || getContext().chat[id];
    if (!message) return false;
    const source = String(message.mes ?? '');
    let projection = getSourceProjection(message, id, state);
    let changed = applyTokenProjection(root, projection.tokenPatches);
    prepareContent?.(root);
    changed = withMemoryTableOwnedDomMutation(root, () => projectVoice(root, message, id)) || changed;
    const hasImages = projection.blocks.length > 0
        || root.querySelector('[data-memorytable-async-projection-block-container]');
    if (!hasImages) return changed;
    if (!imageRuntime && !loadImageRuntime) {
        requestImageRuntime?.();
        return changed;
    }

    if (imageRuntime) return projectImages(imageRuntime);
    return loadImageRuntime().then(runtime => {
        if (!isCurrent()) return changed;
        if (root.isConnected === false || message.mes !== source) return changed;
        if (getContext().chat[id] !== message) return changed;
        // Loading may span another stream frame or a host root rewrite.
        projection = getSourceProjection(message, id, getCurrentState());
        changed = applyTokenProjection(root, projection.tokenPatches) || changed;
        return projectImages(runtime);
    });

    function projectImages(runtime) {
        displayedReplies.set(liveRoot || root, { message, swipeId: message.swipe_id });
        const blocks = createRenderedProjectionBlocks(source, projection.blocks, projection.tokenPatches);
        const imageChanged = withMemoryTableOwnedDomMutation(root, () => {
            // Beginning the transaction drains queued host rewrites and invalidates
            // their old node index. Resolve positions only after that boundary.
            const renderedMessageIndex = getOrCreateRenderedMessageIndex(root);
            return runtime.projectImageBlocksIntoElement(
                root, blocks, { messageObj: message, tokenPatches: projection.tokenPatches, renderedMessageIndex, liveRoot },
            );
        });
        return imageChanged || changed;
    }
}

function applyTokenProjection(root, patches) {
    if (patches.length === 0) return false;
    return withMemoryTableOwnedDomMutation(root, () => {
        const changed = projectTokenPatchesIntoElement(root, patches);
        if (changed) invalidateRenderedMessageIndex(root);
        return changed;
    });
}

function getSourceProjection(message, messageId, state) {
    const sourceText = String(message.mes ?? '');
    let committed = readImageProjectionGroupState(message, { sourceText });
    if (getTableHistoryConflict()) {
        // Only this branch's confirmed source may supply derived display after
        // a failed replay. Recompiling would hide the failure behind stale data.
        return {
            blocks: committed?.sourceRevisionMatches ? projectionGroupsToBlocks(committed.groups) : [],
            tokenPatches: committed?.sourceRevisionMatches ? committed.tokenPatches : [],
        };
    }
    // Live generation owns compilation until its final commit. First display of
    // a stored/user message compiles its source without mutating chat or jobs.
    if (!committed?.sourceRevisionMatches && !hasActiveStreamingMacroLayer(state.streamingMacroTokens)) {
        committed = compileSourceForDisplay(message, messageId, sourceText, committed);
    }
    const persisted = {
        sourceText,
        blocks: projectionGroupsToBlocks(committed?.groups || []),
        tokenPatches: committed?.tokenPatches || [],
    };
    const prefix = resolveProjectionLayerForMessageSource(state.continuePrefixImages, message);
    const raw = resolveProjectionLayerForMessageSource(state.streamingRawImages, message);
    const async = resolveProjectionLayerForMessageSource(state.asyncDrawingBlocks, message);
    const macro = resolveProjectionLayerForMessageSource(state.streamingMacroTokens, message);
    return {
        blocks: mergeProjectionBlockLayers(persisted, prefix, raw, async),
        tokenPatches: mergeProjectionTokenPatches(macro?.patches, raw?.tokenPatches, async?.tokenPatches, prefix?.tokenPatches, persisted.tokenPatches),
    };
}

function compileSourceForDisplay(message, messageId, sourceText, committed) {
    const tableDependent = hasTableDependentTokens(sourceText);
    if (!tableDependent && !sourceText.includes(IMAGE_BLOCK_START)) return committed;
    const tableRevision = tableDependent ? getTableDataRevision() : 0;
    const branchId = tableDependent ? getActiveMessageBranchId(message) : null;
    const cached = sourceCompilations.get(message);
    if (cached?.sourceText === sourceText && cached.messageId === messageId && cached.branchId === branchId
        && cached.tableRevision === tableRevision) {
        return mergeCompiledMessageProjection(cached.projection, committed?.groups || []);
    }
    const compilation = tableDependent
        ? compileStoredMessage(messageId, message)
        : compileMessageSource({ sourceText });
    const projection = createCompiledMessageProjection(compilation);
    sourceCompilations.set(message, { sourceText, messageId, branchId, tableRevision, projection });
    return mergeCompiledMessageProjection(projection, committed?.groups || []);
}

function mergeProjectionTokenPatches(...patchLists) {
    const merged = new Map();
    for (const patches of patchLists) {
        for (const patch of patches || []) {
            if (!merged.has(patch.id)) merged.set(patch.id, patch);
        }
    }
    return [...merged.values()];
}
