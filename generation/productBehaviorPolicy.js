/**
 * MemoryTable 的产品行为边界。
 *
 * 这里仅描述“哪些 SillyTavern 生成属于角色回复”以及“编辑消息时应保留什么”。
 * 调用方不应再根据事件名称或零散布尔值自行推断这些规则。
 *
 * @module core/productBehaviorPolicy
 */

const MEMORY_TABLE_GENERATION_TYPES = new Set([
    'normal',
    'continue',
    'swipe',
    'regenerate',
]);


/**
 * 将 SillyTavern 的生成类型收敛为可比较的显式值。
 * 不推断别名，也不把未知值降级成 normal。
 *
 * @param {unknown} type
 * @returns {string}
 */
export function normalizeGenerationType(type) {
    return typeof type === 'string' ? type.trim().toLowerCase() : '';
}

/**
 * 仅允许真实角色回复读取并注入 MemoryTable。
 *
 * @param {unknown} type
 * @param {{ dryRun?: boolean }} [options]
 * @returns {boolean}
 */
export function shouldInjectMemoryTableForGeneration(type, { dryRun = false } = {}) {
    if (dryRun) return false;
    return MEMORY_TABLE_GENERATION_TYPES.has(normalizeGenerationType(type));
}
