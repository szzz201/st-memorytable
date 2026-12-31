import { requestChatSave, requestReplySave, trackReplyWork } from '../host/chatPersistence.js';
import { getContext } from '/scripts/extensions.js';
import { generationState, reportRuntimeFailure, releaseObservedHostStream, resetTransientGenerationState, rawImageIntentDispatcher, asyncRuntimeCommands, submitSourceImages } from './generationRun.js';
import { tracePipeline } from '../utils/pipelineTrace.js';
import { getSettings } from '../settings/settings.js';
import { clearGenerationPrompts } from '../prompt/promptInjector.js';
import { captureMessageBranchOwner, isMessageBranchOwnerCurrent } from '../message/model/messageBranchOwner.js';
import { wasAsyncRequested, cancelAsyncPipeline, finalizeAsyncPipeline } from './asyncPipelineBridge.js';
import { hasMessageSnapshot } from '../table/tableSnapshotStore.js';
import { getPrimaryTable, hasStoredTableData, compileStoredMessage, getTableDataRevision, getBaseTableBeforeMessage, commitMessageTableResult, getTableHistoryConflict } from '../table/tableManager.js';
import { processVoiceFrame } from '../voice/voiceRuntimeBridge.js';
import { refreshDataView } from './lifecyclePorts.js';
import { requestMessageProjection } from '../projection/messageProjectionCoordinator.js';
import { GENERATION_RUN_PHASE } from './generationRunState.js';
import { releaseChatImageHistoryMessage } from '../image/model/chatImageHistoryPresentation.js';
import { prepareReplacementBranchForGeneratedFrame } from './replacementBranch.js';
import { ensureActiveMessageBranchId, reconcileClonedSwipeBranches } from '../message/model/messageSwipeState.js';
import { finalizeContinueProjectionState, renderStreamingMacroFrame as renderStreamingMacroFrameState } from './streamingMacroRender.js';
import { commitDerivedMessageDisplay } from '../projection/messageDisplayCommit.js';
import { streamingProcessor } from '/script.js';
import { notify } from '../utils/notifications.js';

/**
 * 消息接收时触发（AI 回复渲染完成）
 *
 * CHARACTER_MESSAGE_RENDERED 事件在打开/切换聊天时会为所有已渲染的消息触发，
 * 必须仅对最后一条消息执行 tableEdit 解析，避免旧消息被重复执行导致数据累积。
 *
 * 先从同一表格基线编译正文，再提交该结果的展示、图片和表格；
 * 历史渲染不启动图片任务，也不重复提交已经存在的表格快照。
 */
const pendingGenerationFinalizers = new Map();

const interruptedRenderedMessages = new WeakSet();

const GENERATION_TERMINAL_MODE = Object.freeze({
    COMPLETED: 'completed',
    CANCELLED: 'cancelled',
});

/** 宿主写入回复后会先通知其他插件，再发出正式的渲染事件。 */
export function onReplyStored(messageId, generationType) {
    generationState.claimStoredReply(messageId, generationType, getContext());
}

export function onMessageReceived(chatId, generationType) {
    // getGroupChat renders greetings before publishing the group's metadata.
    // GROUP_CHAT_CREATED owns their table commit after CHAT_CHANGED initializes it.
    if (generationType === 'first_message' && getContext().groupId) return;
    // Consume the host generation identity synchronously, but do not hold its
    // rendering event open during network work. The next generation waits below.
    const frame = generationState.getGenerationFrame();
    const message = getContext()?.chat?.[chatId];
    const completion = finalizeGeneratedMessage(chatId, generationType).catch(error => {
        tracePipeline('generation.failed', { messageId: chatId, reason: error?.code || 'FINALIZATION_FAILED' });
        reportRuntimeFailure(error, 'MemoryTable 消息收束失败', frame?.settingsSnapshot || getSettings());
    });
    // Finalization assigns a branch synchronously, before its first await.
    pendingGenerationFinalizers.set(completion, {
        frame, owner: captureMessageBranchOwner(getContext(), chatId, message, frame?.hostIdentity),
    });
    void completion.finally(() => pendingGenerationFinalizers.delete(completion));
}

// Explicitly drain all work for shutdown/tests; foreground generation uses only
// the dependencies belonging to its current chat and active message branch.
export async function waitForGenerationFinalizers() {
    while (pendingGenerationFinalizers.size) await Promise.all([...pendingGenerationFinalizers.keys()]);
}

