/** 对白归属：上下文截取与识别请求。说话人可以还不在人物表中，由调用方对照。 */
import { getGeneralModelConnection, requestTextCompletion } from '../../models/textModelClient.js';
import { renderTablePromptTemplate } from '../../prompt/tablePromptTemplateRenderer.js';
import { extractTaggedDialogues } from '../model/dialogueParser.js';
import { DEFAULT_SPEAKER_CONTEXT_CHARACTERS, DEFAULT_SPEAKER_RECOGNITION_PROMPT } from '../model/speakerRecognitionPrompt.js';

const SENTENCE_CLOSERS = new Set(['”', '’', '」', '』', '"']);

function buildSpeakerRecognitionInput({ text, quoteStart, quoteEnd, characterNames }, quotePairs, minContextCharacters) {
    if (!Number.isInteger(quoteStart) || !Number.isInteger(quoteEnd)
        || quoteStart < 0 || quoteStart >= quoteEnd || quoteEnd > text.length) {
        throw new RangeError('目标对白范围必须位于当前正文内');
    }
    const quote = text.slice(quoteStart, quoteEnd);
    const dialogues = extractTaggedDialogues(quote, quotePairs);
    if (dialogues.length !== 1 || dialogues[0].quoteStart !== 0 || dialogues[0].quoteEnd !== quote.length) {
        throw new Error('目标对白必须由引号完整闭合，且引号内含有非空的情绪中括号');
    }
    if (!characterNames.length || characterNames.some(name => typeof name !== 'string' || !name.trim())) {
        throw new TypeError('人物识别需要当前人物表中的非空姓名');
    }
    const sentenceClosers = new Set([...SENTENCE_CLOSERS, ...quotePairs.map(pair => pair[1])]);
    let count = 0;
    let cutoff = quoteStart;
    while (cutoff > 0 && count < minContextCharacters) {
        const previous = cutoff > 1 && text.codePointAt(cutoff - 2) > 0xFFFF ? cutoff - 2 : cutoff - 1;
        if (/\S/u.test(text.slice(previous, cutoff))) count++;
        cutoff = previous;
    }
    let contextStart = 0;
    for (let index = cutoff - 1; index >= 0; index--) {
        if (text[index] !== '。' && text[index] !== '.') continue;
        let next = index + 1;
        while (sentenceClosers.has(text[next])) next++;
        if (next > cutoff) continue;
        contextStart = next;
        break;
    }
    return {
        前文: text.slice(contextStart, quoteStart).trimStart(),
        目标对白: quote,
        候选人物: [...new Set(characterNames)],
    };
}

function createSpeakerRecognitionRequest(settings, input) {
    const payload = buildSpeakerRecognitionInput(input, settings.voiceQuotePairs,
        settings.speakerContextCharacters ?? DEFAULT_SPEAKER_CONTEXT_CHARACTERS);
    if (!settings.speakerRecognitionModel.trim()) throw new Error('请选择识别模型');
    return {
        connection: getGeneralModelConnection(settings, settings.speakerRecognitionModel),
        messages: [
            { role: 'system', content: renderTablePromptTemplate({
                template: settings.speakerRecognitionPrompt || DEFAULT_SPEAKER_RECOGNITION_PROMPT,
                personList: payload.候选人物.join(','),
            }) },
            { role: 'user', content: JSON.stringify(payload) },
        ],
    };
}

/** 返回说话人姓名，无法确定时返回 null。 */
export async function recognizeSpeaker(settings, input, options) {
    const { connection, messages } = createSpeakerRecognitionRequest(settings, input);
    const name = await requestTextCompletion(connection, messages, options);
    return name === '无法确定' ? null : name;
}
