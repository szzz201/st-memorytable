import { captureHostChatIdentity, isHostChatIdentityCurrent } from '../../host/hostGenerationContract.js';
import { getActiveMessageBranchId } from './messageSwipeState.js';

/** Capture a chat/message/branch identity after the caller establishes its branch ID. */
export function captureMessageBranchOwner(context, messageId, message, identity = captureHostChatIdentity(context)) {
    return Object.freeze({ identity, messageId, message, branchId: getActiveMessageBranchId(message) });
}

export function isMessageBranchOwnerCurrent(owner, context) {
    return isHostChatIdentityCurrent(owner.identity, context)
        && context.chat?.[owner.messageId] === owner.message
        && getActiveMessageBranchId(owner.message) === owner.branchId;
}
