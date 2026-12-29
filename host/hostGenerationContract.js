/** Contracts verified against SillyTavern Generate/saveReply. */
export function matchesHostGenerationType(operation, renderedType) {
    switch (operation) {
        case 'normal': return renderedType === 'normal';
        case 'continue': return renderedType === 'continue' || renderedType === 'appendFinal';
        case 'regenerate': return renderedType === 'regenerate' || renderedType === 'normal';
        case 'swipe': return renderedType === 'swipe';
        default: return false;
    }
}

/** 重新生成时，最后一条是 AI 回复才会被替换；最后一条是用户消息时，酒馆直接追加新回复。 */
export function regeneratesExistingReply(operation, context) {
    return operation === 'regenerate' && context.chat.at(-1)?.is_user !== true;
}

/** Welcome pages also contain messages; only a selected owner and chat ID
 * identify a real chat. A real chat may still have no messages. */
export function hasActiveHostChat(context) {
    const chatId = String(context?.chatId ?? context?.getCurrentChatId?.() ?? '').trim();
    const characterId = context?.characterId;
    const hasOwner = Boolean(context?.groupId)
        || (characterId !== undefined && characterId !== null && characterId !== '');
    return Boolean(chatId) && hasOwner;
}

export function captureHostChatIdentity(context) {
    return Object.freeze({
        metadata: context?.chatMetadata,
        chat: context?.chat,
        integrity: String(context?.chatMetadata?.integrity ?? ''),
        chatId: String(context?.chatId ?? context?.getCurrentChatId?.() ?? ''),
        groupId: String(context?.groupId ?? ''),
        characterId: context?.characterId,
    });
}
export function isHostChatIdentityCurrent(identity, context) {
    if (!identity) return true;
    if (identity.chat !== context?.chat || identity.metadata !== context?.chatMetadata) return false;
    if (identity.integrity !== String(context?.chatMetadata?.integrity ?? '')) return false;
    if (identity.groupId !== String(context?.groupId ?? '')) return false;
    if (!identity.groupId && identity.characterId !== context?.characterId) return false;
    return identity.chatId === String(context?.chatId ?? context?.getCurrentChatId?.() ?? '');
}
