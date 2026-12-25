import { requestReplySave } from '../host/chatPersistence.js';
import { getActiveMessageBranchId, setActiveMessageBranchId } from '../message/model/messageSwipeState.js';
import { clearMessageSnapshot } from '../table/tableSnapshotStore.js';
import { clearImageProjectionGroups } from '../image/model/imageProjectionGroupState.js';
import { clearImageArtifactRefs } from '../image/model/imageArtifactRef.js';
import { clearVoiceArtifacts } from '../voice/model/voiceArtifactRef.js';
import { clearMemoryTableDisplayText } from '../message/model/messageDisplayText.js';
import { rawImageIntentDispatcher } from './generationRun.js';
import { clearMessageProjectionState } from '../projection/messageProjectionCoordinator.js';
import { invalidateTableTimelineIndex } from '../table/tableTimelineIndex.js';

export function adoptReplacementGenerationBranch(messageObj, replacementBranchId) {
    if (!messageObj || typeof messageObj !== 'object') {
        throw new TypeError('Replacement generation requires a message object');
    }
    const nextBranchId = String(replacementBranchId ?? '').trim();
    if (!nextBranchId) {
        throw new TypeError('Replacement generation requires a branch id');
    }
    if (getActiveMessageBranchId(messageObj) === nextBranchId) return false;

    // Rotate identity first. JavaScript cannot interleave another task within this
    // synchronous section, and every old pinned image binding fails closed from
    // this point onward even before the remaining derived state is removed.
    setActiveMessageBranchId(messageObj, nextBranchId);
    clearMessageSnapshot(messageObj);
    delete messageObj.extra?.memorytable_table_transaction;
    const swipe = messageObj.swipe_info?.[messageObj.swipe_id];
    if (swipe?.extra) delete swipe.extra.memorytable_table_transaction;
    clearImageProjectionGroups(messageObj);
    clearImageArtifactRefs(messageObj);
    clearVoiceArtifacts(messageObj);
    clearMemoryTableDisplayText(messageObj);
    return true;
}

export function prepareReplacementBranchForGeneratedFrame(frame, chatId, chatMsg, context) {
    if (
        frame?.generationType !== 'regenerate'
        || !frame.replacementBranchId
        || !String(frame.processingGeneratedText ?? '')
    ) {
        return false;
    }

    const changed = adoptReplacementGenerationBranch(chatMsg, frame.replacementBranchId);
    if (!changed) return false;

    // A dispatcher reservation is intentionally generation-scoped. Dropping the
    // old registry does not cancel paid tasks; their pinned old branch simply can
    // no longer write into this replacement.
    rawImageIntentDispatcher.resetMessage(chatMsg);
    clearMessageProjectionState(chatId, { schedule: false });
    invalidateTableTimelineIndex(context?.chat);
    requestReplySave({ transactionKey: `memorytable:regenerate-branch:${chatId}` });
    return true;
}
