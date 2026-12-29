import { getContext } from '/scripts/extensions.js';
import { generationState, resetTransientGenerationState, invalidateGenerationDependencies, asyncRuntimeCommands, warmImageRuntimeForGeneration, getGenerationDependencySignal } from './generationRun.js';
import { getEffectiveGenerationTable, getBaseTableBeforeMessage, getTablesData, getTableDataRevision, getPrimaryTable } from '../table/tableManager.js';
import { getTableTransaction } from '../table/tableHistoryTransactions.js';
import { executeTableOperations } from '../table/model/tableOperationModel.js';
import { getActiveManualTableHistory } from '../table/manualTableHistory.js';
import { getSettings } from '../settings/settings.js';
import { GenerationTextFrame } from './generationTextFrame.js';
import { createMessageBranchId } from '../message/model/messageSwipeState.js';
import { readCurrentChapterContentFromContext } from '../host/currentChapterContent.js';
import { captureHostChatIdentity, hasActiveHostChat, isHostChatIdentityCurrent, regeneratesExistingReply } from '../host/hostGenerationContract.js';
import { createTablePromptValues, resolveTablePromptUserName } from '../prompt/tablePromptTemplateRenderer.js';
import { beginPromptAssembly, clearGenerationPrompts, injectGenerationPrompts, isAssemblingPrompt } from '../prompt/promptInjector.js';
import { shouldInjectMemoryTableForGeneration } from './productBehaviorPolicy.js';
import { clearMessageProjectionState } from '../projection/messageProjectionCoordinator.js';
import { tracePipeline } from '../utils/pipelineTrace.js';
import { GENERATION_RUN_PHASE } from './generationRunState.js';
import { getPendingFinalizerDependencies } from './generationFinalize.js';
import { getPendingTableReplay } from '../table/tableEditReplayLifecycle.js';
import { notify } from '../utils/notifications.js';

let generationStartError = null;

let startupError = null;

// ---------------------------------------------------------------------------
//  模块状态
// ---------------------------------------------------------------------------

// 生成期临时状态统一由 generationState 拥有；事件处理器只读写它的公开方法。

// ---------------------------------------------------------------------------
//  事件处理
// ---------------------------------------------------------------------------

function createGenerationTextFrame(generationType) {
    const context = getContext();
    const chat = Array.isArray(context.chat) ? context.chat : [];
    const pendingBaseTable = generationState.peekBaseTable();
    let messageId = null;
    let existingPrefix = '';
    const replacesReply = generationType === 'swipe' || regeneratesExistingReply(generationType, context);
    let baseTable = pendingBaseTable || getEffectiveGenerationTable(replacesReply ? generationType : 'normal');

    if (generationType === 'continue') {
        messageId = chat.length - 1;
        const message = chat[messageId];
        if (!message || message.is_user || typeof message.mes !== 'string') {
            throw new Error('continue 开始时不存在可续写的 AI 消息');
        }
        existingPrefix = message.mes;
        baseTable = getEffectiveGenerationTable('continue');
    } else if (replacesReply) {
        messageId = chat.length - 1;
        if (messageId < 0) {
            throw new Error(`${generationType} 开始时不存在目标消息`);
        }
        baseTable = pendingBaseTable || getBaseTableBeforeMessage(messageId);
    }

    const primaryTable = baseTable;
    const messageBaseTable = generationType === 'continue' ? getBaseTableBeforeMessage(messageId) : baseTable;
    const previousTransaction = generationType === 'continue' ? getTableTransaction(chat[messageId]) : null;
    const hasRetainedFacts = previousTransaction?.kind === 'async';
    if (hasRetainedFacts) executeTableOperations(messageBaseTable, previousTransaction.operations, { source: 'continue.history' });
    const manualTableEvents = generationType === 'continue'
        ? getActiveManualTableHistory(chat, getTablesData().manualHistory)
            .filter(entry => entry.afterMessageId === messageId && (!entry.embedded || !hasRetainedFacts))
        : [];
    const settingsSnapshot = structuredClone(getSettings());
    return new GenerationTextFrame({
        messageId,
        generationType,
        replacementBranchId: generationType === 'regenerate' ? createMessageBranchId() : '',
        existingPrefix,
        baseTable,
        messageBaseTable,
        manualTableEvents,
        sourceRevision: Number(primaryTable?.schemaRevision) || 0,
        novelContent: readCurrentChapterContentFromContext(context),
        hostIdentity: captureHostChatIdentity(context),
        settingsSnapshot,
        promptValues: createTablePromptValues({ settings: settingsSnapshot, table: baseTable, userName: resolveTablePromptUserName(context) }),
        dataRevision: getTableDataRevision(),
        expectedMessage: generationType === 'continue' || generationType === 'swipe' ? chat[messageId] : null,
    });
}

