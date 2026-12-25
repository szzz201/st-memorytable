import { requestReplySave } from '../host/chatPersistence.js';
/**
 * Optional message-level async drawing runtime.
 *
 * This module owns AsyncDrawingSession creation/finalization and reply-level
 * projection/commit state. It is loaded on demand and receives image queuing as
 * an injected callback, so loading async processing does not statically load the
 * NovelAI runtime.
 *
 * @module asyncData/asyncDrawingMessageRuntime
 */

import { AsyncDrawingSession } from './asyncDrawingSession.js';
import { assertAsyncConfigReady } from './asyncModelClient.js';
import { readCurrentChapterContent } from './asyncNovelContentProvider.js';
import { finalizeAsyncDrawingTransportSession } from './asyncDrawingTransportFinalizer.js';
import { createWorkingTableFromMessage, getPrimaryTable, commitMessageTableResult, getTableDataRevision, getBaseTableBeforeMessage } from '../table/tableManager.js';
import { cloneTable } from '../table/model/tableClone.js';
import { clearMessageProjectionLayer, getMessageProjectionState, setMessageProjectionLayer } from '../projection/messageProjectionCoordinator.js';
import { createSegmentAnchoredProjectionBlocks } from '../image/model/segmentAnchoredProjection.js';
import { createImageProjectionGroups, mergeImageProjectionGroups, projectionGroupsToBlocks, readImageProjectionGroupState, reconcileImageProjectionGroupsForSourceTransition, rebaseImageProjectionGroupsForSourceExtension, writeImageProjectionGroups } from '../image/model/imageProjectionGroupState.js';
import { createDrawingBlockArtifactSlotKey } from '../image/model/drawingBlock.js';
import { tracePipeline } from '../utils/pipelineTrace.js';

const ASYNC_DRAWING_PROJECTION_LAYER = 'asyncDrawingBlocks';
const activeAsyncDrawingSessions = new Set();
const committedTableSessions = new WeakSet();
const asyncSessionFrames = new WeakMap();
const asyncSessionGuards = new WeakMap();
const asyncSessionPrefixProjectionStates = new WeakMap();
const asyncSessionProjectionCursors = new WeakMap();

export function cancelAsyncPostProcessingRuns() {
    for (const session of activeAsyncDrawingSessions) {
        const messageId = session.getState?.().messageId;
        clearMessageProjectionLayer(messageId, ASYNC_DRAWING_PROJECTION_LAYER, { schedule: false });
        session.cancel?.({ clearCommitted: true });
        asyncSessionProjectionCursors.delete(session);
    }
    activeAsyncDrawingSessions.clear();
}

export function createAsyncDrawingSession(
    chatId,
    chatMsg,
    baseTable,
    settings = {},
    generationFrame = null,
    runtimeOptions = {},
) {
    if (!chatMsg) return null;
    assertAsyncConfigReady(settings);
    const isCurrent = typeof runtimeOptions.isCurrent === 'function' ? runtimeOptions.isCurrent : () => true;
    if (!isCurrent()) return null;

    clearMessageProjectionLayer(chatId, ASYNC_DRAWING_PROJECTION_LAYER, { schedule: false });
    const submitImageBlocks = runtimeOptions.submitImageBlocks;
    const readNovelContent = typeof runtimeOptions.readNovelContent === 'function'
        ? runtimeOptions.readNovelContent
        : readCurrentChapterContent;
    const novelContent = runtimeOptions.novelContent ?? readNovelContent({ generationFrame });
    let session = null;
    session = new AsyncDrawingSession({
        settings,
        novelContent,
        getBaseTableBeforeMessage: () => (
            baseTable !== undefined
                ? cloneTable(baseTable)
                : createWorkingTableFromMessage(chatId)
        ),
        getCurrentSchemaRevision: () => getPrimaryTable()?.schemaRevision,
        getCurrentDataRevision: getTableDataRevision,
        expectedDataRevision: generationFrame?.dataRevision ?? getTableDataRevision(),
        isCurrent,
        runId: generationFrame?.runId || '',
        onFatal: error => {
            toastr.error(
                session.getSafeErrorSummary(error).message,
                'MemoryTable 异步处理已停止',
                { escapeHtml: true },
            );
        },
        onCommit: (_meta, drawingBlocks) => {
            renderAsyncDrawingSessionMessage(session, chatId, chatMsg, { persist: false });
            if (drawingBlocks.length === 0) return;
            // Submission pins ownership synchronously and owns background errors.
            // Neither table commits nor the next batch wait for image work.
            submitImageBlocks(drawingBlocks, {
                force: false,
                silent: true,
                messageId: chatId,
                messageObj: chatMsg,
                artifactSlotKeys: drawingBlocks.map(block => createDrawingBlockArtifactSlotKey(block)),
                runId: generationFrame?.runId || '',
            });
        },
    });

    activeAsyncDrawingSessions.add(session);
    asyncSessionGuards.set(session, isCurrent);
    if (generationFrame) {
        asyncSessionFrames.set(session, generationFrame);
        asyncSessionPrefixProjectionStates.set(session, readImageProjectionGroupState(chatMsg, {
            sourceText: String(generationFrame.processingExistingPrefix ?? generationFrame.existingPrefix ?? ''),
        }));
    }
    return session;
}

