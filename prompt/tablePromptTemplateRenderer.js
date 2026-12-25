/**
 * 表格 prompt 模板渲染器。
 *
 * {{tablePrompt}} 宏的模板展开统一走这里，保证模板变量、<user>
 * 替换和新增变量的行为只有一个事实源。
 *
 * @module prompt/tablePromptTemplateRenderer
 */

import { replaceUserTag } from '../utils/helpers.js';
import { getIdentityColumnIndex } from '../table/model/tableSchema.js';
import { tableToJsonExport, tableToPromptText, tableToPureRowText } from '../table/model/tablePromptSerializer.js';
import { renderVoiceCategoryInstructions } from '../voice/model/characterVoices.js';

const TEMPLATE_TOKEN_REGEX = /\{\{\s*(tableData|pureTableData|personList|renwuliebiao)\s*\}\}/g;

// 酒馆会再次展开已拼接的消息。只转义数据里的宏起始符，保留用户编写的模板语法。
// 连续反斜线可能在多次展开中被消去。Unicode 转义也能让 JSON 宏解析回原始文本。
export function encodeHostPromptData(text) {
    return text.replace(/\{(?:\\*\{)+/g, braces => braces.replaceAll('{', '\\u007b'))
        .replace(/<(?=(?:user|bot|char|group|charifnotgroup)>)/gi, '\\u003c');
}

export function createTablePromptValues({ settings, table, userName }) {
    const enabledTable = settings.enabled && table && table.enable !== false ? table : null;
    const tableData = enabledTable ? encodeHostPromptData(tableToPromptText(enabledTable)
        + renderVoiceCategoryInstructions(enabledTable.columns, settings.voiceCategories)) : '';
    const pureTableData = enabledTable ? encodeHostPromptData(tableToPureRowText(enabledTable)) : '';
    const personList = encodeHostPromptData(getPersonListFromTable(enabledTable));
    return Object.freeze({
        tablePrompt: settings.enabled && settings.syncPromptEnabled && !settings.asyncProcessingEnabled ? renderTablePromptTemplate({
            template: settings.syncPrompt, tableData, pureTableData, personList, userName,
        }) : '',
        tableData,
        pureTableData,
        renwuliebiao: personList,
        GET_ALL_TABLES_JSON: encodeHostPromptData(JSON.stringify(enabledTable ? tableToJsonExport(enabledTable) : {})),
    });
}

export function renderTablePromptTemplate({
    template,
    tableData = '',
    pureTableData = '',
    personList = '',
    userName = 'User',
} = {}) {
    const variables = {
        tableData: String(tableData ?? ''),
        pureTableData: String(pureTableData ?? ''),
        personList: String(personList ?? ''),
        renwuliebiao: String(personList ?? ''),
    };

    const rendered = template.replace(TEMPLATE_TOKEN_REGEX, (_match, key) => variables[key]);
    return replaceUserTag(rendered, resolveTablePromptUserName({ name1: userName }));
}

export function resolveTablePromptUserName(context) {
    if (typeof context.name1 !== 'string') throw new TypeError('宿主用户名必须是字符串');
    return context.name1;
}

export function getPersonListFromTable(table) {
    const names = [];
    if (!Array.isArray(table?.rows)) return '';
    const identityIndex = getIdentityColumnIndex(table.columns);
    if (identityIndex < 0) return '';
    for (const row of table.rows) {
        if (!Array.isArray(row) || row.length === 0) continue;
        const name = String(row[identityIndex] ?? '').trim();
        if (name) names.push(name);
    }
    return names.join(',');
}