async function finalizeGeneratedMessage(chatId, generationType, {
    terminalMode = GENERATION_TERMINAL_MODE.COMPLETED,
} = {}) {
    const cancelled = terminalMode === GENERATION_TERMINAL_MODE.CANCELLED;
    const claim = claimGeneratedMessage(chatId, generationType, cancelled);
    if (!claim) return;
    const { settings, context, chat, isLastMessage, isFreshGeneration, generationFrame } = claim;
    const shouldRunAsyncPipeline = isFreshGeneration && (
        (generationFrame?.settingsSnapshot || settings).asyncProcessingEnabled
        || (generationFrame && wasAsyncRequested(generationFrame))
        || generationState.getAsyncStream()?.frame === generationFrame
    );
    claim.owner = captureMessageBranchOwner(context, chatId, chat, generationFrame?.hostIdentity);

    const state = compileFinalProjection(claim, chatId, cancelled);
    if (!state) return;
    let { compilation, needsSave } = state;
    if (shouldRunAsyncPipeline) {
        const finishReplyWork = trackReplyWork(chat, claim.owner.branchId);
        try {
            if (cancelled) {
                cancelAsyncPipeline({
                    frame: generationFrame,
                    chatId,
                    chatMsg: chat,
                });
            } else {
                await finalizeAsyncPipeline({
                    frame: generationFrame,
                    chatId,
                    chatMsg: chat,
                    baseTable: generationFrame.baseTable,
                    settings,
                    generationType,
                });
            }
        } catch (error) {
            console.error(cancelled
                ? '[MemoryTable] 中断生成事务取消失败:'
                : '[MemoryTable] 异步绘图处理失败:', error);
        } finally {
            finishReplyWork();
        }
        const committed = commitAsyncDisplay(claim, chatId, state);
        if (!committed) return;
        needsSave = committed.needsSave;
    } else {
        ({ compilation, needsSave } = commitMacroDisplay(claim, chatId, state));
    }
    if (!cancelled
        && !shouldRunAsyncPipeline
        && isLastMessage
        && (isFreshGeneration || !hasMessageSnapshot(chat))) {
        needsSave = commitTableResult(claim, chatId, compilation) || needsSave;
    }

    if (isFreshGeneration && !cancelled) {
        processVoiceFrame({
            message: chat, messageId: chatId, identity: generationFrame.hostIdentity,
            settings: generationFrame.settingsSnapshot,
            getTable: () => getPrimaryTable(), from: generationFrame.committedPrefixText.length,
        });
    }
    if (needsSave) {
        const save = isFreshGeneration ? requestReplySave : requestChatSave;
        save({ transactionKey: `memorytable:message-commit:${chatId}` });
    }
    if (isLastMessage) {
        refreshDataView();
    }
    requestMessageProjection(chatId, 'message-lifecycle');
    if (
        isFreshGeneration
        && generationState.getGenerationFrame() === generationFrame
    ) {
        generationState.clearGenerationFrame();
        releaseObservedHostStream();
    }
}

function claimGeneratedMessage(chatId, generationType, cancelled) {
    const settings = getSettings();
    if (!settings.enabled) {
        resetTransientGenerationState({ clearPendingBaseTable: true });
        return null;
    }

    const context = getContext();
    // 酒馆新建聊天时先换掉聊天数据，再发 CHAT_CHANGED。人物表在那时才建立，
    // 之前的重绘不处理，开场白随后会有正式的渲染事件。
    if (!hasStoredTableData()) return null;
    const chat = context.chat[chatId];
    if (!chat || chat.is_user) return null;
    if (typeof chat.mes !== 'string' || !chat.mes.trim()) return null;

    // SillyTavern's streaming error path emits GENERATION_ENDED first and then
    // re-emits CHARACTER_MESSAGE_RENDERED for normal/regenerate. The cancelled
    // transaction already owns that commit; consume the one duplicate render
    // without letting it fall through to historical table parsing.
    if (!cancelled && interruptedRenderedMessages.has(chat)) {
        interruptedRenderedMessages.delete(chat);
        requestMessageProjection(chatId, 'message-lifecycle');
        return null;
    }

    const pendingFrame = generationState.getGenerationFrame();
    if (!cancelled && generationState.getPhase() === GENERATION_RUN_PHASE.FINALIZING
        && pendingFrame?.messageId === chatId && pendingFrame.committedMessageText === chat.mes) {
        // A second host render is view-only while the owned transaction finishes.
        requestMessageProjection(chatId, 'message-lifecycle');
        return null;
    }

    const isLastMessage = chatId === context.chat.length - 1;
    // The matching generation identity is the only authority for finalization.
    // An async stream is owned by that identity; it must not independently make
    // an unrelated render look fresh or bypass one-time identity consumption.
    const isFreshGeneration = generationState.consumeFreshGeneratedMessage(chatId, generationType, context);
    tracePipeline(isFreshGeneration ? 'eligibility.accepted' : 'eligibility.skipped', {
        runId: generationState.getGenerationFrame()?.runId || '', messageId: chatId,
        renderedType: generationType || '', reason: isFreshGeneration ? 'owned-generation' : 'not-current-generation',
    });
    if (cancelled && !isFreshGeneration) return null;
    if (!isFreshGeneration && generationState.isReplyAwaitingCommit(chatId, context)) {
        // 其他插件会在宿主正式提交之前重绘这条回复。这里只更新显示，表格由本轮生成提交。
        requestMessageProjection(chatId, 'message-lifecycle');
        return null;
    }
    if (!isFreshGeneration && getTableHistoryConflict()) {
        requestMessageProjection(chatId, 'table-history-failed');
        return null;
    }
    let generationFrame = null;

    if (isFreshGeneration) {
        try {
            generationFrame = generationState.finalizeGenerationFrame(chatId, chat.mes);
            if (String(generationFrame.processingGeneratedText ?? '')) {
                releaseChatImageHistoryMessage(chat);
            }
            prepareReplacementBranchForGeneratedFrame(generationFrame, chatId, chat, context);
            ensureActiveMessageBranchId(chat);
        } catch (error) {
            console.error('[MemoryTable] 最终消息无法与生成文本帧对齐或建立替换分支，本轮派生处理已停止:', error);
            notify('error', 'MemoryTable 无法确认本轮替换消息身份，本轮表格与绘图派生结果未提交', 'MemoryTable');
            resetTransientGenerationState({ clearPendingBaseTable: true });
            return null;
        }
    }
    return { settings, context, chat, isLastMessage, isFreshGeneration, generationFrame };
}

