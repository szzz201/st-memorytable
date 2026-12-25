/**
 * 纯流式宏处理 runner。
 *
 * 不依赖 SillyTavern 运行时、DOM、toastr。
 *
 * 追加文本增量消费；宿主改写旧文本时回退到最近 token 检查点。
 * 已完成 token 的表格版本和输出前缀复用，不依赖 DOM 反推语义。
 *
 * @module macros/streamingMacroRunner
 */

import { TABLE_EDIT_START, consumeTableEditBoundaryChar, createTableEditBoundaryState, extractTableEditTags, parseInstructions } from '../../table/model/tableEditInstructionParser.js';
import { IMAGE_BLOCK_START, IMAGE_BLOCK_END, createImageBlockText } from '../../image/model/imageBlockSyntax.js';
import { cloneTable } from '../../table/model/tableClone.js';
import { createResolverSession } from './macroResolver.js';
import { stableId } from '../../utils/stableId.js';
import { executeTableOperations } from '../../table/model/tableOperationModel.js';
import { normalizeTokenForRenderedPresentation } from '../model/markdownPresentation.js';
import { resolveImagePromptFields } from './imagePromptCompiler.js';
import { serializeImagePromptFields } from '../../image/model/imagePromptSyntax.js';
import { findUnresolvedImagePromptToken } from '../../image/model/imagePromptValidation.js';

const MACRO_START = '{{';

const MACRO_END = '}}';

const START_MARKERS = [TABLE_EDIT_START, IMAGE_BLOCK_START, MACRO_START];

const MAX_START_MARKER_LENGTH = Math.max(...START_MARKERS.map(marker => marker.length));

export function createStreamingMacroRunner({
    getBaseTableBeforeMessage,
    settings = null,
    tableEvents = [],
} = {}) {
    const state = createInitialState();

    function reset() {
        Object.assign(state, createInitialState());
    }

    function initializeForMessage(messageId) {
        if (state.initialized && state.baseTableMessageId === messageId) {
            return;
        }

        const sourceTable = getBaseTableBeforeMessage(messageId);

        state.baseTable = null;
        state.workingTable = cloneTable(sourceTable);
        state.resolverSession = createResolverSession(state.workingTable, settings);
        state.baseTableMessageId = messageId;
        state.initialized = true;
        state.mode = 'text';
        state.pendingToken = null;
        state.rawScanTail = '';
        state.output = '';
        state.rawCursor = 0;
        state.patches = [];
        state.imageIntents = [];
        state.macroReplaced = false;
        state.tableEditApplied = false;
        state.imageTransformed = false;
        state.lastProcessedText = '';
        state.lastRawText = '';
        state.lastRawTail = '';
        state.lastWorkingTable = null;
        state.tableErrors = [];
        state.tableEventCursor = 0;
        state.stableSourceLength = 0;
        state.tableSnapshot = cloneTable(state.workingTable);
        state.checkpoints = [];
        checkpoint(state, 0);
    }

    function process(fullText, messageId = null, options = {}) {
        const resultOptions = {
            includeWorkingTable: options.includeWorkingTable !== false,
            includePublicState: options.includePublicState !== false,
            cloneCollectionItems: options.cloneCollectionItems !== false,
        };
        state.wasStreaming = true;

        if (typeof fullText !== 'string') {
            throw new TypeError('Streaming macro source must be a string');
        }

        const normalizedMessageId = normalizeMessageId(messageId);
        initializeForMessage(normalizedMessageId);

        if (fullText === state.lastRawText) {
            state.stableSourceLength = fullText.length;
            applyScheduledTableEvents(state, tableEvents, fullText);
            return createResult(state.lastProcessedText, state, {
                ...resultOptions,
                newPatchStart: state.patches.length,
                newImageIntentStart: state.imageIntents.length,
            });
        }

        state.stableSourceLength = fullText.startsWith(state.lastRawText)
            ? state.lastRawText.length
            : rewindChangedSuffix(fullText, state, settings);

        const delta = fullText.slice(state.lastRawText.length);
        const newPatchStart = state.patches.length;
        const newImageIntentStart = state.imageIntents.length;
        consumeDelta(delta, state, tableEvents, fullText);

        state.lastRawText = fullText;
        state.lastMessageId = normalizedMessageId;
        state.lastProcessedText = state.output;

        return createResult(state.lastProcessedText, state, {
            ...resultOptions,
            newPatchStart,
            newImageIntentStart,
        });
    }

    function getState() {
        return clonePublicState(state);
    }

    return {
        process,
        reset,
        getState,
        // Read-only snapshot already captured at the most recent table change.
        getTableSnapshot: () => state.tableSnapshot,
        getCompilation: () => createResult(state.lastProcessedText, state, {
            includePublicState: false, includeWorkingTable: true,
        }),
    };
}

