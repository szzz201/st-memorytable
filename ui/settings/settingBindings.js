import { getSettingDefinition } from '../../settings/settingsSchema.js';
import { notify } from '../../utils/notifications.js';

export function createSettingBindings(fields) {
    const bindings = new Map(fields.map(field => [field.event + '\u0000' + field.id, field]));
    return {
        find(elementId, event) { return bindings.get(event + '\u0000' + elementId) || null; },
        read: readSettingValueFromElement,
        save: saveSettingFromElement,
    };
}

/** 数字超出输入框标明的范围时恢复原值并说明，不保存。scale 是界面单位换算成设置单位的倍数。 */
function saveSettingFromElement(el, binding, { getSettings, updateSettings }) {
    if (binding.read !== 'number') {
        updateSettings({ [binding.key]: readSettingValueFromElement(el, binding) });
        return;
    }
    const { key, scale = 1 } = binding;
    const { integer } = getSettingDefinition(key);
    const input = el.value.trim();
    const value = scale === 1 ? Number(input) : Math.round(Number(input) * scale);
    const min = el.min === '' ? -Infinity : Number(el.min), max = el.max === '' ? Infinity : Number(el.max);
    if (input && Number.isFinite(value) && (!integer || Number.isInteger(value))
        && Number(input) >= min && Number(input) <= max) {
        updateSettings({ [key]: value });
        return;
    }
    el.value = getSettings()[key] / scale;
    const label = el.labels[0].firstChild.textContent.trim();
    const range = max === Infinity ? `不小于 ${el.min} 的` : ` ${el.min} 到 ${el.max} 之间的`;
    notify('warning', `“${label}”要填${range}${integer && scale === 1 ? '整数' : '数字'}，已恢复为 ${el.value}。`);
}

function readSettingValueFromElement(el, binding) {
    if (!binding) return undefined;
    switch (binding.read) {
        case 'checked':
            return Boolean(el?.checked);
        case 'trimmed':
            return String(el?.value ?? '').trim();
        case 'value':
        default:
            return el?.value ?? '';
    }
}
