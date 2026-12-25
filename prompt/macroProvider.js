/**
 * 宏注册和解析模块
 *
 * 负责：注册 SillyTavern 固定宏、维护前端宏注册表
 *
 * @module prompt/macroProvider
 */

import { getContext } from '/scripts/extensions.js';

// ---------------------------------------------------------------------------
//  宏注册表 — 前端只读展示用
// ---------------------------------------------------------------------------

/** @type {{ name: string, description: string }[]} */
const macroRegistry = [];
let macrosRegistered = false;

/**
 * 注册宏到 SillyTavern 并同时记录到前端注册表
 * @param {Object}   context     - SillyTavern 上下文
 * @param {string}   name        - 宏名（不含 {{ }}）
 * @param {string}   description - 宏说明（展示在前端面板）
 * @param {Function} fn          - 宏实现函数
 */
function registerMacroWithDesc(context, name, description, fn) {
    if (context.powerUserSettings?.experimental_macro_engine && context.macros?.register) {
        context.macros.register(name, {
            category: context.macros.category?.MISC || 'misc',
            description,
            handler: () => fn(),
        });
    } else {
        context.registerMacro(name, fn);
    }
    macroRegistry.push({ name, description, fn });
}

/**
 * 获取已注册的固定宏列表（供前端渲染只读面板）
 * @returns {{ name: string, description: string }[]}
 */
export function getMacroRegistry() {
    return macroRegistry.map(({ name, description, fn }) => ({ name, description, fn }));
}

// ---------------------------------------------------------------------------
//  宏注册
// ---------------------------------------------------------------------------

/**
 * 注册所有宏到 SillyTavern
 */
export function registerMacros(getPromptValues) {
    if (macrosRegistered) return;
    const context = getContext();
    const definitions = [
        ['tablePrompt', '本轮启用的同步生成提示词，异步模式下为空'],
        ['tableData', '当前生图表数据（含表名、说明、表头、行数据、增删改规则）'],
        ['pureTableData', '纯行数据，单元格按 CSV 引号规则转义'],
        ['renwuliebiao', '当前生图表中人物名称的逗号拼接列表'],
        ['GET_ALL_TABLES_JSON', '导出当前生图表为 JSON 格式'],
    ];
    for (const [name, description] of definitions) {
        registerMacroWithDesc(context, name, description, () => getPromptValues()[name]);
    }
    macrosRegistered = true;
}
