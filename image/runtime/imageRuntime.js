import { requestReplySave, trackReplyWork } from '../../host/chatPersistence.js';
/**
 * MemoryTable image runtime and explicit task entrypoints.
 *
 * Source-stream ImageIntents and async DrawingBlocks own task creation before
 * projection. The projector consumes source compilation and only presents
 * existing state; a DOM mutation never starts paid generation.
 *
 * @module imageGen/imageTagProcessor
 */

import { eventSource, event_types } from '/script.js';
import { hljs } from '../../host/codeHighlighter.js';
import { getContext } from '/scripts/extensions.js';
import { collectImageMatches } from '../model/imageBlockSyntax.js';
import { createDrawingBlockArtifactSlotKey } from '../model/drawingBlock.js';
import { projectImageBlocksIntoElement as projectImageBlocksWithAdapters } from './imageProjection.js';
import {
    clearDetachedJobWrappers,
    collectDetachedJobWrappers,
    configureDetachedWrapperStore,
    takeDetachedJobWrapper,
} from './detachedWrapperStore.js';
import { getInlineJobKey } from './imageDomUtils.js';
import { getMessageId } from '../../host/messageDom.js';
import { getImageJob, getOrCreateImageJob, setLiveImageJobIdsProvider } from './imageJobStore.js';
import { drawingBlockToPromptInput } from '../model/drawingBlock.js';
import {
    collectTrackedImageJobIds,
    createImagePromptErrorWrapper,
    disposeImageWrapper,
    createJobWrapper as createImageJobWrapper,
    renderJobWrappers as renderImageJobWrappers,
    renderJobIntoWrapper as renderImageJobIntoWrapper,
} from './imageWrapperRenderer.js';
import { createImageGenerationController } from './imageGenerationController.js';
import { createNovelAiSettingsSnapshot } from './imageGenerationTask.js';
import { ImageArtifactBindingExpiredError, requirePinnedImageArtifactBinding } from '../model/imageArtifactRef.js';
import { createImageArtifactPersistenceCoordinator } from './imageArtifactPersistence.js';
import { showImagePromptEditorDialog } from './imagePromptEditorDialog.js';
import { setupGeneratedImageClickGuard } from './generatedImageClickGuard.js';
import { setupPreformattedHostInterop } from './preformattedHostInterop.js';
import { getImageArtifactOutbox } from '../imageArtifactOutbox.js';
import {
    getChatImageHistoryPresentation,
    isChatImageHistoryWrapperButtonOnly,
    revealChatImageHistorySlot,
    stampChatImageHistoryWrapper,
} from '../model/chatImageHistoryPresentation.js';
import { setMessageMutationRemovedNodesHandler } from '../../projection/messageMutationObserver.js';
import {
    commitMessageRootProjection,
    requestAllMessageProjections,
} from '../../projection/messageProjectionCoordinator.js';
import { beginChatReadingPosition } from '../../projection/chatReadingPosition.js';
import { tracePipeline } from '../../utils/pipelineTrace.js';

let getSettingsRef = null;
let initialized = false;
let artifactPersistence = null;
let imageGeneration = null;

export async function initMemoryTableImageGeneration(getSettings) {
    getSettingsRef = getSettings;
    if (!artifactPersistence) {
        artifactPersistence = createImageArtifactPersistenceCoordinator({
            getContext,
            outbox: getImageArtifactOutbox(),
            saveCurrentChat: requestReplySave,
        });
    }
    configureDetachedWrapperStore({ disposeWrapper: disposeImageWrapper });
    if (!imageGeneration) {
        setLiveImageJobIdsProvider(collectTrackedImageJobIds);
        imageGeneration = createImageGenerationController({
            getSettings: () => getSettingsRef?.(),
            renderJobWrappers,
            resolveArtifactBinding,
            pinArtifactBinding: artifactPersistence.pinBinding,
            confirmManualBinding: artifactPersistence.confirmManualBinding,
            trackArtifactBinding: artifactPersistence.trackBinding,
            releaseArtifactBinding: artifactPersistence.releaseBinding,
            onArtifactRefChanged: artifactPersistence.onArtifactRefChanged,
        });
    }
    if (initialized) return artifactPersistence.flushCurrentChat();
    initialized = true;

    setupGeneratedImageClickGuard();
    setupPreformattedHostInterop({
        highlighter: hljs,
        collectDetachedWrappers: collectDetachedJobWrappers,
        commitRootProjection: commitMessageRootProjection,
        beforeTextRewrite: code => beginChatReadingPosition(code, { rewritesText: true }),
    });
    setMessageMutationRemovedNodesHandler(collectDetachedJobWrappers);
    eventSource.on(event_types.CHAT_CHANGED, () => {
        clearDetachedJobWrappers();
        return artifactPersistence.flushCurrentChat({ allowEmptyChat: true });
    });
    eventSource.on(event_types.MESSAGE_SWIPED, () => {
        clearDetachedJobWrappers();
        return artifactPersistence.flushCurrentChat();
    });
    eventSource.on(event_types.MESSAGE_DELETED, () => {
        clearDetachedJobWrappers();
        return artifactPersistence.flushCurrentChat({ allowEmptyChat: true });
    });
    eventSource.on(event_types.MESSAGE_SWIPE_DELETED, () => {
        clearDetachedJobWrappers();
        return artifactPersistence.flushCurrentChat({ allowEmptyChat: true });
    });
    eventSource.on(event_types.CHAT_DELETED, chatId => {
        return artifactPersistence.discardDeletedChat(chatId, { kind: 'character' });
    });
    eventSource.on(event_types.GROUP_CHAT_DELETED, chatId => {
        return artifactPersistence.discardDeletedChat(chatId, { kind: 'group' });
    });
    eventSource.on(event_types.CHAT_RENAMED, async eventData => {
        await artifactPersistence.renameChat(eventData);
        return artifactPersistence.flushCurrentChat({ allowEmptyChat: true });
    });
    eventSource.on(event_types.CHARACTER_DELETED, eventData => {
        const characterKey = String(
            eventData?.character?.avatar
            ?? eventData?.character?.name
            ?? '',
        ).trim();
        return artifactPersistence.discardDeletedOwner({
            kind: 'character',
            ownerKey: characterKey,
        });
    });
    addEventListener('pagehide', clearDetachedJobWrappers);
    await artifactPersistence.flushCurrentChat();
    scheduleProcessAll();
}