function createInitialState() {
    return {
        wasStreaming: false,
        hasProcessedMacros: false,
        lastMessageId: null,
        lastProcessedText: '',
        lastRawText: '',
        lastRawTail: '',
        lastWorkingTable: null,
        baseTable: null,
        baseTableMessageId: null,
        workingTable: null,
        resolverSession: null,
        initialized: false,
        mode: 'text',
        pendingToken: null,
        rawScanTail: '',
        output: '',
        rawCursor: 0,
        patches: [],
        imageIntents: [],
        macroReplaced: false,
        tableEditApplied: false,
        imageTransformed: false,
        tableErrors: [],
        tableEventCursor: 0,
        stableSourceLength: 0,
        tableSnapshot: null,
        checkpoints: [],
    };
}

function normalizeMessageId(messageId) {
    if (messageId === null) return null;
    if (!Number.isSafeInteger(messageId) || messageId < 0) throw new TypeError('Streaming macro messageId must be a non-negative integer');
    return messageId;
}

function createResult(text, state, options = {}) {
    const cloneCollectionItems = options.cloneCollectionItems !== false;
    const patches = copyTokenPatches(state.patches, cloneCollectionItems);
    const imageIntents = copyImageIntents(state.imageIntents, cloneCollectionItems);
    const newPatchStart = Math.max(0, Number(options.newPatchStart) || 0);
    const newImageIntentStart = Math.max(0, Number(options.newImageIntentStart) || 0);
    return {
        sourceText: state.lastRawText,
        stableSourceLength: state.stableSourceLength,
        text,
        workingTable: options.includeWorkingTable === false ? null : cloneTable(state.workingTable),
        tableErrors: state.tableErrors.slice(),
        macroReplaced: state.macroReplaced,
        tableEditApplied: state.tableEditApplied,
        imageTransformed: state.imageTransformed,
        patches,
        newPatches: patches.slice(newPatchStart),
        imageIntents,
        newImageIntents: imageIntents.slice(newImageIntentStart),
        state: options.includePublicState === false ? null : clonePublicState(state, options),
    };
}

function clonePublicState(state, { includeWorkingTable = true } = {}) {
    return {
        wasStreaming: state.wasStreaming,
        hasProcessedMacros: state.hasProcessedMacros,
        lastMessageId: state.lastMessageId,
        lastProcessedText: state.lastProcessedText,
        lastRawText: state.lastRawText,
        lastWorkingTable: includeWorkingTable
            ? cloneTable(state.workingTable)
            : null,
        patches: cloneTokenPatches(state.patches),
        imageIntents: cloneImageIntents(state.imageIntents),
        macroReplaced: state.macroReplaced === true,
        tableEditApplied: state.tableEditApplied === true,
        imageTransformed: state.imageTransformed === true,
    };
}

function checkpoint(state, tokenStart) {
    state.checkpoints.push({
        cursor: state.rawCursor, tokenStart, outputLength: state.output.length,
        patchCount: state.patches.length, imageCount: state.imageIntents.length,
        errorCount: state.tableErrors.length, table: state.tableSnapshot,
        tableEventCursor: state.tableEventCursor,
        macroReplaced: state.macroReplaced, tableEditApplied: state.tableEditApplied,
        imageTransformed: state.imageTransformed, hasProcessedMacros: state.hasProcessedMacros,
        mode: state.mode, pendingToken: clonePendingToken(state.pendingToken),
        rawScanTail: state.rawScanTail,
    });
}

function rewindChangedSuffix(text, state, settings) {
    const previous = state.lastRawText;
    let common = 0;
    while (common < Math.min(text.length, previous.length) && text[common] === previous[common]) common++;
    let index = state.checkpoints.length - 1;
    while (index > 0 && state.checkpoints[index].cursor > common) index--;
    const saved = state.checkpoints[index];
    const plainEnd = state.checkpoints[index + 1]?.tokenStart ?? state.pendingToken?.sourceStart ?? previous.length;
    state.workingTable = cloneTable(saved.table);
    state.tableSnapshot = saved.table;
    state.resolverSession = createResolverSession(state.workingTable, settings);
    state.patches.length = saved.patchCount;
    state.imageIntents.length = saved.imageCount;
    state.tableErrors.length = saved.errorCount;
    state.tableEventCursor = saved.tableEventCursor;
    state.output = state.output.slice(0, saved.outputLength);
    state.rawCursor = saved.cursor;
    state.mode = saved.mode;
    state.pendingToken = clonePendingToken(saved.pendingToken);
    state.rawScanTail = saved.rawScanTail;
    for (const key of ['macroReplaced', 'tableEditApplied', 'imageTransformed', 'hasProcessedMacros']) state[key] = saved[key];
    state.checkpoints.length = index + 1;
    // Prose before the next token has no table/macro effects. Retain it without
    // rescanning it when the host retracts a provisional quote or code fence.
    if (state.mode === 'text') {
        const end = Math.max(saved.cursor, Math.min(common, plainEnd));
        const unchanged = previous.slice(saved.cursor, end);
        state.output += unchanged;
        state.rawCursor = end;
        state.rawScanTail = (state.rawScanTail + unchanged).slice(-MAX_START_MARKER_LENGTH);
    }
    state.lastRawText = previous.slice(0, state.rawCursor);
    return common;
}

