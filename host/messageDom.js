/**
 * Shared SillyTavern message DOM lookup helpers.
 *
 * Use the current host's .mes[mesid] identity for every projection path.
 *
 * @module core/messageDom
 */

export function normalizeChatId(chatId) {
    if (typeof chatId !== 'number' && (typeof chatId !== 'string' || !/^(0|[1-9]\d*)$/.test(chatId))) return null;
    const id = Number(chatId);
    return Number.isSafeInteger(id) && id >= 0 ? id : null;
}

export function getMessageId(root) {
    const message = root?.closest?.('.mes[mesid]');
    return normalizeChatId(message?.getAttribute('mesid'));
}

function getMessageElement(chatId, root = null) {
    const id = normalizeChatId(chatId);
    if (id === null) return null;
    const scope = root || document.getElementById('chat');
    return scope?.querySelector(`.mes[mesid="${id}"]`) || null;
}

export function getMessageTextElement(chatId, root = null) {
    const messageElement = getMessageElement(chatId, root);
    return messageElement?.querySelector?.('.mes_text') || null;
}
