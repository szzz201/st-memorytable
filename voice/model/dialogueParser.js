/** 只抽取闭合双引号内带有情绪中括号的对白，保留原文位置和情绪标记。 */
export function createDialogueScanner() {
    let source = '';
    let dialogues = [];
    let quoteStart = -1;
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
            if (quoteStart < 0 || (character === '“' && closer === '”')) {
                if (character === '“' || character === '"') {
                    quoteStart = index;
                    closer = character === '“' ? '”' : '"';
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

export function extractTaggedDialogues(text) {
    return createDialogueScanner().scan(text);
}
