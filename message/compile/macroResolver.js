/**
 * Unified V3 output macro resolver.
 *
 * @module macros/macroResolver
 */

import { PART_MACROS, PART_UC_MACROS } from '../../settings/drawingTable.js';
import { readMacroSeparator, readTextMacroEntries } from '../../settings/macroConfiguration.js';
import { getIdentityColumnIndex, findColumnIndexByKey } from '../../table/model/tableSchema.js';
import { VOICE_CATEGORY_COLUMN_KEY } from '../../voice/model/characterVoices.js';
import { normalizeRowName } from '../../table/model/tableIdentityIndex.js';
import { getCellValue } from '../../table/model/tableOperations.js';
import { parseCellAddress } from '../../utils/helpers.js';

const CELL_MACRO_PATTERN = /^GET::\s*(?:([^:]+?)\s*:\s*)?([A-Z]+\d+)\s*$/;

const partColumns = new Map();
for (const { aliases, columnKeys } of PART_MACROS) {
    for (const alias of aliases.split('/')) partColumns.set(alias, columnKeys);
}

const partUcMacroNames = new Set(PART_UC_MACROS.flatMap(({ aliases }) => aliases.split('/')));

let settingsAccessors = {
    getSettings: () => ({}),
    updateSettings: () => {},
};

let sessionSettingsCache = new WeakMap();

export function setMacroResolverSettingsAccessors(accessors = {}) {
    settingsAccessors = {
        ...settingsAccessors,
        ...Object.fromEntries(Object.entries(accessors).filter(([, value]) => typeof value === 'function')),
    };
}

export function initOutputMacroConfigs() {
    const prepared = reloadOutputMacroConfigs();
    console.log('[MemoryTable] 输出宏配置已加载:',
        `部位映射 ${PART_MACROS.length} 组,`,
        `文本宏 ${Object.keys(prepared.textMacroMap).length} 条`);
}

export function reloadOutputMacroConfigs() {
    sessionSettingsCache = new WeakMap();
    return getCachedPreparedSettings(getSettings());
}

export function getConfiguredTextMacroEntries() {
    return readTextMacroEntries(getSettings().configuredTextMacros);
}

export function saveConfiguredTextMacroEntries(entries) {
    const normalized = readTextMacroEntries(entries);
    const builtIn = normalized.flatMap(entry => entry.aliases.split('/').find(alias => partUcMacroNames.has(alias)) ?? []);
    if (builtIn.length) throw new TypeError(`以下宏由插件固定提供，不能自定义，请删除或改名：${builtIn.join('、')}`);
    if (areEntryListsEqual(getConfiguredTextMacroEntries(), normalized, ['aliases', 'value'])) return false;
    updateSettings({ configuredTextMacros: normalized });
    reloadOutputMacroConfigs();
    return true;
}

export function createResolverSession(workingTable, settingsOverride = null) {
    const table = workingTable;
    const prepared = getCachedPreparedSettings(settingsOverride || getSettings());
    let lookupCache = null;
    const resolveCache = new Map();

    const session = {
        table,
        textMacroMap: prepared.textMacroMap,
        separator: prepared.separator,

        ensureLookup() {
            if (!lookupCache) lookupCache = buildTableLookup(table);
            return lookupCache;
        },

        invalidate() {
            lookupCache = null;
            resolveCache.clear();
        },

        resolve(macroName) {
            if (typeof macroName !== 'string') return createMissingResult();
            const trimmed = macroName.trim();
            const isCellMacro = trimmed.startsWith('GET::');
            if (!trimmed || (!isCellMacro && trimmed.includes('::'))) return createMissingResult();
            if (resolveCache.has(trimmed)) return resolveCache.get(trimmed);
            const result = isCellMacro ? resolveCellMacro(trimmed, table) : resolveMacro(trimmed, session);
            resolveCache.set(trimmed, result);
            return result;
        },
    };

    return session;
}

function getSettings() {
    return settingsAccessors.getSettings() || {};
}

function updateSettings(updates) {
    settingsAccessors.updateSettings(updates);
}

function createPreparedSettings(settings) {
    return {
        configuredTextMacrosRef: settings.configuredTextMacros,
        separatorValue: settings.rowMacroSeparator,
        textMacroMap: buildTextMacroMap(settings?.configuredTextMacros),
        separator: readMacroSeparator(settings.rowMacroSeparator),
    };
}

function getCachedPreparedSettings(settings) {
    if (!settings || typeof settings !== 'object') return createPreparedSettings({});
    const cached = sessionSettingsCache.get(settings);
    if (cached
        && cached.configuredTextMacrosRef === settings.configuredTextMacros
        && cached.separatorValue === settings.rowMacroSeparator) {
        return cached;
    }
    const prepared = createPreparedSettings(settings);
    sessionSettingsCache.set(settings, prepared);
    return prepared;
}

function buildTextMacroMap(entries) {
    const result = Object.create(null);
    // 内置 UC 宏最后写入，个人设置中的同名宏不能覆盖。
    for (const entry of [...readTextMacroEntries(entries), ...PART_UC_MACROS]) {
        for (const alias of entry.aliases.split('/')) result[alias] = entry.value;
    }
    return result;
}

