import { createImageArtifactBinding } from './imageArtifactRef.js';

export const PENDING_IMAGE_ARTIFACT_WRITE_VERSION = 4;

export function pinImageArtifactBindingForContext(messageObj, slotKey, context) {
    const binding = createImageArtifactBinding(messageObj, slotKey);
    const persistence = capturePersistenceDescriptor(context || {}, binding);
    return Object.freeze({
        ...binding,
        persistence,
    });
}

export function createChatPersistenceKey(context) {
    const integrity = String(context?.chatMetadata?.integrity ?? '').trim();
    return integrity ? JSON.stringify(['integrity', integrity]) : '';
}

export function createChatLocatorKey(context) {
    const chatId = normalizeNonEmptyString(context?.chatId);
    if (!chatId) return '';

    const groupId = normalizeNonEmptyString(context?.groupId);
    if (groupId) {
        return createChatLocatorKeyFromParts({ kind: 'group', ownerKey: groupId, chatId });
    }

    const characterId = context?.characterId;
    const character = Array.isArray(context?.characters)
        ? context.characters[characterId]
        : null;
    const characterKey = normalizeNonEmptyString(character?.avatar);
    if (!characterKey) return '';
    return createChatLocatorKeyFromParts({ kind: 'character', ownerKey: characterKey, chatId });
}

export function capturePersistenceDescriptor(context, binding) {
    const chatKey = createChatPersistenceKey(context);
    const chatLocatorKey = createChatLocatorKey(context);
    const chat = Array.isArray(context?.chat) ? context.chat : [];
    const messageIndex = chat.indexOf(binding.messageObj);
    if (!chatKey || !chatLocatorKey || messageIndex < 0) throw new Error('无法把图片任务绑定到已加载聊天的消息');

    return Object.freeze({
        version: PENDING_IMAGE_ARTIFACT_WRITE_VERSION,
        chatKey,
        chatLocatorKey,
        messageIndex,
        swipeId: Number.isInteger(binding.swipeId) ? binding.swipeId : null,
        branchId: String(binding.branchId || ''),
        slotKey: binding.slotKey,
    });
}

export function isPersistenceDescriptor(value) {
    const supportedVersion = value?.version === PENDING_IMAGE_ARTIFACT_WRITE_VERSION;
    const locatorValid = Boolean(parseChatLocatorKey(value?.chatLocatorKey));
    return supportedVersion
        && locatorValid
        && typeof value.chatKey === 'string'
        && value.chatKey.length > 0
        && Number.isInteger(value.messageIndex)
        && value.messageIndex >= 0
        && (value.swipeId === null || (Number.isInteger(value.swipeId) && value.swipeId >= 0))
        && typeof value.branchId === 'string'
        && value.branchId.length > 0
        && typeof value.slotKey === 'string'
        && value.slotKey.length > 0;
}

export function createChatLocatorKeyFromParts({ kind, ownerKey, chatId }) {
    const normalizedKind = normalizeChatLocatorKind(kind);
    const normalizedOwnerKey = normalizeNonEmptyString(ownerKey);
    const normalizedChatId = normalizeNonEmptyString(chatId);
    if (!normalizedKind || !normalizedOwnerKey || !normalizedChatId) return '';
    return JSON.stringify([normalizedKind, normalizedOwnerKey, normalizedChatId]);
}

export function parseChatLocatorKey(value) {
    const key = normalizeNonEmptyString(value);
    if (!key) return null;
    try {
        const parsed = JSON.parse(key);
        if (!Array.isArray(parsed) || parsed.length !== 3) return null;
        const kind = normalizeChatLocatorKind(parsed[0]);
        const ownerKey = normalizeNonEmptyString(parsed[1]);
        const chatId = normalizeNonEmptyString(parsed[2]);
        if (!kind || !ownerKey || !chatId) return null;
        return Object.freeze({ key, kind, ownerKey, chatId });
    } catch {
        return null;
    }
}

export function normalizeChatLocatorKind(value) {
    const kind = String(value ?? '').trim();
    return kind === 'group' || kind === 'character' ? kind : '';
}

export function normalizeNonEmptyString(value) {
    return String(value ?? '').trim();
}