function consumeDelta(delta, state, tableEvents, fullText) {
    // Source offsets use JavaScript string/DOM UTF-16 coordinates, including
    // when a transport frame ends between the two units of a surrogate pair.
    for (let offset = 0; offset < delta.length; offset++) {
        applyScheduledTableEvents(state, tableEvents, fullText);
        const sourceIndex = state.rawCursor++;
        consumeChar(delta[offset], sourceIndex, state);
    }
    applyScheduledTableEvents(state, tableEvents, fullText);
}

function applyScheduledTableEvents(state, events, source) {
    while (events[state.tableEventCursor]?.sourceLength === state.rawCursor) {
        const event = events[state.tableEventCursor++];
        try {
            if (stableId(source.slice(0, event.sourceLength)) !== event.sourceHash) {
                throw new Error('手工改表所在的续写边界已变化，未覆盖当前表格');
            }
            executeTableOperations(state.workingTable, event.operations, { source: 'history.manual' });
            state.tableSnapshot = cloneTable(state.workingTable);
            state.resolverSession.invalidate();
        } catch (error) {
            state.tableErrors.push(error);
        }
        checkpoint(state, state.rawCursor);
    }
}

function consumeChar(char, sourceIndex, state) {
    state.output += char;

    if (state.mode === 'macro') {
        consumePendingChar(char, state);
        if (state.pendingToken.raw.endsWith(MACRO_END)) {
            completeMacroToken(state, sourceIndex + 1);
        }
        return;
    }

    if (state.mode === 'tableEdit') {
        consumePendingChar(char, state);
        const status = consumeTableEditBoundaryChar(state.pendingToken.tableEditBoundary, char);
        if (status === 'complete') {
            completeTableEditToken(state);
        } else if (status === 'invalid') {
            // Keep the source text and any partial next marker already consumed.
            const scanTail = state.pendingToken.raw.slice(-MAX_START_MARKER_LENGTH);
            finishPendingToken(state, scanTail);
            const marker = detectCompletedStartMarker(state.rawScanTail);
            if (marker) beginPendingToken(marker.type, marker.text, sourceIndex, state);
        }
        return;
    }

    if (state.mode === 'image') {
        consumePendingChar(char, state);
        if (state.pendingToken.raw.length >= IMAGE_BLOCK_START.length + IMAGE_BLOCK_END.length && state.pendingToken.raw.endsWith(IMAGE_BLOCK_END)) {
            completeImageToken(state, sourceIndex + 1);
        }
        return;
    }

    state.rawScanTail = `${state.rawScanTail}${char}`.slice(-MAX_START_MARKER_LENGTH);
    const marker = detectCompletedStartMarker(state.rawScanTail);
    if (marker) {
        beginPendingToken(marker.type, marker.text, sourceIndex, state);
    }
}

function consumePendingChar(char, state) {
    state.pendingToken.raw += char;
}

function clonePendingToken(token) {
    if (!token) return null;
    const copy = { ...token };
    if (token.type === 'tableEdit') copy.tableEditBoundary = { ...token.tableEditBoundary };
    return copy;
}

function detectCompletedStartMarker(rawScanTail) {
    for (const marker of START_MARKERS) {
        if (rawScanTail.endsWith(marker)) {
            return {
                text: marker,
                type: markerToTokenType(marker),
            };
        }
    }
    return null;
}

function markerToTokenType(marker) {
    if (marker === MACRO_START) return 'macro';
    if (marker === TABLE_EDIT_START) return 'tableEdit';
    if (marker === IMAGE_BLOCK_START) return 'image';
    return 'text';
}

function beginPendingToken(type, marker, sourceIndex, state) {
    const outputStart = state.output.length - marker.length;
    const lineStart = state.output.lastIndexOf('\n', Math.max(0, outputStart - 1)) + 1;
    state.mode = type;
    state.pendingToken = {
        type,
        raw: marker,
        outputStart,
        sourceStart: sourceIndex - marker.length + 1,
        sourceLinePrefix: state.output.slice(lineStart, outputStart),
    };
    if (type === 'tableEdit') state.pendingToken.tableEditBoundary = createTableEditBoundaryState();
    state.rawScanTail = '';
}

