/**
 * Publish derived text through SillyTavern's display_text contract.
 * The active swipe owns the value; message.extra mirrors it for host rendering
 * and syncMesToSwipe. Raw mes and swipes remain the source of truth.
 */
import { ensureExtra, getActiveSwipeInfo } from './messageSwipeState.js';

const DISPLAY_TEXT_KEY = 'display_text';
const KIND_KEY = 'memorytable_display_text_kind';

function getOwnedDisplayTextKind(extra, clearingMessage = null) {
    if (!extra || !Object.hasOwn(extra, KIND_KEY)) return null;
    // On a new swipe the host removes display_text before creating the candidate.
    // Only the live ownership marker remains until we clear it.
    const hostClearedText = Array.isArray(clearingMessage?.swipes)
        && clearingMessage.swipe_id === clearingMessage.swipes.length
        && !Object.hasOwn(extra, DISPLAY_TEXT_KEY);
    if (typeof extra[KIND_KEY] !== 'string' || !extra[KIND_KEY]
        || (!hostClearedText && typeof extra[DISPLAY_TEXT_KEY] !== 'string')) {
        throw new TypeError('MemoryTable 显示文本必须包含字符串正文和非空类型');
    }
    return extra[KIND_KEY];
}

function getDisplayTextAuthorityExtra(messageObj, { create = false } = {}) {
    const owner = getActiveSwipeInfo(messageObj) || messageObj;
    return create ? ensureExtra(owner) : owner?.extra;
}

export function getMessageSourceText(messageObj) {
    return typeof messageObj?.mes === 'string' ? messageObj.mes : '';
}

export function setMemoryTableDisplayText(messageObj, displayText, { kind = 'macro' } = {}) {
    if (!messageObj || typeof messageObj !== 'object') throw new TypeError('显示文本必须属于一条消息');
    if (typeof displayText !== 'string' || typeof kind !== 'string' || !kind) {
        throw new TypeError('MemoryTable 显示文本必须包含字符串正文和非空类型');
    }
    const liveExtra = ensureExtra(messageObj);
    const authorityExtra = getDisplayTextAuthorityExtra(messageObj, { create: true });
    const isCurrent = extra => getOwnedDisplayTextKind(extra) === kind && extra[DISPLAY_TEXT_KEY] === displayText;
    if (isCurrent(authorityExtra) && isCurrent(liveExtra)) return false;

    authorityExtra[DISPLAY_TEXT_KEY] = displayText;
    authorityExtra[KIND_KEY] = kind;
    liveExtra[DISPLAY_TEXT_KEY] = displayText;
    liveExtra[KIND_KEY] = kind;
    return true;
}

export function clearMemoryTableDisplayText(messageObj, { kind = null } = {}) {
    const authorityExtra = getDisplayTextAuthorityExtra(messageObj);
    if (authorityExtra && Object.hasOwn(authorityExtra, KIND_KEY)) {
        if (!clearOwnedDisplayTextFromExtra(authorityExtra, { kind, clearingMessage: messageObj })) return false;
        if (authorityExtra !== messageObj.extra) clearOwnedDisplayTextFromExtra(messageObj.extra);
        return true;
    }
    return clearOwnedDisplayTextFromExtra(messageObj?.extra, { kind });
}

export function clearAllSwipeDisplayText(messageObj, { kind = null } = {}) {
    let changed = clearOwnedDisplayTextFromExtra(messageObj?.extra, { kind });
    if (Array.isArray(messageObj?.swipe_info)) {
        for (const swipeInfo of messageObj.swipe_info) {
            changed = clearOwnedDisplayTextFromExtra(swipeInfo?.extra, { kind }) || changed;
        }
    }
    return changed;
}

function clearOwnedDisplayTextFromExtra(extra, { kind = null, clearingMessage = null } = {}) {
    const ownedKind = getOwnedDisplayTextKind(extra, clearingMessage);
    if (!ownedKind || (kind && ownedKind !== kind)) return false;
    delete extra[DISPLAY_TEXT_KEY];
    delete extra[KIND_KEY];
    return true;
}
