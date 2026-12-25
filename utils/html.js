/**
 * HTML 字符串转义工具。
 *
 * UI 层仍然大量使用模板字符串拼 HTML；把转义规则集中到这里，避免每个
 * view 各自维护一份略有差异的 escapeHtml。
 *
 * @module utils/html
 */

export function escapeHtml(value, { escapeSlash = true } = {}) {
    if (value === undefined || value === null || value === '') return '';

    let escaped = String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
        .replace(/`/g, '&#x60;');

    if (escapeSlash) {
        escaped = escaped.replace(/\//g, '&#x2F;');
    }

    return escaped;
}