function finishPendingToken(state, rawScanTail = '') {
    const tokenStart = state.pendingToken.sourceStart;
    state.mode = 'text';
    state.pendingToken = null;
    state.rawScanTail = rawScanTail;
    checkpoint(state, tokenStart);
}

function replacePendingOutput(replacement, state) {
    const outputStart = state.pendingToken.outputStart;
    state.output = `${state.output.slice(0, outputStart)}${replacement}`;
}

function completeMacroToken(state, sourceEnd) {
    const raw = state.pendingToken.raw;
    const macroName = raw.slice(MACRO_START.length, -MACRO_END.length).trim();

    if (macroName) {
        const result = state.resolverSession.resolve(macroName);
        if (result.resolved || result.displayText !== undefined) {
            // Invalid references display their diagnostic at the same source token.
            const replacementText = result.resolved ? result.content : result.displayText;
            replacePendingOutput(replacementText, state);
            state.hasProcessedMacros = true;
            state.macroReplaced = true;
            if (replacementText !== raw) {
                recordTokenPatch(state, {
                    kind: 'macro',
                    sourceEnd,
                    replacementText,
                });
            }
        }
    }

    finishPendingToken(state);
}

function completeTableEditToken(state) {
    applyTableToken(state.pendingToken.raw, state);
    finishPendingToken(state);
}

function applyTableToken(text, state) {
    let result;
    try {
        result = executeTableEditTokenOnTable(text, state.workingTable);
    } catch (error) {
        state.tableErrors.push(error);
        return { applied: false };
    }
    if (result.applied) {
        state.hasProcessedMacros = true;
        state.tableEditApplied = true;
        state.resolverSession.invalidate();
        state.tableSnapshot = cloneTable(state.workingTable);
    }
    return result;
}

function completeImageToken(state, sourceEnd) {
    const raw = state.pendingToken.raw;
    const outputStart = state.pendingToken.outputStart;
    const sourceStart = state.pendingToken.sourceStart;
    const renderedSourceText = normalizeTokenForRenderedPresentation(raw, state.pendingToken.sourceLinePrefix);
    let projectionText = renderedSourceText;
    let unresolvedToken = '';
    let promptError = null;
    try {
        const resolved = resolveImagePromptFields(renderedSourceText, state.resolverSession);
        projectionText = createImageBlockText(serializeImagePromptFields(resolved.promptInput));
        unresolvedToken = findUnresolvedImagePromptToken(resolved.promptInput);
        if (resolved.macroReplaced) state.macroReplaced = true;
    } catch (error) {
        if (error.kind !== 'validation') throw error;
        promptError = error;
    }

    if (projectionText !== raw) {
        replacePendingOutput(projectionText, state);
        state.imageTransformed = true;
        state.hasProcessedMacros = true;
        recordTokenPatch(state, { kind: 'image', sourceEnd, replacementText: projectionText });
    }

    const index = state.imageIntents.length;
    state.imageIntents.push(Object.freeze({
        id: `raw-image:${index}:${sourceStart}:${sourceEnd}`,
        index,
        slotKey: `raw:${index}`,
        sourceStart,
        sourceEnd,
        sourceText: raw,
        renderedSourceText,
        projectionText,
        outputStart,
        outputEnd: outputStart + projectionText.length,
        ready: !promptError && !unresolvedToken && state.tableErrors.length === 0,
        unresolvedToken,
        error: promptError || state.tableErrors[0] || null,
    }));
    finishPendingToken(state);
}

function recordTokenPatch(state, { kind, sourceEnd, replacementText }) {
    const token = state.pendingToken;
    const sourceStart = token.sourceStart;
    state.patches.push(Object.freeze({
        id: `${kind}:${sourceStart}:${sourceEnd}`,
        kind,
        sourceStart,
        sourceEnd,
        sourceText: token.raw,
        replacementText,
    }));
}

function cloneImageIntents(intents) {
    return copyImageIntents(intents, true);
}

function cloneTokenPatches(patches) {
    return copyTokenPatches(patches, true);
}

function copyImageIntents(intents, cloneItems) {
    if (!Array.isArray(intents)) return [];
    return cloneItems ? intents.map(intent => ({ ...intent })) : intents.slice();
}

function copyTokenPatches(patches, cloneItems) {
    if (!Array.isArray(patches)) return [];
    return cloneItems ? patches.map(patch => ({ ...patch })) : patches.slice();
}

export function executeTableEditTokenOnTable(tableEditToken, table) {
    const tags = extractTableEditTags(tableEditToken);
    if (tags.length === 0) {
        return { applied: false, executed: 0 };
    }

    const instructions = parseInstructions(tags);
    return executeTableOperations(table, instructions, {
        source: 'tableEdit',
        path: 'tableEdit',
    });
}