export function flushPendingImageArtifactWrites(options = {}) {
    return artifactPersistence?.flushCurrentChat(options)
        || Object.freeze({ matched: 0, applied: 0, stale: 0 });
}

function scheduleProcessAll() {
    const chatRoot = document.querySelector('#chat');
    return requestAllMessageProjections(chatRoot, 'image-process-all');
}

export function queueNovelAiPromptsFromDrawingBlocks(blocks, options) {
    if (!Array.isArray(blocks)) throw new TypeError('图片批次必须是数组');
    return acceptImageBatch(blocks.map(block => ({
        slotKey: createDrawingBlockArtifactSlotKey(block),
        prompt: drawingBlockToPromptInput(block),
    })), options);
}

/** Source compilation owns the prompt and pinned binding before runtime loading. */
export function queueNovelAiPromptsFromRawImageIntents(intents, options) {
    if (!Array.isArray(intents)) throw new TypeError('图片意图批次必须是数组');
    return acceptImageBatch(intents.map(intent => {
        if (intent.ready !== true) throw new TypeError('图片批次只能接收已完成的源流意图');
        const matches = collectImageMatches(intent.projectionText);
        if (matches.length !== 1) throw new TypeError(`源流图片意图 ${intent.id} 不包含唯一完整 image block`);
        return { slotKey: intent.slotKey, prompt: matches[0].body };
    }), options);
}

function acceptImageBatch(entries, { artifactBindingsBySlot, settingsSnapshot, force = false, silent = true, runId = '', messageId } = {}) {
    if (entries.length === 0) return [];
    if (!(artifactBindingsBySlot instanceof Map)) throw new TypeError('图片批次缺少按槽位固定的消息绑定');
    if (!settingsSnapshot || typeof settingsSnapshot !== 'object') throw new TypeError('图片批次缺少接受时固定的设置快照');
    const snapshot = createNovelAiSettingsSnapshot(settingsSnapshot);
    const seenSlots = new Set();
    const prepared = entries.map(({ slotKey, prompt }) => {
        if (seenSlots.has(slotKey)) throw new TypeError(`图片批次包含重复槽位：${slotKey}`);
        seenSlots.add(slotKey);
        const binding = requirePinnedImageArtifactBinding(artifactBindingsBySlot.get(slotKey));
        if (binding.slotKey !== slotKey) throw new TypeError(`图片批次槽位与固定绑定不一致：${slotKey}`);
        return { slotKey, prompt, binding, job: null };
    });

    const tracked = [];
    try {
        for (const entry of prepared) {
            tracked.push(entry.binding);
            if (!artifactPersistence.trackBinding(entry.binding)) throw new ImageArtifactBindingExpiredError();
            entry.job = getOrCreateImageJob(entry.prompt, {
                slotKey: entry.slotKey, messageObj: entry.binding.messageObj, branchId: entry.binding.branchId,
            });
            if (!entry.job) throw new TypeError(`图片批次槽位 ${entry.slotKey} 缺少有效提示词`);
        }
    } catch (error) {
        for (const binding of tracked) artifactPersistence.releaseBinding(binding);
        tracePipeline('image.rejected', { runId, messageId, reason: 'binding-or-prompt-invalid' });
        throw error;
    }

    for (const { job, binding } of prepared) {
        const finishReplyWork = trackReplyWork(binding.messageObj, binding.branchId);
        void imageGeneration.startImageJob(job, {
            force, silent, artifactBinding: binding, settingsSnapshot: snapshot,
            requireArtifactIdentityMatch: true,
        }).catch(error => console.error('[MemoryTable] 已接受的图片任务失败:', error)).finally(finishReplyWork);
    }
    return prepared.map(entry => entry.job.id);
}

