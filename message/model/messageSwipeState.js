/**
 * Small helpers for SillyTavern message swipe metadata.
 *
 * Keeps all modules using the same definition of "current active swipe info".
 *
 * @module core/messageSwipeState
 */

import { stableId } from '../../utils/stableId.js';

const messageSourceIdentities = new WeakMap();

/** During streaming the stored version may cover just a prefix of the reply. */
export function getMessageSourceHash(message, sourceText = message.mes) {
    const source = String(sourceText ?? '');
    const cached = messageSourceIdentities.get(message);
    if (cached?.source === source) return cached.hash;
    const hash = stableId(source);
    messageSourceIdentities.set(message, { source, hash });
    return hash;
}
import { generateUUID } from '../../utils/helpers.js';

const MEMORYTABLE_BRANCH_ID_KEY = 'memorytable_branch_id';
// Branch ids read from a chat file are already durable. Ones created on this
// page can exist solely in memory, for example when showing a drawing button.
const unconfirmedBranches = new WeakMap();

function rememberNewBranch(message, branchId) {
    let ids = unconfirmedBranches.get(message);
    if (!ids) unconfirmedBranches.set(message, ids = new Set());
    ids.add(branchId);
}

export function needsBranchConfirmation(message, branchId) {
    return unconfirmedBranches.get(message)?.has(branchId) === true;
}

export function confirmSavedBranch(message, branchId) {
    unconfirmedBranches.get(message)?.delete(branchId);
}

export function getActiveSwipeInfo(messageObj) {
    if (!messageObj || typeof messageObj !== 'object') return null;
    if (!Array.isArray(messageObj.swipe_info)) return null;
    if (!Array.isArray(messageObj.swipes)) return null;
    if (typeof messageObj.swipe_id !== 'number') return null;

    const swipeId = messageObj.swipe_id;
    if (swipeId < 0 || swipeId >= messageObj.swipes.length) return null;

    const swipeInfo = messageObj.swipe_info[swipeId];
    return swipeInfo && typeof swipeInfo === 'object' ? swipeInfo : null;
}

export function ensureExtra(target) {
    if (!target || typeof target !== 'object') return null;
    if (!target.extra || typeof target.extra !== 'object') {
        target.extra = {};
    }
    return target.extra;
}

/**
 * Returns the stable MemoryTable identity of the current message/swipe branch.
 * SillyTavern replaces swipe_info objects while streaming, so object identity
 * and send_date cannot safely pin a long-running image task.
 */
export function getActiveMessageBranchId(messageObj) {
    if (!messageObj || typeof messageObj !== 'object') return '';
    const activeSwipeInfo = getActiveSwipeInfo(messageObj);
    // When a real active swipe exists, its branch metadata is authoritative.
    // Falling back to a stale live mirror here could copy the previous swipe's
    // identity into a newly selected branch before SillyTavern finishes sync.
    if (activeSwipeInfo) {
        return normalizeBranchId(activeSwipeInfo.extra?.[MEMORYTABLE_BRANCH_ID_KEY]);
    }
    return normalizeBranchId(messageObj.extra?.[MEMORYTABLE_BRANCH_ID_KEY]);
}

/**
 * Ensures the current branch has one stable id and mirrors it to message.extra.
 * The mirror is required because SillyTavern clones message.extra into the
 * active swipe on every streaming frame and when syncing before a swipe.
 */
export function ensureActiveMessageBranchId(messageObj) {
    if (!messageObj || typeof messageObj !== 'object') return '';
    return setActiveMessageBranchId(
        messageObj,
        getActiveMessageBranchId(messageObj) || createMessageBranchId(),
    );
}

/**
 * Writes one explicit branch identity to the active swipe authority and its live
 * message mirror. Inactive swipe_info entries are never modified.
 */
