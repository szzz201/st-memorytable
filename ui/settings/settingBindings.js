import { normalizeSettingUpdateValue } from '../../settings/settingsSchema.js';

export function createSettingBindings(fields) {
    const bindings = new Map(fields.map(field => [field.event + '\u0000' + field.id, field]));
    return {
        find(elementId, event) { return bindings.get(event + '\u0000' + elementId) || null; },
        read: readSettingValueFromElement,
    };
}

function readSettingValueFromElement(el, binding) {
    if (!binding) return undefined;
    switch (binding.read) {
        case 'checked':
            return Boolean(el?.checked);
        case 'trimmed':
            return String(el?.value ?? '').trim();
        case 'number':
        case 'integer': {
            const input = el.value.trim();
            return normalizeSettingUpdateValue(binding.key, input ? Number(input) : NaN);
        }
        case 'value':
        default:
            return el?.value ?? '';
    }
}