export function projectImageBlocksIntoElement(root, blocks = [], options = {}) {
    const liveWrappers = options.liveRoot && new Map();
    const liveReferences = options.liveRoot && new WeakMap();
    if (options.liveRoot) {
        for (const wrapper of options.liveRoot.querySelectorAll('.memorytable-nai-wrapper')) {
            liveWrappers.set(wrapper.dataset.memorytableInlineKey, wrapper);
        }
    }
    return projectImageBlocksWithAdapters(root, blocks, {
        getOrCreateImageJob,
        restoreImageJobArtifact: imageGeneration.restoreImageJobArtifact,
        getInlineJobKey: (_root, job, index) => getInlineJobKey(options.liveRoot || root, job, index),
        takeDetachedJobWrapper: inlineKey => {
            const live = liveWrappers?.get(inlineKey);
            if (!live) return takeDetachedJobWrapper(inlineKey);
            // A lightweight target node names the existing wrapper without
            // cloning its image, touching its animation, or disconnecting it.
            const reference = root.ownerDocument.createElement('span');
            liveReferences.set(reference, live);
            return reference;
        },
        createJobWrapper,
        createImagePromptErrorWrapper,
        renderJobIntoWrapper: (wrapper, job) => renderJobIntoWrapper(liveReferences?.get(wrapper) || wrapper, job),
    }, options);
}

/** Real uncommitted nodes own resources; keyed references intentionally do not. */
export function disposeUncommittedImageWrappers(root) {
    for (const wrapper of root.querySelectorAll('.memorytable-nai-wrapper[data-memorytable-image-id]')) {
        disposeImageWrapper(wrapper);
    }
}

function createJobWrapper(doc, job) {
    const wrapper = createImageJobWrapper(doc, job, { onTriggerGeneration: triggerImageGenerationFromButton });
    if (job?.slotKey) wrapper.dataset.memorytableArtifactSlot = job.slotKey;
    return wrapper;
}

async function triggerImageGenerationFromButton(button, options = {}) {
    const wrapper = button?.closest?.('.memorytable-nai-wrapper');
    const job = getImageJob(button?.dataset?.memorytableImageId);
    const artifactBinding = resolveArtifactBinding(wrapper, job);
    const historyPresentation = artifactBinding
        ? getChatImageHistoryPresentation(artifactBinding.messageObj, artifactBinding.slotKey)
        : null;

    if (wrapper && artifactBinding && historyPresentation?.applies) {
        revealChatImageHistorySlot(artifactBinding.messageObj, artifactBinding.slotKey);
        stampChatImageHistoryWrapper(wrapper, artifactBinding.messageObj, artifactBinding.slotKey);
    }

    return imageGeneration.triggerGeneration(button, options);
}

function renderJobWrappers(job) {
    renderImageJobWrappers(job, {
        getRenderState: getRenderStateForWrapper,
        onEditPrompt: showImagePromptEditor,
    });
}

function renderJobIntoWrapper(wrapper, job) {
    renderImageJobIntoWrapper(wrapper, job, {
        getRenderState: getRenderStateForWrapper,
        onEditPrompt: showImagePromptEditor,
    });
}

function getRenderStateForWrapper(wrapper, sourceJob) {
    const artifactBinding = resolveArtifactBinding(wrapper, sourceJob);
    if (artifactBinding) {
        stampChatImageHistoryWrapper(wrapper, artifactBinding.messageObj, artifactBinding.slotKey);
    }

    const renderState = imageGeneration.getRenderStateForWrapper(wrapper, sourceJob);
    if (!isChatImageHistoryWrapperButtonOnly(wrapper)) return renderState;

    return {
        ...renderState,
        status: 'idle',
        statusText: '',
        imageData: null,
        userGenerationPending: false,
        error: null,
        keepExistingOutput: false,
    };
}

function resolveArtifactBinding(wrapper, job) {
    const slotKey = job?.slotKey;
    const messageObj = getMessageObjectForRoot(wrapper);
    return messageObj && slotKey ? { messageObj, slotKey } : null;
}

function getMessageObjectForRoot(root) {
    const messageId = getMessageId(root);
    if (messageId === null) return null;
    return getContext().chat[messageId] || null;
}

function showImagePromptEditor(wrapper) {
    return imageGeneration.editImagePrompt(wrapper, showImagePromptEditorDialog);
}
