/**
 * 设置和异步请求预设的导入导出模块。
 *
 * 这是文件迁移功能的 UI seam：事件层只发起动作，文件选择、JSON
 * 读写、敏感字段过滤和导入后的设置重载都收敛在这里。
 *
 * @module ui/importExport
 */

import { getSettings, replaceSettings } from '../settings/settings.js';
import { getNonExportableSettingKeys } from '../settings/settingsSchema.js';
import { deepClone } from '../utils/helpers.js';
import { notify } from '../utils/notifications.js';

export function downloadJsonFile(filename, data) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
}

// 取消选择返回 undefined，和用户实际导入的 JSON null 区分。
export function readJsonFromUserFile() {
    return new Promise((resolve, reject) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.json';
        input.addEventListener('cancel', () => resolve(), { once: true });
        input.addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            if (!file) {
                resolve();
                return;
            }

            try {
                if (file.size > 4 * 1024 * 1024) throw new Error('设置文件超过 4 MiB 上限');
                resolve(JSON.parse(await file.text()));
            } catch (error) {
                reject(error);
            }
        }, { once: true });
        input.click();
    });
}

function createSettingsExportPayload() {
    const data = deepClone(getSettings());
    for (const key of getNonExportableSettingKeys()) {
        delete data[key];
    }
    return data;
}

export function exportAllSettingsToFile() {
    downloadJsonFile('memorytable-settings.json', createSettingsExportPayload());
    notify('success', '设置已导出');
}

export async function importAllSettingsFromFile({ afterImport } = {}) {
    try {
        const data = await readJsonFromUserFile();
        if (data === undefined) return;
        if (!confirm('导入会覆盖当前的全部设置，包括提示词和预设，不能撤销。已填写的 URL 和 API Key 会保留。要继续吗？')) return;

        replaceSettings(data);
        await afterImport?.();
        notify('success', '设置已导入');
    } catch (error) {
        notify('error', `导入失败：${error.message}`, 'MemoryTable');
        console.error('[MemoryTable] 设置导入失败:', error);
    }
}