export function processAsyncDrawingStreamText(session, delta, chatId) {
    if (!session) return String(delta ?? '');
    return session.processDelta(delta, chatId);
}

export async function finalizeAsyncDrawingStreamMessage(
    session,
    transportGeneratedText,
    chatId,
    chatMsg,
    { committedMessageText = null } = {},
) {
    if (!session) return false;
    try {
        await finalizeAsyncDrawingTransportSession(session, transportGeneratedText, chatId);
        return renderAsyncDrawingSessionMessage(session, chatId, chatMsg, {
            persist: true,
            committedMessageText,
        });
    } finally {
        activeAsyncDrawingSessions.delete(session);
    }
}

/**
 * Cancels one interrupted reply as a transaction while retaining image work
 * that already completed. Pending/in-flight model work is aborted, staged table
 * changes are rolled back, and only groups that can be proven against the
 * current host-committed message are persisted.
 */
export function cancelAsyncDrawingStreamMessage(
    session,
    chatId,
    chatMsg,
    { committedMessageText = null } = {},
) {
    if (!session) return false;
    try {
        session.cancel?.({ clearCommitted: false });
        const published = publishAsyncDrawingSessionProjection(session, chatId, chatMsg, {
            committedMessageText,
        });
        if (!published) {
            clearMessageProjectionLayer(chatId, ASYNC_DRAWING_PROJECTION_LAYER, { schedule: false });
        }
        return published;
    } finally {
        activeAsyncDrawingSessions.delete(session);
    }
}

function getPersistableStreamingTokenPatches(chatId) {
    const projectionState = getMessageProjectionState(chatId);
    return projectionState.streamingMacroTokens?.patches || [];
}

function renderAsyncDrawingSessionMessage(session, chatId, chatMsg, {
    persist = false,
    committedMessageText = null,
} = {}) {
    if (!session || !chatMsg) return false;
    if (asyncSessionGuards.get(session)?.() === false) return false;

    if (!persist) return publishAsyncDrawingSessionProjection(session, chatId, chatMsg);

    const asyncState = session.getState();

    if (asyncState.tableCommitReady === true && !committedTableSessions.has(session)) {
        session.assertLiveSchemaRevision();
        const frame = asyncSessionFrames.get(session);
        commitMessageTableResult(chatMsg, {
            kind: 'async', baseTable: getBaseTableBeforeMessage(chatId), resultTable: asyncState.workingTable,
            settings: frame.settingsSnapshot,
            continuePrefix: frame?.generationType === 'continue' ? frame.existingPrefix : null,
        });
        committedTableSessions.add(session);
        tracePipeline('table.committed', { runId: asyncSessionFrames.get(session)?.runId || '', messageId: chatId, dataRevision: getTableDataRevision() });
        requestReplySave({ transactionKey: `memorytable:async-table:${chatId}` });
    }

    publishAsyncDrawingSessionProjection(session, chatId, chatMsg, { committedMessageText });
    return true;
}