function onGenerationStarted(type, _options, dryRun) {
    // Prompt/count dry-runs are not real generations and must not disturb a
    // foreground generation that is still awaiting its final message event.
    if (dryRun) return;
    if (!hasActiveHostChat(getContext())) {
        resetTransientGenerationState({ clearPendingBaseTable: true });
        return;
    }
    const generationType = String(type || 'normal');
    if (!shouldInjectMemoryTableForGeneration(generationType, { dryRun: false })) {
        return;
    }
    invalidateGenerationDependencies();
    asyncRuntimeCommands.reset();

    const frame = createGenerationTextFrame(generationType);
    if (frame.messageId !== null && generationType !== 'continue') {
        clearMessageProjectionState(frame.messageId, { schedule: false });
    }
    generationState.beginGeneration(generationType, { dryRun: false, frame });
    beginPromptAssembly(frame);
    generationState.takeBaseTable();
    warmImageRuntimeForGeneration(getSettings());
    tracePipeline('generation.started', { runId: frame.runId, operation: generationType, dataRevision: frame.dataRevision });
}

export function getPromptMacroValues() {
    const context = getContext();
    const frame = generationState.getGenerationFrame();
    if (frame && isAssemblingPrompt(frame) && generationState.getPhase() === GENERATION_RUN_PHASE.GENERATING
        && isHostChatIdentityCurrent(frame.hostIdentity, context)) {
        return frame.promptValues;
    }
    const settings = getSettings();
    return createTablePromptValues({ settings, table: settings.enabled ? getPrimaryTable() : null, userName: resolveTablePromptUserName(context) });
}

/** 插件没有启动成功时，表格和宏都不可用：之后的发送会停下，并说明这个原因。 */
export function reportStartupFailure(error) {
    startupError = new Error(`插件没有启动成功：${error.message}`, { cause: error });
}

// SillyTavern catches event-listener errors. Its interceptor's explicit abort
// is the boundary that actually prevents sending a request with invalid context.
export function interceptGeneration(_chat, _contextSize, abort, type) {
    const generationType = type || 'normal';
    if (!shouldInjectMemoryTableForGeneration(generationType)) return;
    try {
        if (!getSettings().enabled) return;
        const context = getContext();
        if (!hasActiveHostChat(context)) return;
        if (startupError) throw startupError;
        if (generationStartError) throw generationStartError;
        const frame = generationState.requireGenerationFrame();
        if (frame.generationType !== generationType || !isHostChatIdentityCurrent(frame.hostIdentity, context)) {
            throw new Error('生成上下文已发生变化，请重新发起生成');
        }
        injectGenerationPrompts(frame);
    } catch (error) {
        abort(true);
        resetTransientGenerationState({ clearPendingBaseTable: true });
        console.error('[MemoryTable] 生成准备失败，已阻止本轮请求:', error);
        notify('error', error.message, 'MemoryTable 已停止生成');
    }
}

async function startGenerationAfterDependencies(type, options, dryRun) {
    if (dryRun || !shouldInjectMemoryTableForGeneration(type || 'normal')) {
        onGenerationStarted(type, options, dryRun);
        return;
    }
    const identity = captureHostChatIdentity(getContext());
    const signal = getGenerationDependencySignal();
    await waitForCurrentGenerationDependencies(type, identity, signal);
    // The owner is checked once at the commit boundary, including empty waits.
    if (!signal.aborted && isHostChatIdentityCurrent(identity, getContext()) && getSettings().enabled) {
        onGenerationStarted(type, options, dryRun);
    }
}

async function waitForCurrentGenerationDependencies(type, identity, signal) {
    // Replacement branches start from the table BEFORE the replaced reply.

    let release;
    const invalidated = new Promise(resolve => {
        release = resolve;
        signal.addEventListener('abort', release, { once: true });
    });
    try {
        while (!signal.aborted && isHostChatIdentityCurrent(identity, getContext())) {
            const context = getContext();
            const frame = generationState.getGenerationFrame();
            const replacesReply = type === 'swipe' || regeneratesExistingReply(type, context);
            const dependencies = replacesReply ? [] : getPendingFinalizerDependencies(frame, context);
            const replay = getPendingTableReplay(context);
            if (replay) dependencies.push(replay);
            if (!dependencies.length) return;
            await Promise.race([Promise.all(dependencies), invalidated]);
        }
        // A chat/edit/swipe change releases the barrier without letting this
        // delayed listener create a frame or prompt for an unrelated context.
    } finally {
        signal.removeEventListener('abort', release);
    }
}

export async function handleGenerationStarted(type, options, dryRun) {
    // 上一次发送可能被其他扩展提前终止，未走到请求组装完成事件。
    clearGenerationPrompts();
    if (dryRun) return;
    generationStartError = null;
    try {
        if (!getSettings().enabled) {
            resetTransientGenerationState({ clearPendingBaseTable: true });
            return;
        }
        await startGenerationAfterDependencies(type, options, dryRun);
    } catch (error) {
        generationStartError = error;
        resetTransientGenerationState({ clearPendingBaseTable: true });
        console.error('[MemoryTable] 生成上下文准备失败:', error);
    }
}
