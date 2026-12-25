/**
 * 工具函数模块
 * @module utils/helpers
 */

/**
 * 生成随机ID
 * @param {string} prefix - ID前缀
 * @param {number} length - 随机部分长度
 * @returns {string}
 */
export function generateId(prefix = '', length = 8) {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    const values = crypto.getRandomValues(new Uint8Array(length));
    let result = '';
    for (let i = 0; i < length; i++) {
        result += chars.charAt(values[i] % chars.length);
    }
    return prefix ? `${prefix}_${result}` : result;
}

/** UUID v4 from getRandomValues, available on both HTTP and HTTPS frontends. */
export function generateUUID() {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * 复制可结构化克隆的数据。
 * @param {*} obj
 * @returns {*}
 */
export function deepClone(obj) {
    return structuredClone(obj);
}

/**
 * 替换文本中的 <user> 标签为当前用户名
 * @param {string} text
 * @param {string} userName
 * @returns {string}
 */
export function replaceUserTag(text, userName) {
    return text.replace(/<user>/gi, () => userName);
}

/**
 * 将Excel风格字母转换为列索引 (A→0, B→1, ..., Z→25, AA→26)
 * @param {string} letter - 列字母
 * @returns {number} 0-based列索引
 */
function letterToColumnIndex(letter) {
    let index = 0;
    for (let i = 0; i < letter.length; i++) {
        index = index * 26 + (letter.charCodeAt(i) - 64);
    }
    return index - 1;
}

/**
 * 解析单元格地址 (如 "A1" → {col: 0, row: 0})
 * 注意：行号从1开始，对应 rows[0]（表头不计入行号）
 * @param {string} address - 单元格地址
 * @returns {{col: number, row: number}|null} col和row都是0-based索引
 */
export function parseCellAddress(address) {
    const match = address.match(/^([A-Z]+)(\d+)$/);
    if (!match) return null;
    const col = letterToColumnIndex(match[1]);
    const row = parseInt(match[2], 10) - 1; // A1 → row index 0
    return { col, row };
}
