import { requestReplySave, trackReplyWork } from '../../host/chatPersistence.js';
/** 实时对白 → 独立人物识别 → 模型队列 → 音频缓存 → 消息分支引用。 */

import { getContext } from '/scripts/extensions.js';
import { eventSource, event_types } from '/script.js';
import { getSettings } from '../../settings/settings.js';
import { getCharacterVoiceBindings, syncCharacterVoiceBindings } from '../../table/characterVoiceStore.js';
import { normalizeRowName } from '../../table/model/tableIdentityIndex.js';
import { isMessageBranchOwnerCurrent } from '../../message/model/messageBranchOwner.js';
import { requestMessageProjection } from '../../projection/messageProjectionCoordinator.js';
import { tracePipeline } from '../../utils/pipelineTrace.js';
import { redactSensitiveText } from '../../utils/redaction.js';
import { createDialogueScanner } from '../model/dialogueParser.js';
import { recognizeSpeaker } from './speakerRecognition.js';
import { requestTtsAudio } from './ttsModelClient.js';
import { getTtsQueue } from './ttsQueue.js';
import { getAudioCache, createAudioCacheKey } from './audioCache.js';
import { getVoiceSlotKey, readVoiceArtifacts, writeVoiceArtifact } from '../model/voiceArtifactRef.js';
import { getVisibleVoiceText } from './voiceText.js';
import { initializeVoicePresentation, stopVoicePlayback } from './voicePresentation.js';
import { notify } from '../../utils/notifications.js';

export { projectVoiceIntoElement } from './voicePresentation.js';

const sessions = new WeakMap();
const tasks = new Set();
let initialized = false;

function getConnection(settings) {
    return { adapter: settings.ttsAdapter, baseUrl: settings.ttsBaseUrl.trim().replace(/\/+$/, ''), apiKey: settings.ttsApiKey, model: settings.ttsModel };
}

export function updateVoiceConcurrency(settings) {
    getTtsQueue(getConnection(settings), settings.ttsMaxConcurrency).setConcurrency(settings.ttsMaxConcurrency);
}

function isCurrent(task) {
    const context = getContext();
    return getSettings().enabled && isMessageBranchOwnerCurrent(task.owner, context)
        && task.message.mes.slice(task.quoteStart, task.quoteEnd) === task.quote;
}

function requireCurrent(task) {
    if (!isCurrent(task)) task.controller.abort(new DOMException('语音所属消息已改变', 'AbortError'));
    task.controller.signal.throwIfAborted();
}

function cancelStaleTasks() {
    for (const task of tasks) if (!isCurrent(task)) task.controller.abort(new DOMException('语音上下文已改变', 'AbortError'));
    stopVoicePlayback();
}

export function initializeVoiceRuntime() {
    if (initialized) return;
    initialized = true;
    initializeVoicePresentation();
    for (const name of ['CHAT_CHANGED', 'MESSAGE_SWIPED', 'MESSAGE_EDITED', 'MESSAGE_UPDATED', 'MESSAGE_DELETED', 'MESSAGE_SWIPE_DELETED']) {
        eventSource.on(event_types[name], cancelStaleTasks);
    }
}

export function processVoiceMessageFrame({ message, messageId, settings, getTable, from = 0, transportText }, owner) {
    const { branchId } = owner;
    let session = sessions.get(message);
    if (!session || session.branchId !== branchId) {
        session = { branchId, submitted: new Set(), waiting: [] };
        sessions.set(message, session);
    }
    const source = getDialogueSource(session, message.mes, transportText, settings.voiceQuotePairs);
    session.scanner ??= createDialogueScanner(settings.voiceQuotePairs);
    const dialogues = session.scanner.scan(source);
    if (session.dialogues !== dialogues || session.from !== from) {
        // 单纯追加不会改变已提交的对白。正文被改写时只需要取消仍在执行的失效任务。
        for (const task of tasks) {
            if (task.message === message && !isCurrent(task)) task.controller.abort(new DOMException('对白内容已改变', 'AbortError'));
        }
        session.dialogues = dialogues;
        session.from = from;
        session.next = 0;
        session.waitingKey = null;
    }
    if (transportText === undefined) {
        // 正文提交后只保留去重用的标识，释放扫描时保存的文本片段。
        session.scanner = null;
        session.dialogues = null;
    }
    session.getTable = getTable;
    session.finished = transportText === undefined;
    resumeWaitingLines(session);
    if (session.next === dialogues.length) return;
    const refs = readVoiceArtifacts(message);
    let characterNames;
    for (; session.next < dialogues.length; session.next++) {
        const dialogue = dialogues[session.next];
        if (dialogue.quoteEnd <= from) continue;
        const key = session.waitingKey ?? getVoiceSlotKey(dialogue, source);
        session.waitingKey = null;
        if (session.submitted.has(key) || refs[key]) continue;
        if (!characterNames) {
            const table = getTable();
            // 人物表可能在后续帧才写入。此时保留当前对白，下一帧继续从这里处理。
            if (!table.rows.length) {
                session.waitingKey = key;
                return;
            }
            characterNames = readCharacterNames(table, messageId);
        }
        session.submitted.add(key);
        void startTask(session, {
            ...dialogue, key, branchId, message, messageId, owner, settings, source,
            quote: source.slice(dialogue.quoteStart, dialogue.quoteEnd),
            controller: new AbortController(),
        }, characterNames);
    }
}

function readCharacterNames(table, messageId) {
    if (syncCharacterVoiceBindings(table)) requestReplySave({ transactionKey: `memorytable:voice-bindings:${messageId}` });
    return table.rows.map(row => normalizeRowName(row[0]));
}