function buildTableLookup(table) {
    const exactByName = new Map();
    const duplicates = new Map();
    if (!table || !Array.isArray(table.rows)) return { exactByName, duplicates };
    const identityIndex = getIdentityColumnIndex(table.columns);
    if (identityIndex < 0) return { exactByName, duplicates };
    const voiceCategoryIndex = findColumnIndexByKey(table.columns, VOICE_CATEGORY_COLUMN_KEY);
    for (let rowIndex = 0; rowIndex < table.rows.length; rowIndex++) {
        const row = table.rows[rowIndex];
        const name = normalizeRowName(row?.[identityIndex]);
        if (!name) continue;
        const entry = { name, row, rowIndex, identityIndex, voiceCategoryIndex };
        if (duplicates.has(name)) duplicates.get(name).push(entry);
        else if (exactByName.has(name)) {
            duplicates.set(name, [exactByName.get(name), entry]);
            exactByName.delete(name);
        } else exactByName.set(name, entry);
    }
    const indexByKey = new Map(table.columns.map((column, index) => [column.key, index]));
    return { exactByName, duplicates, indexByKey };
}

function resolveMacro(name, session) {
    if (session.textMacroMap[name] !== undefined) {
        return createResolvedResult('textMacro', session.textMacroMap[name]);
    }

    if (!session.table) return createMissingResult();
    const lookup = session.ensureLookup();
    const exact = resolveUniqueEntry(lookup, name);
    if (exact.resolved) return createResolvedResult('exact', getRowContent(exact.entry.row, null, exact.entry.identityIndex, exact.entry.voiceCategoryIndex));
    if (exact.reason === 'ambiguous') return exact;

    // Names and configured part aliases may themselves contain the separator.
    // Resolve a qualified reference only when its pair of symbols is unique.
    const matches = [];
    for (let offset = name.indexOf(session.separator); offset !== -1; offset = name.indexOf(session.separator, offset + 1)) {
        const baseName = name.slice(0, offset).trim();
        const alias = name.slice(offset + session.separator.length).trim();
        const columnKeys = partColumns.get(alias);
        if (!baseName || !columnKeys) continue;
        const found = resolveUniqueEntry(lookup, baseName);
        if (found.reason === 'ambiguous') return found;
        if (found.resolved) matches.push({ entry: found.entry, columnKeys, label: `${baseName} → ${alias}` });
    }
    if (matches.length === 0) return createMissingResult();
    if (matches.length > 1) return createAmbiguousResult(matches.map(match => match.label));
    const { entry, columnKeys } = matches[0];
    const indexes = columnKeys.map(key => lookup.indexByKey.get(key));
    return createResolvedResult('alias', getRowContent(entry.row, indexes, entry.identityIndex));
}

function getRowContent(row, columnIndexes, identityIndex, voiceCategoryIndex) {
    const indexes = Array.isArray(columnIndexes) && columnIndexes.length > 0
        ? [...new Set(columnIndexes)].filter(index => Number.isInteger(index) && index >= 0 && index < row.length)
        : row.map((_, index) => index).filter(index => index !== identityIndex && index !== voiceCategoryIndex);
    return indexes
        .map(index => row[index])
        .filter(value => value !== undefined && value !== null && value !== '')
        .map(value => String(value).replace(/\//g, ',').trim())
        .filter(Boolean)
        .join(',');
}

function resolveUniqueEntry(lookup, name) {
    if (lookup.duplicates.has(name)) {
        return createAmbiguousResult(lookup.duplicates.get(name).map(entry => entry.name));
    }
    const entry = lookup.exactByName.get(name);
    return entry ? { resolved: true, entry } : createMissingResult();
}

function createResolvedResult(source, content) {
    return { resolved: true, source, content };
}

function createMissingResult() {
    return { resolved: false, reason: 'missing', content: null };
}

function resolveCellMacro(name, table) {
    const invalid = displayText => ({ resolved: false, reason: 'invalid_cell', content: null, displayText });
    const match = CELL_MACRO_PATTERN.exec(name);
    if (!match) return invalid(`[GET: 无效地址 "${name.slice(5).trim()}"]`);
    const tableName = match[1]?.trim();
    const address = match[2];
    if (!table || (tableName && table.name.trim() !== tableName)) return invalid(tableName ? `[GET: 未找到表格 "${tableName}"]` : '[GET: 当前生图表不存在]');
    const { row, col } = parseCellAddress(address);
    const value = getCellValue(table, row, col);
    if (value === undefined) {
        return invalid(tableName ? `[GET: 在 "${tableName}" 中未找到 "${address}"]` : `[GET: 当前生图表中未找到 "${address}"]`);
    }
    return createResolvedResult('cell', String(value ?? ''));
}

function createAmbiguousResult(candidates) {
    const unique = [...new Set(candidates)];
    return {
        resolved: false, reason: 'ambiguous', candidates: unique, content: null,
        displayText: `[MemoryTable: 宏存在歧义：${unique.join('；')}]`,
    };
}

function areEntryListsEqual(left, right, keys) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((entry, index) => keys.every(key => entry?.[key] === right[index]?.[key]));
}
