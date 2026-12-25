/**
 * Message/swipe state references. Complete states and deltas belong to the chat history.
 *
 * @module core/tableSnapshotStore
 */

import { deepClone } from '../utils/helpers.js';
import { ensureExtra, getActiveSwipeInfo, getMessageSourceHash } from '../message/model/messageSwipeState.js';
import { readTableState, storeTableState } from './model/tableStateHistory.js';

const SNAPSHOT_SOURCE_KEY = 'memorytable_v3_snapshot_source';

export const SNAPSHOT_KEY_V3 = 'memorytable_table_state';

function readSnapshotFromMessage(messageObj, { allowSourceMismatch = false } = {}) {
    if (!messageObj || typeof messageObj !== 'object') return undefined;
    const hasSwipeState = Array.isArray(messageObj.swipes) && typeof messageObj.swipe_id === 'number';
    const owner = hasSwipeState ? getActiveSwipeInfo(messageObj) : messageObj;
    const extra = owner?.extra;
    if (!extra || !Object.hasOwn(extra, SNAPSHOT_KEY_V3)) return undefined;
    const source = extra[SNAPSHOT_SOURCE_KEY];
    if (typeof source !== 'string' || !source) throw new TypeError('人物表快照缺少正文身份');
    if (!allowSourceMismatch && source !== getMessageSourceHash(messageObj)) return undefined;
    return extra[SNAPSHOT_KEY_V3];
}

export function writeMessageSnapshot(messageObj, table, history) {
    writeMessageState(messageObj, storeTableState(history, table));
}

export function writeMessageState(messageObj, storedTable) {
    const liveExtra = ensureExtra(messageObj);
    const sourceHash = getMessageSourceHash(messageObj);
    liveExtra[SNAPSHOT_SOURCE_KEY] = sourceHash;
    liveExtra[SNAPSHOT_KEY_V3] = storedTable;
    const activeSwipeInfo = getActiveSwipeInfo(messageObj);
    if (activeSwipeInfo) {
        const swipeExtra = ensureExtra(activeSwipeInfo);
        swipeExtra[SNAPSHOT_SOURCE_KEY] = sourceHash;
        swipeExtra[SNAPSHOT_KEY_V3] = storedTable;
    }
}

export function getMessageSnapshot(messageObj, history, options = {}) {
    const stored = readSnapshotFromMessage(messageObj, options);
    if (stored === undefined) return null;
    return readTableState(history, stored);
}

export function hasMessageSnapshot(messageObj, options) {
    return readSnapshotFromMessage(messageObj, options) !== undefined;
}

export function getMessageStateId(messageObj) {
    return readSnapshotFromMessage(messageObj);
}

export function getTableStateRoots(chat, manualHistory, replacements = new Map()) {
    const roots = manualHistory.map(fact => fact.stateId);
    for (const message of chat) {
        const replacement = replacements.get(message);
        const live = replacement || message.extra?.[SNAPSHOT_KEY_V3];
        if (live) roots.push(live);
        for (let index = 0; index < (message.swipe_info?.length || 0); index++) {
            const id = index === message.swipe_id && replacement ? replacement : message.swipe_info[index].extra?.[SNAPSHOT_KEY_V3];
            if (id) roots.push(id);
        }
    }
    return roots;
}

export function clearMessageSnapshot(messageObj) {
    if (!messageObj || typeof messageObj !== 'object') return;

    if (messageObj.extra && typeof messageObj.extra === 'object') {
        delete messageObj.extra[SNAPSHOT_KEY_V3];
        delete messageObj.extra[SNAPSHOT_SOURCE_KEY];
    }

    const activeSwipeInfo = getActiveSwipeInfo(messageObj);
    if (activeSwipeInfo?.extra && typeof activeSwipeInfo.extra === 'object') {
        delete activeSwipeInfo.extra[SNAPSHOT_KEY_V3];
        delete activeSwipeInfo.extra[SNAPSHOT_SOURCE_KEY];
    }
}

export function pruneInactiveSwipesForMessage(messageObj) {
    if (!messageObj || messageObj.is_user) return false;
    if (!Array.isArray(messageObj.swipes) || messageObj.swipes.length <= 1) return false;

    const maxSwipeId = messageObj.swipes.length - 1;
    const rawSwipeId = typeof messageObj.swipe_id === 'number' ? messageObj.swipe_id : 0;
    const activeSwipeId = Math.min(Math.max(rawSwipeId, 0), maxSwipeId);
    const selectedText = typeof messageObj.swipes[activeSwipeId] === 'string'
        ? messageObj.swipes[activeSwipeId]
        : String(messageObj.mes ?? '');
    const selectedInfo = Array.isArray(messageObj.swipe_info)
        && messageObj.swipe_info[activeSwipeId]
        && typeof messageObj.swipe_info[activeSwipeId] === 'object'
        ? deepClone(messageObj.swipe_info[activeSwipeId])
        : {
            send_date: messageObj.send_date,
            gen_started: messageObj.gen_started,
            gen_finished: messageObj.gen_finished,
            extra: deepClone(messageObj.extra ?? {}),
        };
    const selectedSnapshot = readSnapshotFromMessage(messageObj);

    messageObj.mes = selectedText;
    messageObj.swipes = [selectedText];
    messageObj.swipe_id = 0;
    messageObj.swipe_info = [selectedInfo];

    if (selectedInfo.send_date !== undefined) messageObj.send_date = selectedInfo.send_date;
    if (selectedInfo.gen_started !== undefined) messageObj.gen_started = selectedInfo.gen_started;
    if (selectedInfo.gen_finished !== undefined) messageObj.gen_finished = selectedInfo.gen_finished;
    messageObj.extra = deepClone(selectedInfo.extra ?? messageObj.extra ?? {});

    if (selectedSnapshot) {
        messageObj.extra[SNAPSHOT_KEY_V3] = selectedSnapshot;
    } else {
        clearMessageSnapshot(messageObj);
    }

    return true;
}
