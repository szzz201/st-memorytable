/** 宿主消息生命周期只提交语音帧；语音运行时与播放模块按需加载。 */
import { getContext } from '/scripts/extensions.js';
import { createOptionalFeatureHandle, loadOptionalRuntimeWithDeadline } from '../utils/optionalModuleLoader.js';
import { trackReplyWork } from '../host/chatPersistence.js';
import { getSettings } from '../settings/settings.js';
import { ensureActiveMessageBranchId } from '../message/model/messageSwipeState.js';
import { captureMessageBranchOwner, isMessageBranchOwnerCurrent } from '../message/model/messageBranchOwner.js';
import { requestMessageProjection } from '../projection/messageProjectionCoordinator.js';
import { readVoiceArtifacts } from './model/voiceArtifactRef.js';
import { notify } from '../utils/notifications.js';

const feature = createOptionalFeatureHandle(() => import('./runtime/voiceMessageRuntime.js'), {
    initialize: runtime => runtime.initializeVoiceRuntime(),
});
const loadingFrames = new WeakMap();

export function processVoiceFrame(input) {
    if (!getSettings().voiceEnabled) return;
    const settings = input.settings;
    if (!settings.ttsBaseUrl || !settings.ttsApiKey || !settings.ttsModel
        || !settings.generalBaseUrl || !settings.generalApiKey || !settings.speakerRecognitionModel) return;
    const { message } = input;
    const pending = loadingFrames.get(message);
    if (pending && isMessageBranchOwnerCurrent(pending.owner, getContext())) {
        pending.input = input;
        pending.source = message.mes;
        return;
    }
    ensureActiveMessageBranchId(message);
    const owner = captureMessageBranchOwner(getContext(), input.messageId, message, input.identity);
    void deliverVoiceFrame({ owner, input, source: message.mes });
}

async function deliverVoiceFrame(frame) {
    const { owner } = frame;
    const { message, branchId } = owner;
    let finish;
    const current = () => (!finish || loadingFrames.get(message) === frame)
        && frame.source === message.mes && isMessageBranchOwnerCurrent(owner, getContext());
    try {
        let runtime = feature.peek();
        if (!feature.isInitialized()) {
            // 首次加载只登记一次。运行时同步登记实际对白任务后，才结束这段等待。
            loadingFrames.set(message, frame);
            finish = trackReplyWork(message, branchId);
            runtime = await loadOptionalRuntimeWithDeadline(feature.use);
        }
        if (current()) runtime.processVoiceMessageFrame(frame.input, owner);
    } catch (error) {
        if (!current()) return;
        console.error('[MemoryTable] 语音运行时处理失败:', error);
        notify('error', error.message, '语音运行时处理失败');
    } finally {
        if (finish) {
            if (loadingFrames.get(message) === frame) loadingFrames.delete(message);
            finish();
        }
    }
}

export function projectVoiceFrame(root, message, messageId) {
    const refs = readVoiceArtifacts(message);
    if (Object.keys(refs).length === 0) return false;
    if (feature.isInitialized()) return feature.peek().projectVoiceIntoElement(root, message, refs);
    void feature.use().then(() => {
        if (getContext().chat[messageId] === message) requestMessageProjection(messageId, 'voice-history');
    }).catch(error => console.error('[MemoryTable] 语音历史加载失败:', error));
    return false;
}

export function updateVoiceConcurrency(settings) {
    if (feature.isInitialized()) feature.peek().updateVoiceConcurrency(settings);
}
