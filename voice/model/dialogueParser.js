/** 初始的对话引号，与酒馆识别的台词引号一致。每组由开头和结尾两个字符组成，用户可在设置中增删。 */
export const DEFAULT_QUOTE_PAIRS = Object.freeze(['“”', '""', '«»', '「」', '『』', '＂＂']);

export function normalizeQuotePairs(pairs) {
    if (!pairs.length) throw new TypeError('请至少保留一组对话引号');
    const openers = new Set();
    for (const pair of pairs) {
        // 反斜杠、中括号、星号和下划线分别用于转义、情绪标记和 Markdown，不能兼作引号。
        if (typeof pair !== 'string' || !/^[^\P{P}\\[\]*_]{2}$/u.test(pair)) {
            throw new TypeError(`对话引号 ${pair} 无效，请成对填写开头和结尾，例如「」`);
        }
        if (openers.has(pair[0])) throw new TypeError(`对话引号 ${pair} 的开头与其他引号重复`);
        openers.add(pair[0]);
    }
    return [...pairs];
}

/** 只抽取闭合引号内带有情绪中括号的对白，保留原文位置和情绪标记。 */
export function createDialogueScanner(quotePairs) {
    const closers = new Map(quotePairs.map(([opener, closer]) => [opener, closer]));
    let source = '';
    let dialogues = [];
    let quoteStart = -1;
    let opener = '';
    let closer = '';
    let escaped = false;
    // 追加正文时沿用同一份已闭合对白列表。改写旧内容时换一份列表，让消费方同步重建位置。
    function scan(text) {
        if (!text.startsWith(source)) {
            source = '';
            dialogues = [];
            quoteStart = -1;
            closer = '';
            escaped = false;
        }
        for (let index = source.length; index < text.length; index++) {
            const character = text[index];
            if (character === '\\') {
                escaped = !escaped;
                continue;
            }
            const isEscaped = escaped;
            escaped = false;
            if (isEscaped) continue;
            if (quoteStart < 0 || (character === opener && opener !== closer)) {
                if (closers.has(character)) {
                    quoteStart = index;
                    opener = character;
                    closer = closers.get(character);
                }
                continue;
            }
            if (character !== closer) continue;
            const content = text.slice(quoteStart + 1, index);
            const emotionTags = [...content.matchAll(/\[([^\[\]]+)\]/gu)]
                .map(match => match[1].trim()).filter(Boolean);
            if (emotionTags.length) {
                dialogues.push({ quoteStart, quoteEnd: index + 1, text: content, emotionTags });
            }
            quoteStart = -1;
            closer = '';
        }
        source = text;
        return dialogues;
    }
    return { scan, get pendingCloser() { return closer; } };
}

export function extractTaggedDialogues(text, quotePairs) {
    return createDialogueScanner(quotePairs).scan(text);
}
