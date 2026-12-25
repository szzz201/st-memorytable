import { requestChatSave } from '../host/chatPersistence.js';
import { MessageEditLifecycleCoordinator } from './messageEditLifecycleCoordinator.js';
import { getContext } from '/scripts/extensions.js';
import { rollbackAndReplayTableEdits, isPendingGeneratedSwipe, restoreTableBeforeMessage, resetTableToEmptyTemplate } from '../table/tableEditReplayLifecycle.js';
import { clearMessageProjectionState, requestMessageProjection, clearAllMessageProjectionStates, requestAllMessageProjections } from '../projection/messageProjectionCoordinator.js';
import { clearMemoryTableDisplayText } from '../message/model/messageDisplayText.js';
import { refreshDataView } from './lifecyclePorts.js';
import { commitDerivedMessageDisplay } from '../projection/messageDisplayCommit.js';
import { getSettings } from '../settings/settings.js';
import { hasActiveHostChat, captureHostChatIdentity, isHostChatIdentityCurrent } from '../host/hostGenerationContract.js';
import { resetTransientGenerationState, rawImageIntentDispatcher, generationState } from './generationRun.js';
import { syncPrimaryTableToChat, replaceCurrentTable, saveSnapshot, hasStoredTableData, restoreFromLatestSnapshot, getTablesData, findLatestSnapshot, getTableDataRevision, pruneTableHistory } from '../table/tableManager.js';
import { invalidateTableTimelineIndex } from '../table/tableTimelineIndex.js';
import { getMessageSnapshot, pruneInactiveSwipesForMessage } from '../table/tableSnapshotStore.js';
import { reconcileClonedSwipeBranches, createMessageBranchId } from '../message/model/messageSwipeState.js';
import { adoptReplacementGenerationBranch } from './replacementBranch.js';
import { clearNaturalSegmentRegistryCache } from '../message/model/naturalSegmentRegistry.js';
import { beginChatImageHistoryPresentation } from '../image/model/chatImageHistoryPresentation.js';
import { refreshSwipeButtons } from '/script.js';
import { runCooperatively, SupersededTaskError } from '../utils/cooperativeTask.js';

const editedMessageReplays = new Map();

const messageEditCoordinator = new MessageEditLifecycleCoordinator({
    rollbackTable: async messageId => {
        const context = getContext();
        const message = context.chat?.[messageId];
        if (!message || message.is_user) {
            throw new Error(`无法回滚消息 #${messageId}`);
        }
        await changeTableHistory(messageId, () => rollbackAndReplayTableEdits(messageId, message, {
            persist: false,
            onReplayed: entries => {
                for (const entry of entries) {
                    editedMessageReplays.set(entry.index, entry);
                    clearMessageProjectionState(entry.index, { schedule: false });
                    clearMemoryTableDisplayText(entry.message);
                }
            },
        }));
        refreshDataView();
    },
    invalidateDerivedText: messageId => {
        const message = getContext().chat?.[messageId];
        if (!message || message.is_user) {
            throw new Error(`无法使消息 #${messageId} 的派生文本失效`);
        }
        clearMessageProjectionState(messageId, { schedule: false });
        clearMemoryTableDisplayText(message);
    },
    projectMessage: messageId => {
        const numericId = Number(messageId);
        const replay = editedMessageReplays.get(numericId);
        editedMessageReplays.delete(numericId);
        commitDerivedMessageDisplay(numericId, getContext().chat[numericId], {
            baseTable: replay.baseTable,
            compilation: replay.compilation,
            settings: getSettings(),
            recompile: true,
            persist: false,
        });
        requestMessageProjection(numericId, 'message-lifecycle');
    },
});

let projectedChatIdentity = null;

/** Failed history remains visible, but cannot be used as a new compilation baseline. */
async function changeTableHistory(messageId, change, reason = 'TABLE_HISTORY_CONFLICT') {
    const context = getContext();
    const data = getTablesData();
    const identity = captureHostChatIdentity(context);
    const owners = context.chat.map(message => ({ message, source: message.mes, swipe: message.swipe_id }));
    const isCurrent = () => isHostChatIdentityCurrent(identity, getContext())
        && context.chat.length === owners.length
        && owners.every((owner, index) => context.chat[index] === owner.message
            && owner.message.mes === owner.source && owner.message.swipe_id === owner.swipe);
    try {
        const result = await change();
        if (!isCurrent()) throw new SupersededTaskError();
        return result;
    } catch (error) {
        if (error instanceof SupersededTaskError || !isCurrent()) throw new SupersededTaskError();
        data.replayConflict = { messageId: Number(messageId), reason };
        requestChatSave();
        refreshDataView();
        requestAllMessageProjections(document.querySelector('#chat'), 'table-history-failed');
        // The host event boundary owns the one user-facing error and its stack.
        throw error;
    }
}

/**
 * 消息编辑时触发
 */