function publishAsyncDrawingSessionProjection(session, chatId, chatMsg, {
    committedMessageText = null,
} = {}) {
    if (!session.hasCommittedOutput()) return false;
    if (asyncSessionGuards.get(session)?.() === false) return false;

    const asyncState = session.getProjectionState();
    const frame = asyncSessionFrames.get(session);
    const existingPrefix = String(frame?.processingExistingPrefix ?? frame?.existingPrefix ?? '');
    const generatedText = String(asyncState.generatedText ?? '');
    const transportSourceText = existingPrefix + generatedText;
    const hasCommittedSource = committedMessageText !== null && committedMessageText !== undefined;
    const targetSourceText = hasCommittedSource
        ? String(committedMessageText ?? '')
        : transportSourceText;
    if (!targetSourceText) return false;

    const projectionCursor = getAsyncSessionProjectionCursor(session);
    projectionCursor.pendingGroups.push(...takeNewCommittedGroups(session, projectionCursor));
    const anchoredBlocks = anchorPendingProjectionGroups(projectionCursor, {
        generatedText,
        existingPrefix,
    });
    const generatedGroups = createImageProjectionGroups(anchoredBlocks);

    const tokenPatches = getPersistableStreamingTokenPatches(chatId);
    const prefixProjectionState = asyncSessionPrefixProjectionStates.get(session);
    const rebasedPrefixGroups = rebaseImageProjectionGroupsForSourceExtension(
        prefixProjectionState?.groups || [],
        {
            previousSourceText: existingPrefix,
            nextSourceText: transportSourceText,
        },
    );
    // Earlier streaming commits have already advanced the cursor, so the final
    // publish must recover them from the transport-owned persisted state before
    // reconciling the complete group set to the host-committed source.
    const transportProjectionState = readImageProjectionGroupState(chatMsg, {
        sourceText: transportSourceText,
    });
    const transportGroups = mergeImageProjectionGroups(
        transportProjectionState?.groups || [],
        rebasedPrefixGroups,
        generatedGroups,
    );
    const targetGroups = targetSourceText === transportSourceText
        ? transportGroups
        : reconcileImageProjectionGroupsForSourceTransition(transportGroups, {
            previousSourceText: transportSourceText,
            nextSourceText: targetSourceText,
        });
    const currentTargetState = targetSourceText === transportSourceText
        ? transportProjectionState
        : readImageProjectionGroupState(chatMsg, { sourceText: targetSourceText });
    const persistedGroups = mergeImageProjectionGroups(
        currentTargetState?.groups || [],
        targetGroups,
    );
    if (persistedGroups.length === 0) {
        tracePipeline('projection.deferred', { runId: frame?.runId || '', messageId: chatId, reason: 'source-anchor-unresolved' });
        return false;
    }

    const persistedTokenPatches = targetSourceText === transportSourceText
        ? (
            tokenPatches.length > 0
                ? tokenPatches
                : (
                    transportProjectionState?.tokenPatches?.length > 0
                        ? transportProjectionState.tokenPatches
                        : (prefixProjectionState?.tokenPatches || [])
                )
        )
        : (currentTargetState?.tokenPatches || []);
    const groupStateChanged = writeImageProjectionGroups(chatMsg, persistedGroups, {
        sourceText: targetSourceText,
        tokenPatches: persistedTokenPatches,
    });
    if (groupStateChanged) {
        requestReplySave({ transactionKey: `memorytable:image-projection-groups:${chatId}` });
    }

    const sourceRevision = [
        String(asyncState.generationId || ''),
        Number(asyncState.baseSchemaRevision) || 0,
        projectionCursor.readGroupCount,
        persistedGroups.length,
    ].join(':');
    const currentLayer = getMessageProjectionState(chatId)?.[ASYNC_DRAWING_PROJECTION_LAYER];
    if (
        groupStateChanged
        || currentLayer?.sourceText !== targetSourceText
        || currentLayer?.sourceRevision !== sourceRevision
    ) {
        setMessageProjectionLayer(chatId, ASYNC_DRAWING_PROJECTION_LAYER, Object.freeze({
            kind: ASYNC_DRAWING_PROJECTION_LAYER,
            sourceText: targetSourceText,
            sourceRevision,
            sourceMode: hasCommittedSource ? 'exact' : 'prefix',
            blocks: projectionGroupsToBlocks(persistedGroups),
            tokenPatches: persistedTokenPatches,
        }), {
            schedule: true,
            reason: 'async-drawing-block-committed',
        });
    }
    return true;
}

function getAsyncSessionProjectionCursor(session) {
    let cursor = asyncSessionProjectionCursors.get(session);
    if (!cursor) {
        cursor = {
            readGroupCount: 0,
            pendingGroups: [],
        };
        asyncSessionProjectionCursors.set(session, cursor);
    }
    return cursor;
}

function takeNewCommittedGroups(session, cursor) {
    const committedGroupCount = session.getCommittedGroupCount();

    if (committedGroupCount < cursor.readGroupCount) {
        cursor.readGroupCount = 0;
        cursor.pendingGroups = [];
    }
    const startIndex = cursor.readGroupCount;
    const groups = session.getCommittedGroupsFrom(startIndex);
    cursor.readGroupCount = committedGroupCount;
    return groups;
}

function anchorPendingProjectionGroups(cursor, {
    generatedText,
    existingPrefix,
}) {
    if (!Array.isArray(cursor.pendingGroups) || cursor.pendingGroups.length === 0) return [];

    const candidates = createSegmentAnchoredProjectionBlocks(cursor.pendingGroups, {
        generatedText,
        existingPrefix,
    });
    const anchored = [];
    const unresolved = [];
    for (let index = 0; index < candidates.length; index++) {
        const candidate = candidates[index];
        if (candidate?.projectionAnchor) anchored.push(candidate);
        else unresolved.push(cursor.pendingGroups[index]);
    }
    cursor.pendingGroups = unresolved;
    return anchored;
}
