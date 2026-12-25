import { getSettings } from '../settings/settings.js';
import { generationState, getObservedHostStream, releaseObservedHostStream, setObservedHostStream, rawImageIntentDispatcher, reportRuntimeFailure } from './generationRun.js';
import { isHostChatIdentityCurrent } from '../host/hostGenerationContract.js';
import { getContext } from '/scripts/extensions.js';
import { releaseChatImageHistoryMessage } from '../image/model/chatImageHistoryPresentation.js';
import { prepareReplacementBranchForGeneratedFrame } from './replacementBranch.js';
import { streamingProcessor } from '/script.js';
import { applyStreamFadeIn } from '/scripts/util/stream-fadein.js';
import { observeHostStream } from '../host/hostStreamAdapter.js';
import { getMessageTextElement } from '../host/messageDom.js';
import { commitHostMessageRoot } from '../projection/messageRootProjector.js';
import { commitHostMessageView } from './hostMessageView.js';
import { markAsyncRequested, queueAsyncStreamCatchUp } from './asyncPipelineBridge.js';
import { GENERATION_RUN_PHASE } from './generationRunState.js';
import { renderStreamingMacroFrame as renderStreamingMacroFrameState } from './streamingMacroRender.js';
import { processVoiceFrame } from '../voice/voiceRuntimeBridge.js';
import { getPrimaryTable } from '../table/tableManager.js';

export function onStreamTokenReceived(cumulativeGeneratedText) {
    const settings = getSettings();
    if (!settings.enabled) return;

    const activeFrame = generationState.getGenerationFrame();
    if (!activeFrame) return;
    const generationType = activeFrame.generationType;
    if (!isHostChatIdentityCurrent(activeFrame.hostIdentity, getContext())) return;

    const context = getContext();
    const chatId = context.chat.length - 1;
    const chatMsg = context.chat[chatId];
    if (!chatMsg || chatMsg.is_user) return;

    try {
        const { frame } = generationState.consumeCumulativeGeneratedText(
            cumulativeGeneratedText,
            chatId,
        );
        if (String(frame.transportGeneratedText ?? '')) {
            releaseChatImageHistoryMessage(chatMsg);
        }
        prepareReplacementBranchForGeneratedFrame(frame, chatId, chatMsg, context);
        if (streamingProcessor && getObservedHostStream() !== streamingProcessor) {
            releaseObservedHostStream();
            let reportedDisplayFailure = false;
            setObservedHostStream(streamingProcessor, observeHostStream(streamingProcessor, (messageId, renderTarget, isFinal) => {
                if (!renderTarget || generationState.getGenerationFrame() !== frame) return;
                const currentContext = getContext();
                if (!isHostChatIdentityCurrent(frame.hostIdentity, currentContext)
                    || (frame.expectedMessage && currentContext.chat[messageId] !== frame.expectedMessage)) return;
                processHostStreamFrame(messageId, currentContext.chat?.[messageId], currentContext);
                const root = getMessageTextElement(messageId);
                if (!root) return;
                // Disabling during the host's await still commits its last
                // formatted frame, without applying plugin projections.
                if (!getSettings().enabled) {
                    commitHostMessageRoot(root, renderTarget);
                    return;
                }
                commitHostMessageView(root, renderTarget, messageId, { highlightCode: isFinal });
            }, {
                createRenderTarget: root => getSettings().enabled ? root.cloneNode(false) : null,
                renderBody: renderMessageBody,
                onRenderError: error => {
                    if (generationState.getGenerationFrame() !== frame || reportedDisplayFailure) return;
                    reportedDisplayFailure = true;
                    reportRuntimeFailure(error, 'MemoryTable 流式显示失败，正文继续生成', frame.settingsSnapshot);
                },
            }));
        }
        if (!frame.settingsSnapshot.asyncProcessingEnabled) return;
        markAsyncRequested(frame);

        void queueAsyncStreamCatchUp({
            frame,
            chatId,
            chatMsg,
            baseTable: frame.baseTable,
            settings,
            generationType,
        });
    } catch (error) {
        console.error(settings.asyncProcessingEnabled
            ? '[MemoryTable] 异步流式处理失败:'
            : '[MemoryTable] 流式宏替换失败:', error);
    }
}

/** Same body as the host's own stream frame: its formatter and the user's fade-in choice. */
function renderMessageBody(target, messageId) {
    const { chat, messageFormatting, powerUserSettings } = getContext();
    const { mes, name, is_system: isSystem, is_user: isUser } = chat[messageId];
    const html = messageFormatting(mes, name, isSystem, isUser, messageId);
    if (powerUserSettings.stream_fade_in) applyStreamFadeIn(target, html);
    else target.innerHTML = html;
}

function processHostStreamFrame(chatId, chatMsg, context) {
    const frame = generationState.getGenerationFrame();
    const phase = generationState.getPhase();
    if (
        !frame
        || !frame.hasTransportSnapshot
        || frame.messageId !== chatId
        || (phase !== GENERATION_RUN_PHASE.GENERATING && phase !== GENERATION_RUN_PHASE.AWAITING_HOST_COMMIT)
        || !chatMsg
        || chatMsg.is_user
        || !isHostChatIdentityCurrent(frame.hostIdentity, context)
        || (frame.expectedMessage && frame.expectedMessage !== chatMsg)
    ) return;
    const settings = frame.settingsSnapshot || getSettings();
    if (!getSettings().enabled) return;

    const sourceText = String(chatMsg.mes ?? '');
    const currentState = generationState.getStreamingMacroRender();
    if (!sourceText) return;
    // Use the final path's prefix rule without finalizing the transport frame.
    const preservesPrefix = sourceText.startsWith(frame.existingPrefix);
    const existingPrefix = preservesPrefix ? frame.existingPrefix : '';
    const processDialogue = state => processVoiceFrame({
        message: chatMsg, messageId: chatId, identity: frame.hostIdentity, settings,
        getTable: settings.asyncProcessingEnabled ? getPrimaryTable : state.runner.getTableSnapshot,
        from: existingPrefix.length,
        transportText: frame.transportFullMessageText,
    });
    // 酒馆临时补出的引号被模型真正输出时，画面不变，但对白已经闭合。
    if (!currentState?.disposed && currentState?.fullSourceText === sourceText) {
        processDialogue(currentState);
        return;
    }
    try {
        const macroFrame = renderStreamingMacroFrameState({
            currentState,
            chatId,
            chatMsg,
            generatedText: sourceText.slice(existingPrefix.length),
            existingPrefix,
            baseTable: preservesPrefix ? frame.baseTable : frame.messageBaseTable,
            tableEvents: preservesPrefix ? [] : frame.manualTableEvents,
            settings,
            sourceRevision: frame.sourceRevision,
            reconcileImageIntents: intents => rawImageIntentDispatcher.reconcileImageIntents(intents, chatMsg),
        });
        generationState.setStreamingMacroRender(macroFrame.state);
        processDialogue(macroFrame.state);
        // A closed image token is expanded and submitted in this host frame.
        // Dispatcher reservations keep finalization/replayed frames idempotent.
        rawImageIntentDispatcher.submit(macroFrame.newReadyImageIntents, {
            messageId: chatId,
            messageObj: chatMsg,
            context,
            settingsSnapshot: settings,
        });
    } catch (error) {
        console.error('[MemoryTable] 当前流式消息宏展开失败:', error);
    }
}
