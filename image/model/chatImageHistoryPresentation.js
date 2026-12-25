/**
 * Image presentation policy for messages that already existed when a chat was opened.
 *
 * Opening history is intentionally view-only: the last loaded message may hydrate
 * an existing artifact, while earlier loaded messages stay button-only until the
 * user explicitly reveals that exact image slot. Messages that begin generating
 * new text are released from this history policy so normal auto-drawing is unchanged.
 *
 * @module core/chatImageHistoryPresentation
 */

const BUTTON_ONLY_DATASET_KEY = 'memorytableHistoryImageButtonOnly';

// Unseen/replaced messages are history, never evidence of a new generation.
// SillyTavern mutates its chat array and renders it BEFORE emitting CHAT_CHANGED.
let liveMessages = new WeakSet();
let loadedChat = [];
let revealedSlotsByMessage = new WeakMap();
let lastLoadedMessage = null;
let presentationRevision = 0;

const LIVE_PRESENTATION = Object.freeze({
    applies: false,
    isLastLoadedMessage: false,
    revealed: false,
    allowAutomaticRestore: true,
    allowAutomaticGeneration: true,
    suppressRenderedOutput: false,
});

/**
 * Starts a view-only history epoch. Retain the chat array, not a membership
 * snapshot: the host can replace/append message objects before CHAT_CHANGED.
 * Only the literal last array slot may auto-hydrate, regardless of its role.
 */
export function beginChatImageHistoryPresentation(chat) {
    presentationRevision += 1;
    liveMessages = new WeakSet();
    revealedSlotsByMessage = new WeakMap();
    loadedChat = Array.isArray(chat) ? chat : [];
    lastLoadedMessage = readLastLoadedMessage();
}

export function getChatImageHistoryPresentationRevision() {
    syncLastLoadedMessage();
    return presentationRevision;
}

function readLastLoadedMessage() {
    const last = loadedChat[loadedChat.length - 1];
    return isMessageObject(last) ? last : null;
}

function syncLastLoadedMessage() {
    const last = readLastLoadedMessage();
    if (lastLoadedMessage !== last) {
        lastLoadedMessage = last;
        presentationRevision += 1;
    }
}

export function getChatImageHistoryPresentation(messageObj, slotKey = '') {
    syncLastLoadedMessage();
    if (isMessageObject(messageObj) && liveMessages.has(messageObj)) {
        return LIVE_PRESENTATION;
    }

    const normalizedSlotKey = normalizeSlotKey(slotKey);
    const revealedSlots = revealedSlotsByMessage.get(messageObj);
    const revealed = Boolean(normalizedSlotKey && revealedSlots?.has(normalizedSlotKey));
    const isLastLoadedMessage = isMessageObject(messageObj) && messageObj === lastLoadedMessage;

    return Object.freeze({
        applies: true,
        isLastLoadedMessage,
        revealed,
        allowAutomaticRestore: isLastLoadedMessage || revealed,
        allowAutomaticGeneration: false,
        suppressRenderedOutput: !isLastLoadedMessage && !revealed,
    });
}

/**
 * User intent is slot-scoped: clicking one historical image must not reveal the
 * other images in that same message.
 */
export function revealChatImageHistorySlot(messageObj, slotKey) {
    const normalizedSlotKey = normalizeSlotKey(slotKey);
    if (!normalizedSlotKey || !isMessageObject(messageObj) || liveMessages.has(messageObj)) {
        return false;
    }

    let revealedSlots = revealedSlotsByMessage.get(messageObj);
    if (!revealedSlots) {
        revealedSlots = new Set();
        revealedSlotsByMessage.set(messageObj, revealedSlots);
    }
    const previousSize = revealedSlots.size;
    revealedSlots.add(normalizedSlotKey);
    const changed = revealedSlots.size !== previousSize;
    if (changed) presentationRevision += 1;
    return changed;
}

/**
 * Once real newly-generated text starts targeting a loaded message (continue,
 * regenerate, swipe), it becomes a live message again and must retain the normal
 * automatic drawing behavior.
 */
export function releaseChatImageHistoryMessage(messageObj) {
    if (!isMessageObject(messageObj)) return false;
    if (liveMessages.has(messageObj)) return false;
    liveMessages.add(messageObj);
    revealedSlotsByMessage.delete(messageObj);
    presentationRevision += 1;
    return true;
}

/**
 * Stamps a wrapper before its first render. This matters for structured wrappers
 * that are rendered while still detached from the message DOM.
 */
export function stampChatImageHistoryWrapper(wrapper, messageObj, slotKey) {
    const presentation = getChatImageHistoryPresentation(messageObj, slotKey);
    if (!wrapper?.dataset) return presentation;

    if (presentation.suppressRenderedOutput) {
        wrapper.dataset[BUTTON_ONLY_DATASET_KEY] = 'true';
    } else {
        delete wrapper.dataset[BUTTON_ONLY_DATASET_KEY];
    }
    return presentation;
}

export function isChatImageHistoryWrapperButtonOnly(wrapper) {
    return wrapper?.dataset?.[BUTTON_ONLY_DATASET_KEY] === 'true';
}

function normalizeSlotKey(slotKey) {
    return String(slotKey ?? '').trim();
}

function isMessageObject(value) {
    return Boolean(value && typeof value === 'object');
}