export async function onMessageEdited(mesId) {
    const settings = getSettings();
    if (!settings.enabled) return;

    const context = getContext();
    if (!hasActiveHostChat(context)) return;
    const chat = context.chat[mesId];
    if (!chat || chat.is_user) return;

    resetTransientGenerationState({ clearPendingBaseTable: true });
    editedMessageReplays.clear();
    const identity = captureHostChatIdentity(context);
    const source = chat.mes;
    const swipe = chat.swipe_id;
    await messageEditCoordinator.onMessageEdited(Number(mesId), {
        isCurrent: () => isHostChatIdentityCurrent(identity, getContext()) && context.chat[mesId] === chat && chat.mes === source && chat.swipe_id === swipe,
    });
}

export async function onMessageUpdated(mesId) {
    const numericId = Number(mesId);
    if (!editedMessageReplays.has(numericId)) return;
    const identity = captureHostChatIdentity(getContext());
    const entries = [...editedMessageReplays.entries()].sort(([a], [b]) => a - b);
    const revision = getTableDataRevision();
    const isCurrent = () => isHostChatIdentityCurrent(identity, getContext()) && getTableDataRevision() === revision;
    await runCooperatively((function* () {
        for (const [index] of entries) {
            messageEditCoordinator.onMessageUpdated(index);
            yield;
        }
    })(), { isCurrent });
    if (!isCurrent()) throw new SupersededTaskError();
    requestChatSave({ transactionKey: `memorytable:edited-display:${numericId}` });
}

/**
 * 消息滑动切换时触发
 *
 * 滑动后 CHARACTER_MESSAGE_RENDERED 事件会触发 onMessageReceived，
 * 需要把基准表格暂存到 pendingBaseTable，供 onMessageReceived 使用。
 */
export async function onMessageSwiped(chatId) {
    const context = getContext();
    if (!hasActiveHostChat(context)) return;
    reconcileClonedSwipeBranches(context.chat?.[chatId]);
    resetTransientGenerationState({ clearPendingBaseTable: true });
    clearMessageProjectionState(chatId, { schedule: false });
    rawImageIntentDispatcher.resetInvalidPendingBindings(context?.chat);
    const settings = getSettings();
    if (!settings.enabled) return;

    const chat = context.chat[chatId];
    if (!chat || chat.is_user) return;

    await changeTableHistory(chatId, async () => {
        if (isPendingGeneratedSwipe(chat)) {
            // 右滑生成新候选时，当前 swipe 还没有正文与快照。
            // 只回到本消息之前的基准状态供新候选生成使用，不给未完成分叉写快照。
            // SillyTavern creates the new swipe by cloning the current live
            // message.extra. Give that pending candidate a fresh branch and remove
            // only the cloned active-branch derived state; inactive swipes remain.
            adoptReplacementGenerationBranch(chat, createMessageBranchId());
            rawImageIntentDispatcher.resetMessage(chat);
            invalidateTableTimelineIndex(context.chat);
            generationState.setBaseTable(restoreTableBeforeMessage(chatId));
            requestChatSave();
            console.log(`[MemoryTable] 消息 #${chatId}：新 swipe 生成前已回到分叉起点`);
        } else {
            const activeSnapshot = getMessageSnapshot(chat, getTablesData().history);
            if (activeSnapshot) {
                // 已存在的 swipe 分叉直接恢复它自己的快照。
                // 基准表格仍暂存给后续渲染宏使用。
                generationState.setBaseTable(restoreTableBeforeMessage(chatId));
                replaceCurrentTable(activeSnapshot);
                saveSnapshot(chat);
                requestChatSave();
                console.log(`[MemoryTable] 消息 #${chatId}：已恢复当前 swipe 的独立快照`);
            } else {
                // 没有分叉快照的旧消息/手动新增 swipe，回到上文后重放当前消息指令。
                const identity = captureHostChatIdentity(context);
                const source = chat.mes;
                const swipe = chat.swipe_id;
                const baseTable = await rollbackAndReplayTableEdits(chatId, chat);
                if (!isHostChatIdentityCurrent(identity, getContext()) || context.chat[chatId] !== chat || chat.mes !== source || chat.swipe_id !== swipe) throw new SupersededTaskError();
                generationState.setBaseTable(baseTable);
            }
        }
        const data = getTablesData();
        if (data.replayConflict?.messageId >= Number(chatId)) delete data.replayConflict;
    });

    refreshDataView();
    requestMessageProjection(chatId, 'message-lifecycle');
}

/**
 * 聊天切换时触发
 */
export async function onChatChanged() {
    const context = getContext();
    projectedChatIdentity = null;
    clearNaturalSegmentRegistryCache();
    editedMessageReplays.clear();
    beginChatImageHistoryPresentation(context?.chat);
    resetTransientGenerationState({ clearPendingBaseTable: true });
    clearAllMessageProjectionStates();
    invalidateTableTimelineIndex();
    if (!hasActiveHostChat(context)) {
        refreshDataView();
        return;
    }
    let repairedBranches = false;
    for (const message of context.chat || []) repairedBranches = reconcileClonedSwipeBranches(message) || repairedBranches;
    const needsInitialState = !hasStoredTableData();
    const result = syncPrimaryTableToChat();
    const restored = needsInitialState && restoreFromLatestSnapshot();
    if (restored || result.changed || repairedBranches) {
        requestChatSave();
    }
    projectedChatIdentity = captureHostChatIdentity(context);

    refreshDataView();

    requestAllMessageProjections(
        document.querySelector('#chat'),
        'chat-changed',
    );
}

