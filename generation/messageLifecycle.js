import { configureLifecyclePorts } from './lifecyclePorts.js';
import { installHostMessageView } from './hostMessageView.js';
import { eventSource, event_types } from '/script.js';
import { onMessageReceived, onReplyStored, onGenerationStopped, onGenerationEnded } from './generationFinalize.js';
import { onStreamTokenReceived } from './generationStream.js';
import { onChatChanged, onGroupChatCreated, onMessageEdited, onMessageUpdated, onMessageSwiped, onMessageDeleted, onMessageSwipeDeleted, onMessageSent } from './chatHistoryEvents.js';
import { handleGenerationStarted } from './generationStart.js';
import { clearGenerationPrompts } from '../prompt/promptInjector.js';
import { reportRuntimeFailure } from './generationRun.js';
import { SupersededTaskError } from '../utils/cooperativeTask.js';
import { getContext } from '/scripts/extensions.js';
import { captureHostChatIdentity, isHostChatIdentityCurrent } from '../host/hostGenerationContract.js';

let registered = false;

export function registerMessageLifecycleHandlers({
    refreshDataView: refreshDataViewCallback,
    asyncRuntimeFeature,
    imageRuntimeFeature,
}) {
    configureLifecyclePorts({ refreshDataView: refreshDataViewCallback, asyncRuntimeFeature, imageRuntimeFeature });

    if (registered) return;
    registered = true;

    installHostMessageView();

    // 其他插件可能在这个事件里重绘回复，先认领再轮到它们。
    eventSource.makeFirst(event_types.MESSAGE_RECEIVED, onReplyStored);
    eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED, onMessageReceived);
    eventSource.on(event_types.STREAM_TOKEN_RECEIVED, onStreamTokenReceived);
    // These host events are emitted without awaiting their listener chains.
    // Run terminal classification first so another async listener cannot let a
    // subsequent CHARACTER_MESSAGE_RENDERED overtake generation ownership.
    eventSource.makeFirst(event_types.GENERATION_STOPPED, onGenerationStopped);
    eventSource.makeFirst(event_types.GENERATION_ENDED, onGenerationEnded);
    eventSource.makeFirst(event_types.GENERATE_AFTER_DATA, clearGenerationPrompts);
    for (const [event, handler, title] of [
        [event_types.CHAT_CHANGED, onChatChanged, '聊天切换处理失败'],
        [event_types.GROUP_CHAT_CREATED, onGroupChatCreated, '群聊初始化失败'],
        [event_types.MESSAGE_EDITED, onMessageEdited, '消息编辑处理失败'],
        [event_types.MESSAGE_UPDATED, onMessageUpdated, '编辑消息投影失败'],
        [event_types.MESSAGE_SWIPED, onMessageSwiped, '消息滑动处理失败'],
        [event_types.MESSAGE_DELETED, onMessageDeleted, '消息删除处理失败'],
        [event_types.MESSAGE_SWIPE_DELETED, onMessageSwipeDeleted, '候选删除处理失败'],
        [event_types.MESSAGE_SENT, onMessageSent, '分叉清理失败'],
    ]) {
        // Host events end here; initial synchronization calls the handler directly.
        eventSource.on(event, async (...args) => {
            const identity = captureHostChatIdentity(getContext());
            try {
                await handler(...args);
            } catch (error) {
                if (error instanceof SupersededTaskError || !isHostChatIdentityCurrent(identity, getContext())) return;
                reportRuntimeFailure(error, `MemoryTable ${title}`);
            }
        });
    }

    // User stop is completed by the later host render; onGenerationEnded only
    // handles the explicit network/error state exposed by StreamingProcessor.
    eventSource.on(event_types.GENERATION_STARTED, handleGenerationStarted);
}

export async function syncCurrentChatLifecycle() {
    await onChatChanged();
}

export { getPromptMacroValues, interceptGeneration, reportStartupFailure } from './generationStart.js';
export { waitForGenerationFinalizers } from './generationFinalize.js';
