/** 音频引用属于消息的固定分支，并同时镜像到宿主活动消息。 */
import { ensureExtra, getActiveSwipeInfo, resolveMessageBranch } from '../../message/model/messageSwipeState.js';
import { stableId } from '../../utils/stableId.js';

const VOICE_ARTIFACTS_KEY = 'memorytable_voice_clips';

export function getVoiceSlotKey(dialogue, source) {
    return stableId(`${dialogue.quoteStart}:${source.slice(dialogue.quoteStart, dialogue.quoteEnd)}`);
}

export function readVoiceArtifacts(message) {
    return (getActiveSwipeInfo(message) || message).extra?.[VOICE_ARTIFACTS_KEY] || {};
}

export function clearVoiceArtifacts(message) {
    delete message.extra?.[VOICE_ARTIFACTS_KEY];
    delete getActiveSwipeInfo(message)?.extra?.[VOICE_ARTIFACTS_KEY];
}

export function writeVoiceArtifact(message, branchId, key, ref) {
    const branch = resolveMessageBranch(message, { branchId });
    if (!branch) throw new Error('语音所属消息分支已不存在');
    const extra = ensureExtra(branch.target);
    extra[VOICE_ARTIFACTS_KEY] = { ...extra[VOICE_ARTIFACTS_KEY], [key]: ref };
    if (branch.active) ensureExtra(message)[VOICE_ARTIFACTS_KEY] = extra[VOICE_ARTIFACTS_KEY];
}