function compileFinalProjection(claim, chatId, cancelled) {
    const { context, chat, isFreshGeneration, generationFrame } = claim;
    let finalStreamingProjection = null;
    let compilation = null;
    let needsSave = false;
    if (isFreshGeneration && generationFrame) {
        try {
            const finalProjectionOptions = {
                currentState: generationState.getStreamingMacroRender(),
                chatId,
                chatMsg: chat,
                generatedText: generationFrame.committedProcessingText,
                existingPrefix: generationFrame.committedPrefixText,
                baseTable: generationFrame.committedPreservesExistingPrefix ? generationFrame.baseTable : generationFrame.messageBaseTable,
                tableEvents: generationFrame.committedPreservesExistingPrefix ? [] : generationFrame.manualTableEvents,
                sourceRevision: generationFrame.sourceRevision,
                reconcileImageIntents: intents => rawImageIntentDispatcher.reconcileImageIntents(intents, chat),
            };
            finalStreamingProjection = generationFrame.generationType === 'continue'
                && generationFrame.committedPreservesExistingPrefix
                ? finalizeContinueProjectionState(finalProjectionOptions)
                : renderStreamingMacroFrameState({
                    ...finalProjectionOptions,
                    persistProjection: true,
                });
            generationState.setStreamingMacroRender(finalStreamingProjection.state);
            compilation = finalStreamingProjection.state.runner.getCompilation();
            if (!cancelled) submitSourceImages(finalStreamingProjection.readyImageIntents, {
                messageId: chatId,
                messageObj: chat,
                context,
                settingsSnapshot: generationFrame.settingsSnapshot,
            });
            needsSave = finalStreamingProjection.projectionStateChanged;
        } catch (error) {
            tracePipeline('generation.failed', { runId: generationFrame.runId, messageId: chatId, reason: 'SOURCE_PROJECTION_FAILED' });
            reportRuntimeFailure(error, 'MemoryTable 正文投影失败', generationFrame.settingsSnapshot);
            resetTransientGenerationState({ clearPendingBaseTable: true });
            return null;
        }
    }
    return { compilation, needsSave };
}

function commitAsyncDisplay(claim, chatId, state) {
    const { chat, generationFrame, owner } = claim;
    const { compilation } = state;
    let { needsSave } = state;

    // Awaiting the optional runtime can overlap a replacement generation.
    // Never let an older finalizer mutate the new run's display state.
    if (generationState.getGenerationFrame() !== generationFrame
        || !isMessageBranchOwnerCurrent(owner, getContext())) return null;
    try {
        needsSave = commitDerivedMessageDisplay(chatId, chat, {
            baseTable: generationFrame.baseTable,
            generationFrame,
            kind: 'async',
            expectedSourceText: generationFrame.committedMessageText,
            compilation, persist: false,
        }) || needsSave;
    } catch (error) {
        reportRuntimeFailure(error, 'MemoryTable 正文显示更新失败', generationFrame.settingsSnapshot);
    }
    generationState.clearStreamingMacroRender();
    return { needsSave };
}