export async function onGroupChatCreated() {
    const context = getContext();
    if (!getSettings().enabled || !context.groupId || context.chat.length === 0) return;
    const identity = captureHostChatIdentity(context);
    await changeTableHistory(0, () => rollbackAndReplayTableEdits(0, context.chat[0], {
        onReplayed: entries => {
            for (const entry of entries) {
                commitDerivedMessageDisplay(entry.index, entry.message, {
                    compilation: entry.compilation,
                    baseTable: entry.baseTable,
                    settings: getSettings(),
                    persist: false,
                });
            }
        },
    }));
    if (!isHostChatIdentityCurrent(identity, getContext())) throw new SupersededTaskError();
    refreshDataView();
    requestAllMessageProjections(document.querySelector('#chat'), 'group-created');
}

/**
 * 消息删除时触发
 *
 * 消息被删除后，需要将表格状态恢复到当前剩余消息中最新的快照。
 * 如果没有任何快照（例如删除了唯一含快照的消息），则重置表格为模板初始空状态。
 */
export async function onMessageDeleted() {
    rawImageIntentDispatcher.resetInvalidPendingBindings(getContext()?.chat);
    const activeFrame = generationState.getGenerationFrame();
    const isRegenerateReplacement = activeFrame?.generationType === 'regenerate';
    if (!isRegenerateReplacement) {
        resetTransientGenerationState({ clearPendingBaseTable: true });
    }
    clearAllMessageProjectionStates();
    const settings = getSettings();
    if (!settings.enabled || !hasActiveHostChat(getContext())) {
        refreshDataView();
        return;
    }

    // 消息已被删除，需要将表格数据回滚到剩余消息中最新的快照
    await changeTableHistory(getContext().chat.length - 1, () => {
        const latestSnapshot = findLatestSnapshot(); // 从 chat 末尾向前搜索
        if (latestSnapshot) {
            // 找到了快照，恢复到那个状态
            replaceCurrentTable(latestSnapshot.snapshot);
            console.log(`[MemoryTable] 消息删除：已恢复到消息 #${latestSnapshot.index} 的快照`);
        } else {
            // 没有任何快照了，重置表格到模板初始状态（保留列结构，清空数据行）
            resetTableToEmptyTemplate();
            console.log('[MemoryTable] 消息删除：无可用快照，已重置表格为空');
        }
        pruneTableHistory();
        const data = getTablesData();
        if (data.replayConflict?.reason === 'TABLE_HISTORY_RESTORE_FAILED'
            || data.replayConflict?.messageId >= getContext().chat.length) delete data.replayConflict;
        requestChatSave(); // 持久化到 chatMetadata，不创建新快照
        if (isRegenerateReplacement && activeFrame === generationState.getGenerationFrame()) {
            activeFrame.dataRevision = getTableDataRevision();
        }
    }, 'TABLE_HISTORY_RESTORE_FAILED');

    refreshDataView();
    requestAllMessageProjections(
        document.querySelector('#chat'),
        'message-deleted',
    );
}

export function onMessageSwipeDeleted() {
    rawImageIntentDispatcher.resetInvalidPendingBindings(getContext()?.chat);
}

/**
 * 用户沿当前回复继续对话时，收束上一条 AI 消息的 swipe 分叉。
 *
 * SillyTavern 的 swipe 是同一条 AI 消息上的多个候选分叉。只要用户在当前分叉
 * 后继续发送新消息，就表示这条路径被选中；其它候选分叉及其快照必须从消息
 * JSON 中彻底移除，避免后续对话形成无限分叉树。
 */
export async function onMessageSent(chatId) {
    const settings = getSettings();
    if (!settings.enabled) return;

    const context = getContext();
    if (!hasActiveHostChat(context)) return;
    const messageIndex = Number(chatId);
    const userMessage = context.chat?.[messageIndex];
    if (!userMessage?.is_user) return;

    const previousMessage = context.chat?.[messageIndex - 1];
    if (!previousMessage || previousMessage.is_user) return;
    // The previous reply is now durably represented by display_text/artifact refs;
    // its transient streaming projection layers no longer need to stay in memory.
    clearMessageProjectionState(messageIndex - 1, { schedule: false });

    if (pruneInactiveSwipesForMessage(previousMessage)) {
        pruneTableHistory();
        rawImageIntentDispatcher.resetInvalidPendingBindings(context.chat);
        invalidateTableTimelineIndex(context.chat);
        requestChatSave();
        refreshSwipeButtons(true);
        console.log(`[MemoryTable] 消息 #${messageIndex - 1}：用户已沿当前 swipe 继续，未选分叉已清理`);
    }
}

export function isMessageEditPending(messageId) {
    return editedMessageReplays.has(messageId);
}

export function isProjectedChatCurrent(context) {
    return projectedChatIdentity && isHostChatIdentityCurrent(projectedChatIdentity, context);
}
