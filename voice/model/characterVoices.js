/** 音色类别属于模型输入，具体音色 ID 只属于插件的人物绑定。 */
import { findColumnIndexByKey } from '../../table/model/tableSchema.js';
import { normalizeRowName } from '../../table/model/tableIdentityIndex.js';

export const VOICE_CATEGORY_COLUMN_KEY = 'voiceCategory';

export function normalizeVoiceCategories(categories) {
    const names = new Set();
    return categories.map(category => {
        if (typeof category.name !== 'string' || !category.name.trim()) throw new TypeError('音色分类名称不能为空');
        const name = category.name.trim();
        if (names.has(name)) throw new TypeError(`音色分类「${name}」重复`);
        names.add(name);
        if (!Array.isArray(category.voiceIds)) throw new TypeError(`「${name}」的音色 ID 池必须是数组`);
        const voiceIds = category.voiceIds.map(id => {
            if (typeof id !== 'string' || !id.trim()) throw new TypeError(`「${name}」包含空音色 ID`);
            return id.trim();
        });
        return { name, voiceIds: [...new Set(voiceIds)] };
    });
}

export function bindCharacterVoices(table, categories, bindings, random = Math.random) {
    const columnIndex = findColumnIndexByKey(table.columns, VOICE_CATEGORY_COLUMN_KEY);
    if (columnIndex < 0) return bindings;
    const pools = new Map(categories.map(category => [category.name, category.voiceIds]));
    const assigned = new Set(bindings.map(binding => binding.name));
    const next = bindings.slice();
    for (const row of table.rows) {
        const name = normalizeRowName(row[0]);
        const category = row[columnIndex].trim();
        if (assigned.has(name)) continue;
        const pool = pools.get(category);
        // 空分类、未知分类和空池均保持未绑定，由设置界面呈现具体原因。
        if (!pool || pool.length === 0) continue;
        const voiceId = pool[Math.floor(random() * pool.length)];
        next.push({ name, category, voiceId });
        assigned.add(name);
    }
    return next.length === bindings.length ? bindings : next;
}

export function renderVoiceCategoryInstructions(columns, categories) {
    if (findColumnIndexByKey(columns, VOICE_CATEGORY_COLUMN_KEY) < 0) return '';
    const available = categories.filter(category => category.voiceIds.length > 0).map(category => category.name);
    return '\n【人物音色】\n'
        + (available.length ? `新人物建档时，voiceCategory 只填写以下类别之一：${JSON.stringify(available)}。` : '当前尚未配置可用音色，voiceCategory 留空。')
        + '此列表示人物稳定的音色类别，不表示当前情绪。不要填写音色 ID，不随剧情或情绪反复修改类别。\n';
}
