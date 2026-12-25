/** Current macro configuration, shared by settings writes, editors and resolution. */
export function readMacroSeparator(value = ':') {
    if (typeof value !== 'string' || !value.trim() || /[{}\r\n]/.test(value) || value.includes('::')) {
        throw new TypeError('行宏分隔符不能为空，也不能包含花括号、换行或 ::');
    }
    return value;
}

export function readTextMacroEntries(entries = []) {
    return readAliasedEntries(entries, entry => {
        if (typeof entry.value !== 'string') throw new TypeError('固定文本宏的内容必须为字符串');
        return { value: entry.value };
    });
}

export function readRowMacroEntries(entries = [], columns) {
    const knownKeys = columns === undefined ? null : new Set(columns.map(column => column.key));
    return readAliasedEntries(entries, entry => {
        if (!Array.isArray(entry.columnKeys) || entry.columnKeys.length === 0) {
            throw new TypeError(`行宏「${entry.aliases}」必须包含列键数组`);
        }
        const seen = new Set();
        for (const key of entry.columnKeys) {
            if (typeof key !== 'string' || !/^[A-Za-z][A-Za-z0-9_]*$/.test(key)) {
                throw new TypeError(`行宏「${entry.aliases}」包含无效列键：${key}`);
            }
            if (seen.has(key)) throw new TypeError(`行宏「${entry.aliases}」的列键重复：${key}`);
            if (knownKeys && !knownKeys.has(key)) throw new TypeError(`行宏「${entry.aliases}」引用不存在的列：${key}`);
            seen.add(key);
        }
        return { columnKeys: [...entry.columnKeys] };
    });
}

function readAliasedEntries(entries, readContent) {
    if (!Array.isArray(entries)) throw new TypeError('宏配置必须为数组');
    const seen = new Set();
    return entries.map((entry, index) => {
        if (typeof entry?.aliases !== 'string') throw new TypeError(`第 ${index + 1} 项宏名必须为字符串`);
        const aliases = entry.aliases.split('/').map(alias => alias.trim());
        for (const alias of aliases) {
            if (!alias) throw new TypeError(`第 ${index + 1} 项宏名不能为空`);
            if (/[{}\r\n]/.test(alias) || alias.includes('::')) {
                throw new TypeError(`宏名「${alias}」不能包含花括号、换行或 ::`);
            }
            if (seen.has(alias)) throw new TypeError(`宏名或别名重复：${alias}`);
            seen.add(alias);
        }
        return { aliases: aliases.join('/'), ...readContent(entry) };
    });
}