export function setActiveMessageBranchId(messageObj, branchId) {
    if (!messageObj || typeof messageObj !== 'object') return '';
    const normalized = normalizeBranchId(branchId);
    if (!normalized) {
        throw new TypeError('MemoryTable message branch id must be a non-empty string');
    }
    if (getActiveMessageBranchId(messageObj) !== normalized) rememberNewBranch(messageObj, normalized);
    ensureExtra(messageObj)[MEMORYTABLE_BRANCH_ID_KEY] = normalized;
    const activeSwipeInfo = getActiveSwipeInfo(messageObj);
    if (activeSwipeInfo) ensureExtra(activeSwipeInfo)[MEMORYTABLE_BRANCH_ID_KEY] = normalized;
    return normalized;
}

/**
 * Resolves a previously pinned branch after SillyTavern has replaced swipe_info
 * objects or swipe indexes have shifted. Ambiguous/missing identities fail
 * closed instead of binding to the current active branch.
 */
export function resolveMessageBranch(messageObj, {
    branchId,
} = {}) {
    if (!messageObj || typeof messageObj !== 'object') return null;
    const expected = normalizeBranchId(branchId);
    if (!expected) return null;

    const swipeInfo = Array.isArray(messageObj.swipe_info) ? messageObj.swipe_info : null;
    const swipes = Array.isArray(messageObj.swipes) ? messageObj.swipes : null;
    if (swipeInfo && swipes) {
        const matches = [];
        for (let index = 0; index < Math.min(swipeInfo.length, swipes.length); index++) {
            if (getBranchIdFromSwipeInfo(swipeInfo[index]) === expected) {
                matches.push({ target: swipeInfo[index], swipeId: index });
            }
        }
        if (matches.length !== 1) return null;
        return Object.freeze({
            ...matches[0],
            active: messageObj.swipe_id === matches[0].swipeId,
        });
    }

    if (normalizeBranchId(messageObj.extra?.[MEMORYTABLE_BRANCH_ID_KEY]) !== expected) return null;
    return Object.freeze({ target: messageObj, swipeId: null, active: true });
}

/** Host multi-choice save clones extra after rendering. Rotate only the copies,
 * keeping source-owned artifacts and all unrelated extension metadata untouched. */
export function reconcileClonedSwipeBranches(message) {
    if (!Array.isArray(message?.swipes) || !Array.isArray(message?.swipe_info)) return false;
    const byId = new Map();
    message.swipe_info.slice(0, message.swipes.length).forEach((info, index) => {
        const id = getBranchIdFromSwipeInfo(info);
        if (!id) return;
        if (!byId.has(id)) byId.set(id, []);
        byId.get(id).push(index);
    });
    let changed = false;
    for (const indices of byId.values()) {
        if (indices.length < 2) continue;
        // Both saveReply and StreamingProcessor append extra-cloned choices
        // after the existing source branch, even when candidate texts match.
        const [original] = indices;
        for (const index of indices) {
            if (index === original) continue;
            const extra = ensureExtra(message.swipe_info[index]);
            const ownedDisplay = Object.hasOwn(extra, 'memorytable_display_text_kind');
            for (const key of Object.keys(extra)) if (key.startsWith('memorytable_')) delete extra[key];
            if (ownedDisplay) delete extra.display_text;
            extra[MEMORYTABLE_BRANCH_ID_KEY] = createMessageBranchId();
            rememberNewBranch(message, extra[MEMORYTABLE_BRANCH_ID_KEY]);
            if (index === message.swipe_id) {
                const live = ensureExtra(message);
                const ownedLiveDisplay = Object.hasOwn(live, 'memorytable_display_text_kind');
                for (const key of Object.keys(live)) if (key.startsWith('memorytable_')) delete live[key];
                if (ownedLiveDisplay) delete live.display_text;
                live[MEMORYTABLE_BRANCH_ID_KEY] = extra[MEMORYTABLE_BRANCH_ID_KEY];
            }
            changed = true;
        }
    }
    return changed;
}

function getBranchIdFromSwipeInfo(swipeInfo) {
    return normalizeBranchId(swipeInfo?.extra?.[MEMORYTABLE_BRANCH_ID_KEY]);
}

function normalizeBranchId(value) {
    return typeof value === 'string' ? value.trim() : '';
}

export function createMessageBranchId() {
    return `memorytable-branch:${generateUUID()}`;
}
