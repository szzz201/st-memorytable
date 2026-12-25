/** 酒馆的扩展提示词表跨请求共享，主请求组装完成就撤回本轮内容。 */
import { extension_prompt_roles, extension_prompt_types, isGenerating, setExtensionPrompt } from '/script.js';
import { tableToPromptText } from '../table/model/tablePromptSerializer.js';
import { encodeHostPromptData } from './tablePromptTemplateRenderer.js';

// 酒馆按键名合并深度、身份相同的提示词。先放同步指令，再放人物资料。
const SYNC_KEY = 'memorytable_1_sync';
const TABLE_KEY = 'memorytable_2_table';
const activeKeys = new Set();
let assemblingRunId = null;

export function beginPromptAssembly(frame) {
    assemblingRunId = frame.runId;
}

export function isAssemblingPrompt(frame) {
    // 酒馆处理斜杠命令或发现离线时可能直接返回，不再发出结束事件。
    return assemblingRunId === frame.runId && isGenerating();
}

function inject(key, text, role, depth) {
    const hostRole = extension_prompt_roles[role.toUpperCase()];
    setExtensionPrompt(key, text, extension_prompt_types.IN_CHAT, depth, false, hostRole);
    activeKeys.add(key);
}

export function injectGenerationPrompts({ settingsSnapshot: settings, promptValues, baseTable }) {
    if (promptValues.tablePrompt.trim()) {
        inject(SYNC_KEY, promptValues.tablePrompt, settings.syncPromptRole, settings.syncPromptDepth);
    }
    if (settings.tableInjectionEnabled && baseTable?.enable !== false && baseTable?.rows.length) {
        const data = tableToPromptText(baseTable, { includeRules: false, includeNote: false });
        inject(TABLE_KEY, encodeHostPromptData(data), settings.tableInjectionRole, settings.tableInjectionDepth);
    }
}

export function clearGenerationPrompts() {
    assemblingRunId = null;
    for (const key of activeKeys) setExtensionPrompt(key, '', extension_prompt_types.NONE, 0);
    activeKeys.clear();
}