async function startTask(session, task, characterNames) {
    tasks.add(task);
    const finishReplyWork = trackReplyWork(task.message, task.branchId);
    try {
        if (!characterNames.includes(task.speaker)) await identifySpeaker(task, characterNames);
        if (characterNames.includes(task.speaker)) {
            await synthesizeLine(task);
            tasks.delete(task);
        } else {
            tasks.delete(task);
            session.waiting.push(task);
            resumeWaitingLines(session);
        }
    } catch (error) {
        tasks.delete(task);
        endFailedTask(task, error);
    } finally {
        finishReplyWork();
    }
}

/** 人物可能先说话、后建档。记下的说话人进表后直接合成；
 * 回复结束时名字仍对不上，才用最终名单再识别一次，最后仍无结果才报告失败。
 */
function resumeWaitingLines(session) {
    const waiting = session.waiting.filter(isCurrent);
    session.waiting = [];
    if (!waiting.length) return;
    const characterNames = readCharacterNames(session.getTable(), waiting[0].messageId);
    for (const task of waiting) {
        const recorded = characterNames.includes(task.speaker);
        const listGrew = characterNames.some(name => !task.askedNames.includes(name));
        if (recorded || (session.finished && listGrew)) void startTask(session, task, characterNames);
        else if (session.finished) endFailedTask(task, new Error(task.speaker ? `说话人「${task.speaker}」不在人物表中` : '当前上下文无法确定说话人'));
        else session.waiting.push(task);
    }
}

function endFailedTask(task, error) {
    task.phase = task.controller.signal.aborted ? 'cancelled' : 'failed';
    tracePipeline(`voice.${task.phase}`, { messageId: task.messageId, key: task.key, reason: error.name });
    if (task.phase === 'failed') reportVoiceFailure(error, task.settings);
}

// 酒馆会在英文对白末尾临时补引号，后面还可能补上代码围栏。
// 按模型实际输出确认是否闭合，正文位置和人物识别上下文仍以酒馆处理后的文字为准。
function getDialogueSource(session, source, transportText, quotePairs) {
    if (transportText === undefined) {
        session.transport = null;
        return source;
    }
    let end = source.length;
    if (source.endsWith('\n~~~', end)) end -= 4;
    if (source.endsWith('\n```', end)) end -= 4;
    if (source[end - 1] !== '"' || transportText === source) return source;
    session.transport ??= createDialogueScanner(quotePairs);
    session.transport.scan(transportText);
    return session.transport.pendingCloser === '"' ? source.slice(0, end - 1) : source;
}

async function identifySpeaker(task, characterNames) {
    requireCurrent(task);
    task.phase = 'recognizing';
    task.askedNames = characterNames;
    tracePipeline('voice.recognition.request', { messageId: task.messageId, key: task.key });
    task.speaker = await recognizeSpeaker(task.settings, {
        text: task.source, quoteStart: task.quoteStart, quoteEnd: task.quoteEnd, characterNames,
    }, { signal: task.controller.signal });
    requireCurrent(task);
}

async function synthesizeLine(task) {
    const { settings, speaker } = task;
    const signal = task.controller.signal;
    requireCurrent(task);
    const binding = getCharacterVoiceBindings().find(item => item.name === speaker);
    if (!binding) throw new Error(`人物「${speaker}」尚未绑定音色 ID，请配置其音色类别池`);
    const connection = getConnection(settings);
    const utterance = { text: getVisibleVoiceText(task.text), voiceId: binding.voiceId, format: 'mp3' };
    const id = createAudioCacheKey(connection, utterance);
    const cache = getAudioCache();
    let record = await cache.get(id);
    requireCurrent(task);
    if (!record) {
        task.phase = 'queued';
        tracePipeline('voice.queued', { messageId: task.messageId, key: task.key, speaker });
        const queue = getTtsQueue(connection, settings.ttsMaxConcurrency);
        record = await queue.enqueue(async () => {
            requireCurrent(task);
            // A previous identical phrase may have completed while this one waited.
            const cached = await cache.get(id);
            if (cached) return cached;
            requireCurrent(task);
            task.phase = 'synthesizing';
            tracePipeline('voice.tts.request', { messageId: task.messageId, key: task.key, speaker });
            const audioData = await requestTtsAudio(connection, utterance, { signal });
            const next = { id, audioData, text: utterance.text, model: connection.model, voiceId: binding.voiceId, createdAt: Date.now() };
            await cache.put(next);
            return next;
        }, { signal });
    } else {
        tracePipeline('voice.cache.hit', { messageId: task.messageId, key: task.key });
    }
    requireCurrent(task);
    const ref = { id: record.id, quoteStart: task.quoteStart, quoteEnd: task.quoteEnd, quote: task.quote, speaker };
    writeVoiceArtifact(task.message, task.branchId, task.key, ref);
    requestReplySave({ transactionKey: `memorytable:voice:${task.branchId}` });
    task.phase = 'ready';
    tracePipeline('voice.ready', { messageId: task.messageId, key: task.key, speaker, bytes: record.audioData.size });
    requestMessageProjection(task.messageId, 'voice-ready');
}

function reportVoiceFailure(error, settings) {
    const detail = redactSensitiveText(error.message, [settings.generalApiKey, settings.generalBaseUrl, settings.ttsApiKey, settings.ttsBaseUrl]);
    console.error('[MemoryTable] 语音处理失败:', detail);
    notify('error', detail, '语音处理失败');
}
