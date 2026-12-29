import { hljs } from '../host/codeHighlighter.js';
import { commitHostMessageRoot, postProcessMessageRoot } from '../projection/messageRootProjector.js';
import { getContext } from '/scripts/extensions.js';
import { getMessageProjectionState, requestMessageProjection, configureMessageProjectionCoordinator, commitMessageRootProjection } from '../projection/messageProjectionCoordinator.js';
import { getReadyImageRuntime, hasImageRuntimeFeature } from './lifecyclePorts.js';
import { projectVoiceFrame } from '../voice/voiceRuntimeBridge.js';
import { configureChatReadingPosition } from '../projection/chatReadingPosition.js';
import { getSettings } from '../settings/settings.js';
import { hasActiveHostChat } from '../host/hostGenerationContract.js';
import { isProjectedChatCurrent, isMessageEditPending } from './chatHistoryEvents.js';
import { streamingProcessor } from '/script.js';
import { isHostStreamCommitting } from '../host/hostStreamAdapter.js';
import { loadImageRuntime, reportRuntimeFailure } from './generationRun.js';
import { setupMessageMutationObserver } from '../projection/messageMutationObserver.js';
import { observeHostMessageChildren, observeHostMessageHtml } from '../host/hostMessageHtmlAdapter.js';
import { getMessageId, getMessageTextElement } from '../host/messageDom.js';

function prepareHostCodeBlocks(root) {
    // The host calls highlightElement after committing the message. Preparing
    // it here means that later call sees data-highlighted and keeps live images.
    for (const code of root.querySelectorAll('pre code')) hljs.highlightElement(code);
}

function discardHostNode(node) {
    // Match jQuery's cleanup contract for removed nodes, without cleaning the
    // unchanged widgets that remain connected after the incremental commit.
    if (node.nodeType === 1) globalThis.jQuery.cleanData([node]);
}

function handlesRoot(root) {
    if (root.nodeType !== 1 || !root.matches('#chat .mes[mesid] .mes_text') || !getSettings().enabled) return false;
    const messageId = getMessageId(root);
    const context = getContext();
    return isProjectedChatCurrent(context)
        && hasActiveHostChat(context) && !isMessageEditPending(messageId)
        && getMessageTextElement(messageId) === root;
}

function commitRedraw(root, target, hostBody = null) {
    commitHostMessageView(root, target, getMessageId(root), { highlightCode: true, hostBody });
}

function reportRedrawFailure(error) {
    reportRuntimeFailure(error, 'MemoryTable 正文显示更新失败');
}

export function commitHostMessageView(root, target, messageId, { highlightCode, hostBody = null }) {
    observeHostMessageChildren(root, handlesRoot, commitRedraw, reportRedrawFailure);
    return commitHostMessageRoot(root, target, {
        messageId,
        messageObj: getContext().chat[messageId],
        state: getMessageProjectionState(messageId),
        imageRuntime: getReadyImageRuntime(),
        requestImageRuntime: () => requestMessageProjection(messageId, 'host-image-runtime'),
        prepareContent: highlightCode ? prepareHostCodeBlocks : null,
        preserveReading: highlightCode,
        projectVoice: projectVoiceFrame,
        onNodeDiscarded: discardHostNode,
        hostBody,
    });
}

export function installHostMessageView() {
    configureChatReadingPosition({ followBottom: () => {
        const preferences = getContext()?.powerUserSettings;
        return preferences?.auto_scroll_chat_to_bottom === true && !preferences?.waifuMode;
    } });

    configureMessageProjectionCoordinator({
        projectMessageRoot: (root, projection) => {
            const context = getContext();
            if (!getSettings().enabled || !hasActiveHostChat(context)
                || !isProjectedChatCurrent(context)
                || isMessageEditPending(projection.messageId)) return false;
            observeHostMessageChildren(root, handlesRoot, commitRedraw, reportRedrawFailure);
            return postProcessMessageRoot(root, {
                projectVoice: projectVoiceFrame,
                ...projection,
                sourcePending: projection.messageId === streamingProcessor?.messageId
                    && isHostStreamCommitting(streamingProcessor),
                messageObj: context.chat?.[projection.messageId] || null,
                imageRuntime: getReadyImageRuntime(),
                loadImageRuntime: hasImageRuntimeFeature() ? loadImageRuntime : null,
            });
        },
    });
    setupMessageMutationObserver({
        commitProcessRoot: root => commitMessageRootProjection(root, 'chat-dom-commit'),
    });
    observeHostMessageHtml(globalThis.jQuery, {
        handlesRoot,
        commitHtml: (root, html) => {
            const target = root.cloneNode(false);
            target.innerHTML = html;
            commitRedraw(root, target);
        },
    });
}
