/** 在宿主原有台词节点上标记音频，不重建台词、不改变配色。 */
import { getContext } from '/scripts/extensions.js';
import { getAudioCache } from './audioCache.js';
import { getVoiceSlotKey } from '../model/voiceArtifactRef.js';
import { createDialogueScanner } from '../model/dialogueParser.js';
import { getVisibleVoiceText } from './voiceText.js';
import { notify } from '../../utils/notifications.js';
import { invalidateRenderedMessageIndex } from '../../projection/renderedMessageIndex.js';

const BLOCK_SELECTOR = 'p, li, blockquote, td, th, dt, dd, h1, h2, h3, h4, h5, h6, div';

let playback = null;
let initialized = false;
let audioContext = null;
const renderedDialogues = new WeakMap();

export function projectVoiceIntoElement(root, message, refs) {
    // 引号取自已保存的语音，用户之后增删对话引号不影响旧对白播放。
    const quotePairs = [...new Set(Object.values(refs).map(({ quote }) => quote[0] + quote.at(-1)))].sort();
    let rendered = renderedDialogues.get(message);
    if (rendered?.quotePairs.join() !== quotePairs.join()) {
        rendered = { quotePairs, scanner: createDialogueScanner(quotePairs), byText: new Map(), indexed: 0 };
        renderedDialogues.set(message, rendered);
    }
    // 最后一个音频之后的内容不影响匹配，尤其不要解析宿主临时补上的英文引号。
    let end = 0;
    for (const key in refs) end = Math.max(end, refs[key].quoteEnd);
    const lines = rendered.scanner.scan(message.mes.slice(0, end));
    if (lines !== rendered.lines) {
        rendered.byText.clear();
        rendered.lines = lines;
        rendered.indexed = 0;
    }
    // 同文对白可能由不同人物说出，按出现顺序保留尚未合成的对白位置。
    const { byText } = rendered;
    for (; rendered.indexed < lines.length; rendered.indexed++) {
        const dialogue = lines[rendered.indexed];
        const key = getVoiceSlotKey(dialogue, message.mes);
        const text = getVisibleVoiceText(message.mes.slice(dialogue.quoteStart, dialogue.quoteEnd));
        if (!byText.has(text)) byText.set(text, []);
        byText.get(text).push(key);
    }
    const occurrences = new Map();
    let changed = markUnformattedQuotes(root, quotePairs, byText);
    for (const quote of root.querySelectorAll('q, .memorytable-voice-quote')) {
        const text = quote.textContent.replace(/\s+/gu, ' ').trim();
        const keys = byText.get(text);
        if (!keys) continue;
        const index = occurrences.get(text) || 0;
        occurrences.set(text, index + 1);
        const key = keys[index];
        const ref = refs[key];
        if (!ref || (quote.dataset.memorytableVoiceKey === key && quote.dataset.memorytableAudioId === ref.id)) continue;
        quote.classList.add('memorytable-voice-ready');
        quote.dataset.memorytableVoiceKey = key;
        quote.dataset.memorytableAudioId = ref.id;
        quote.setAttribute('role', 'button');
        quote.setAttribute('tabindex', '0');
        quote.setAttribute('aria-label', `播放${ref.speaker}的语音`);
        quote.title = `点击播放 · ${ref.speaker}`;
        quote.querySelector(':scope > .memorytable-voice-indicator')?.remove();
        const marker = document.createElement('span');
        marker.className = 'memorytable-voice-indicator';
        marker.setAttribute('aria-hidden', 'true');
        quote.append(marker);
        changed = true;
    }
    return changed;
}

/** 酒馆只为常见引号生成台词节点，用户添加的其他引号在这里补上，文字和配色不变。 */
function markUnformattedQuotes(root, quotePairs, dialogueTexts) {
    const closers = new Map(quotePairs.map(([opener, closer]) => [opener, closer]));
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const ranges = [];
    let block = null;
    let open = null;
    while (walker.nextNode()) {
        const node = walker.currentNode;
        const parent = node.parentElement;
        if (parent.closest('q, pre, code, .memorytable-voice-quote')) continue;
        if (parent.closest(BLOCK_SELECTOR) !== block) {
            block = parent.closest(BLOCK_SELECTOR);
            open = null;
        }
        for (let index = 0; index < node.data.length; index++) {
            const character = node.data[index];
            if (open && character === open.closer) {
                const range = document.createRange();
                range.setStart(open.node, open.index);
                range.setEnd(node, index + 1);
                if (dialogueTexts.has(range.toString().replace(/\s+/gu, ' ').trim())) ranges.push(range);
                open = null;
            } else if (closers.has(character) && (!open || character === open.opener)) {
                open = { node, index, opener: character, closer: closers.get(character) };
            }
        }
    }
    if (!ranges.length) return false;
    // 从后往前包裹，前面尚未处理的文字位置保持有效。
    for (const range of ranges.reverse()) {
        const quote = document.createElement('span');
        quote.className = 'memorytable-voice-quote';
        quote.append(range.extractContents());
        range.insertNode(quote);
    }
    invalidateRenderedMessageIndex(root);
    return true;
}

export function stopVoicePlayback() {
    if (!playback) return;
    if (playback.source) {
        playback.source.onended = null;
        playback.source.stop();
    }
    playback.element.classList.remove('memorytable-voice-playing');
    playback = null;
    if (audioContext?.state === 'running') void audioContext.suspend();
}

async function playQuote(element) {
    stopVoicePlayback();
    const selection = document.getSelection();
    if (selection && !selection.isCollapsed) return;
    audioContext ??= new AudioContext();
    // Resume synchronously in the click/keyboard gesture; cache I/O and decoding
    // may finish later without losing iOS audio playback permission.
    const resumed = audioContext.resume();
    const state = { element, source: null };
    playback = state;
    const context = getContext();
    try {
        const record = await getAudioCache().get(element.dataset.memorytableAudioId);
        if (playback !== state || !element.isConnected || getContext().chat !== context.chat) return;
        if (!record) throw new Error('该句音频不在当前浏览器缓存中');
        await resumed;
        const audio = await audioContext.decodeAudioData(await record.audioData.arrayBuffer());
        if (playback !== state || !element.isConnected || getContext().chat !== context.chat) return;
        const source = audioContext.createBufferSource();
        source.buffer = audio;
        source.connect(audioContext.destination);
        source.onended = () => { if (playback === state) stopVoicePlayback(); };
        state.source = source;
        element.classList.add('memorytable-voice-playing');
        source.start();
    } catch (error) {
        if (playback !== state) return;
        stopVoicePlayback();
        console.error('[MemoryTable] 语音播放失败:', error);
        notify('error', error.message, '语音播放失败');
    }
}

export function initializeVoicePresentation() {
    if (initialized) return;
    initialized = true;
    const play = event => {
        if (event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ') return;
        const quote = event.target.closest('#chat .memorytable-voice-ready');
        if (!quote || event.target.closest('a, button')) return;
        if (event.type === 'keydown') event.preventDefault();
        void playQuote(quote);
    };
    document.addEventListener('click', play);
    document.addEventListener('keydown', play);
    globalThis.addEventListener('pagehide', stopVoicePlayback);
}