function commitMacroDisplay(claim, chatId, state) {
    const { settings, chat, isFreshGeneration, generationFrame } = claim;
    let { compilation, needsSave } = state;
    try {
        const baseTable = generationFrame?.baseTable || generationState.takeBaseTable();
        if (isFreshGeneration && generationFrame) {
            needsSave = commitDerivedMessageDisplay(chatId, chat, {
                baseTable,
                generationFrame,
                kind: 'macro',
                expectedSourceText: generationFrame.committedMessageText,
                compilation, persist: false,
            }) || needsSave;
        } else {
            compilation = compileStoredMessage(chatId, chat, { baseTable });
            needsSave = commitDerivedMessageDisplay(chatId, chat, { compilation, baseTable, persist: false }) || needsSave;
        }
        generationState.clearStreamingMacroRender();
    } catch (error) {
        reportRuntimeFailure(error, 'MemoryTable 正文显示更新失败', generationFrame?.settingsSnapshot || settings);
    }
    return { compilation, needsSave };
}

function commitTableResult(claim, chatId, compilation) {
    const { settings, chat, generationFrame } = claim;
    try {
        if (generationFrame && generationFrame.dataRevision !== getTableDataRevision()) {
            tracePipeline('table.rejected', { runId: generationFrame.runId, messageId: chatId, reason: 'TABLE_DATA_CONFLICT' });
            throw new Error('表格已被人工修改，未提交旧生成的表格操作');
        }
        const transactionBase = getBaseTableBeforeMessage(chatId);
        if (!compilation) throw new Error('消息尚未成功编译，未提交表格');
        if (compilation.tableErrors.length) throw compilation.tableErrors[0];
        commitMessageTableResult(chat, {
            kind: 'tableEdit', baseTable: transactionBase, resultTable: compilation.workingTable,
            continuePrefix: generationFrame?.generationType === 'continue' ? generationFrame.existingPrefix : null,
        });
        return true;
    } catch (error) {
        reportRuntimeFailure(error, 'MemoryTable 表格提交失败', generationFrame?.settingsSnapshot || settings);
    }
    return false;
}

function cancelFailedGeneration() {
    const frame = generationState.getGenerationFrame();
    if (!frame || generationState.getPhase() !== GENERATION_RUN_PHASE.GENERATING) return;

    const context = getContext();
    const chatId = frame.messageId;
    const chat = Number.isInteger(chatId) ? context.chat?.[chatId] : null;
    const committedText = typeof chat?.mes === 'string' ? chat.mes : '';
    const hasCommittedPartial = Boolean(
        frame.hasTransportSnapshot
        && chatId === context.chat.length - 1
        && chat
        && !chat.is_user
        && committedText.trim()
        && committedText !== '...'
        && committedText !== String(frame.existingPrefix ?? ''),
    );
    if (!hasCommittedPartial) {
        resetTransientGenerationState({ clearPendingBaseTable: true });
        return;
    }

    // onErrorStreaming re-emits CHARACTER_MESSAGE_RENDERED only for these
    // generation kinds. Mark that duplicate before consuming the run identity.
    const suppressNextRendered = !['swipe', 'impersonate', 'continue'].includes(frame.generationType);
    if (suppressNextRendered) interruptedRenderedMessages.add(chat);

    void finalizeGeneratedMessage(chatId, frame.generationType, {
        terminalMode: GENERATION_TERMINAL_MODE.CANCELLED,
    }).catch(error => {
        console.error('[MemoryTable] 流式错误后取消生成事务失败:', error);
        if (generationState.getGenerationFrame() === frame) {
            resetTransientGenerationState({ clearPendingBaseTable: true });
        }
    });
}

export function onGenerationStopped() {
    clearGenerationPrompts();
    // SillyTavern's user-stop path sets StreamingProcessor.isFinished=true and
    // then still calls onFinishStreaming(), which commits and renders the
    // retained partial reply. Freeze incremental work, but keep this run owned
    // until that authoritative host render arrives.
    if (generationState.markUserStoppedTransport({ clearPendingBaseTable: true })) return;
    asyncRuntimeCommands.reset();
}

export function onGenerationEnded() {
    clearGenerationPrompts();
    const currentChat = getContext()?.chat;
    if (Array.isArray(currentChat) && currentChat.length) reconcileClonedSwipeBranches(currentChat.at(-1));
    // Normal completion and user stop both emit GENERATION_ENDED before the
    // final rendered event. Only onErrorStreaming marks isStopped=true.
    if (streamingProcessor?.isStopped !== true) return;
    cancelFailedGeneration();
}

export function getPendingFinalizerDependencies(frame, context) {
    return [...pendingGenerationFinalizers].filter(([, entry]) => (
        entry.frame && entry.frame === frame
        && isMessageBranchOwnerCurrent(entry.owner, context)
        && entry.frame.dataRevision === getTableDataRevision()
    )).map(([completion]) => completion);
}
