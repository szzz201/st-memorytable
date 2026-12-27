import { asyncRuntimeOptionsByFrame, generationState, reportImageSubmissionError, loadImageRuntimeForReply, asyncRuntimeCommands } from './generationRun.js';
import { reconcileClonedSwipeBranches, ensureActiveMessageBranchId } from '../message/model/messageSwipeState.js';
import { captureMessageBranchOwner, isMessageBranchOwnerCurrent } from '../message/model/messageBranchOwner.js';
import { getContext } from '/scripts/extensions.js';
import { getSettings } from '../settings/settings.js';
import { tracePipeline } from '../utils/pipelineTrace.js';
import { pinImageArtifactBindingForContext } from '../image/model/imageArtifactBinding.js';
import { getReadyImageRuntime, getReadyAsyncRuntime } from './lifecyclePorts.js';
import { GENERATION_RUN_PHASE } from './generationRunState.js';

const asyncRequestedFrames = new WeakSet();

function createAsyncRuntimeOptions(frame, chatId, chatMsg) {
    const existing = asyncRuntimeOptionsByFrame.get(frame);
    if (existing) return existing;
    reconcileClonedSwipeBranches(chatMsg);
    ensureActiveMessageBranchId(chatMsg);
    const owner = captureMessageBranchOwner(getContext(), chatId, chatMsg, frame.hostIdentity);
    const isCurrent = () => {
        return generationState.getGenerationFrame() === frame
            && isMessageBranchOwnerCurrent(owner, getContext())
            && (frame.committedMessageText === null || chatMsg.mes === frame.committedMessageText);
    };
    const runtimeOptions = Object.freeze({
        isCurrent,
        submitImageBlocks: (drawingBlocks, options) => {
            if (!isCurrent() || !getSettings().novelAiEnabled) return;
            // Calling this async function pins ownership before its first await.
            // Background acceptance is independent of the table transaction.
            void acceptImageBlocks(drawingBlocks, options).catch(error => {
                tracePipeline('image.rejected', { runId: frame.runId, messageId: chatId, reason: error.code || 'IMAGE_SUBMISSION_FAILED' });
                reportImageSubmissionError(error, { messageId: chatId, settingsSnapshot: frame.settingsSnapshot });
            });
        },
    });
    asyncRuntimeOptionsByFrame.set(frame, runtimeOptions);
    return runtimeOptions;

    async function acceptImageBlocks(drawingBlocks, options) {
        const context = getContext();
        const artifactBindingsBySlot = new Map(options.artifactSlotKeys.map(slotKey => [
            slotKey, pinImageArtifactBindingForContext(chatMsg, slotKey, context),
        ]));
        const settingsSnapshot = frame.settingsSnapshot;
        const imageRuntime = getReadyImageRuntime() || await loadImageRuntimeForReply(chatMsg, owner.branchId);
        const ids = imageRuntime.queueNovelAiPromptsFromDrawingBlocks(drawingBlocks, {
            ...options, artifactBindingsBySlot, settingsSnapshot,
        });
        if (!Array.isArray(ids) || ids.length !== drawingBlocks.length) {
            throw new Error(`图片任务接收不完整：${Array.isArray(ids) ? ids.length : 0}/${drawingBlocks.length}`);
        }
        tracePipeline('image.accepted', { runId: frame.runId, messageId: chatId, count: ids.length });
    }
}

export function queueAsyncStreamCatchUp({
    frame,
    chatId,
    chatMsg,
    baseTable,
    settings,
    generationType,
    allowFinalizing = false,
}) {
    const runtimeOptions = createAsyncRuntimeOptions(frame, chatId, chatMsg);
    return asyncRuntimeCommands.enqueueLatest(frame, runtime => {
        if (!runtimeOptions.isCurrent()) return false;
        const phase = generationState.getPhase();
        if (
            phase !== GENERATION_RUN_PHASE.GENERATING
            && !(allowFinalizing && phase === GENERATION_RUN_PHASE.FINALIZING)
        ) return false;

        let streamState = generationState.getAsyncStream();
        if (!streamState || streamState.chatId !== chatId) {
            const session = runtime.createAsyncDrawingSession(
                chatId,
                chatMsg,
                baseTable,
                frame.settingsSnapshot || settings,
                frame,
                runtimeOptions,
            );
            if (!session) return false;
            streamState = {
                session,
                chatId,
                chatMsg,
                generationType,
                frame,
            };
            generationState.setAsyncStream(streamState);
        }

        const processedText = streamState.session.getGeneratedText();
        const generatedText = frame.processingGeneratedText;
        if (!generatedText.startsWith(processedText)) {
            throw new Error('异步流式运行时无法与当前 transport generated suffix 对齐');
        }
        const delta = generatedText.slice(processedText.length);
        if (delta) runtime.processAsyncDrawingStreamText(streamState.session, delta, chatId);
        return true;
    });
}

export async function finalizeAsyncPipeline({
    frame,
    chatId,
    chatMsg,
    baseTable,
    settings,
    generationType,
}) {
    const caughtUp = await queueAsyncStreamCatchUp({
        frame,
        chatId,
        chatMsg,
        baseTable,
        settings,
        generationType,
        allowFinalizing: true,
    });

    // Reset releases catch-up waiters immediately. An old finalizer must not
    // append another import/command to the new foreground generation's queue.
    if (caughtUp !== true || !asyncRuntimeOptionsByFrame.get(frame).isCurrent()) return false;

    return asyncRuntimeCommands.enqueue(async runtime => {
        if (!asyncRuntimeOptionsByFrame.get(frame).isCurrent()) return false;
        const activeStream = generationState.getAsyncStream();
        if (activeStream?.chatId !== chatId || activeStream.frame !== frame) {
            throw new Error('异步会话与待提交的消息不一致');
        }
        try {
            return await runtime.finalizeAsyncDrawingStreamMessage(
                activeStream.session,
                frame.processingGeneratedText,
                chatId,
                chatMsg,
                { committedMessageText: frame.committedMessageText },
            );
        } finally {
            if (generationState.getAsyncStream() === activeStream) generationState.clearAsyncStream();
        }
    });
}

export function cancelAsyncPipeline({ frame, chatId, chatMsg }) {
    // A stop/error is a cancellation boundary, not a shortened successful
    // completion. Invalidate queued catch-up before it can create or advance a
    // session from raw text that SillyTavern may never have committed visibly.
    asyncRuntimeCommands.reset();
    if (generationState.getGenerationFrame() !== frame) return false;

    const activeStream = generationState.getAsyncStream();
    if (activeStream?.chatId !== chatId || activeStream.frame !== frame) {
        generationState.clearAsyncStream();
        return false;
    }

    try {
        const runtime = getReadyAsyncRuntime();
        if (!runtime) {
            activeStream.session.cancel({ clearCommitted: false });
            return false;
        }
        return runtime.cancelAsyncDrawingStreamMessage(
            activeStream.session,
            chatId,
            chatMsg,
            { committedMessageText: frame.committedMessageText },
        );
    } finally {
        generationState.clearAsyncStream();
    }
}

export function markAsyncRequested(frame) {
    asyncRequestedFrames.add(frame);
}

export function wasAsyncRequested(frame) {
    return asyncRequestedFrames.has(frame);
}
