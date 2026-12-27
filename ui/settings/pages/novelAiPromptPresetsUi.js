/**
 * NovelAI 固定提示词预设 UI 模块。
 *
 * 该 Module 负责提示词预设的渲染、切换、保存、导入导出和格式归一化。
 * 主设置面板只需要把按钮 / 下拉事件转交到这里。
 *
 * @module imageGen/novelAiPromptPresetsUi
 */

import { renderAreaField, renderButton, renderField, renderGroup, renderSelectField } from '../settingsUi.js';
import {
    NOVELAI_NEGATIVE_PRESETS,
    NOVELAI_POSITIVE_QUALITY_PRESETS,
    getNovelAiModelDefinition,
} from '../../../image/novelai/novelAiSettings.js';
import {
    NOVELAI_PROMPT_PRESET_COMPARE_KEYS,
    createPromptPresetFromSettingsValues,
    readPromptPresets,
    normalizePromptPresetShape,
    promptPresetToSettingsValues,
} from '../../../settings/settingsSchema.js';
import { notify } from '../../../utils/notifications.js';

const DEFAULT_PROMPT_PRESET_ID = '默认';
const PROMPT_PRESET_EXPORT_TYPE = 'memorytable-novelai-prompt-presets';

export function renderPromptSettingsSection(settings) {
    const definition = getNovelAiModelDefinition(settings.novelAiModel);
    return renderGroup({ title: '固定提示词与质量预设' },
        renderPromptPresetControls(settings)
        + renderSelectField({
            id: 'mt_nai_positive_quality', label: '正面质量预设', value: settings.novelAiPositiveQualityPreset,
            options: withCurrentOption(NOVELAI_POSITIVE_QUALITY_PRESETS, settings.novelAiPositiveQualityPreset),
        })
        + renderAreaField({ id: 'mt_nai_fixed_positive', label: '固定正面提示词', value: settings.novelAiFixedPositivePrompt || '' })
        + renderAreaField({ id: 'mt_nai_fixed_positive_end', label: '后置固定正面提示词', value: settings.novelAiFixedPositivePromptEnd || '' })
        + renderSelectField({
            id: 'mt_nai_negative_preset', label: '负面预设', value: settings.novelAiNegativePreset,
            options: NOVELAI_NEGATIVE_PRESETS.map(value => ({
                value,
                label: definition.negativePresetNames.includes(value) ? value : `${value}（当前模型不支持）`,
                disabled: !definition.negativePresetNames.includes(value),
            })),
        })
        + renderAreaField({ id: 'mt_nai_fixed_negative', label: '固定负面提示词', value: settings.novelAiFixedNegativePrompt || '' }));
}

export async function handlePromptPresetClick(btn, api) {
    if (btn.id === 'mt_nai_prompt_preset_save') {
        saveCurrentPromptPreset(api);
        return true;
    }
    if (btn.id === 'mt_nai_prompt_preset_save_as') {
        await saveCurrentPromptPresetAs(api);
        return true;
    }
    if (btn.id === 'mt_nai_prompt_preset_export_current') {
        exportCurrentPromptPreset(api);
        return true;
    }
    if (btn.id === 'mt_nai_prompt_preset_export_all') {
        exportAllPromptPresets(api);
        return true;
    }
    if (btn.id === 'mt_nai_prompt_preset_import') {
        await importPromptPresets(api);
        return true;
    }
    if (btn.id === 'mt_nai_prompt_preset_delete') {
        deleteCurrentPromptPreset(api);
        return true;
    }
    return false;
}

export function handlePromptPresetChange(el, api) {
    if (el.id !== 'mt_nai_prompt_preset') return false;
    try {
        applyPromptPresetSelection(el.value, api);
    } catch (error) {
        el.value = api.getSettings().novelAiPromptPresetId;
        throw error;
    }
    return true;
}

function renderPromptPresetControls(settings) {
    const presets = getPromptPresets(settings);
    return renderSelectField({
        id: 'mt_nai_prompt_preset', label: '提示词预设',
        value: getActivePromptPresetId(settings, presets), options: Object.keys(presets),
    })
        + renderField({ label: '管理预设', kind: 'actions' }, [
            { id: 'mt_nai_prompt_preset_save', label: '保存' },
            { id: 'mt_nai_prompt_preset_save_as', label: '另存为' },
            { id: 'mt_nai_prompt_preset_import', label: '导入' },
            { id: 'mt_nai_prompt_preset_export_current', label: '导出当前' },
            { id: 'mt_nai_prompt_preset_export_all', label: '导出全部' },
            { id: 'mt_nai_prompt_preset_delete', label: '删除', kind: 'danger' },
        ].map(renderButton).join(''));
}

function withCurrentOption(options, currentValue) {
    if (options.some(option => String(typeof option === 'string' ? option : option.value) === String(currentValue))) return options;
    return [{ value: currentValue, label: `${currentValue}（自定义）` }, ...options];
}

function getPromptPresets(settings) {
    return readPromptPresets(settings.novelAiPromptPresets);
}

function getActivePromptPresetId(settings, presets = getPromptPresets(settings)) {
    const id = settings.novelAiPromptPresetId;
    if (!Object.hasOwn(presets, id)) throw new Error(`当前提示词预设不存在：${id}`);
    return id;
}

function normalizePromptPreset(value) {
    return normalizePromptPresetShape(value);
}

function createPromptPresetFromSettings(settings) {
    return createPromptPresetFromSettingsValues(settings);
}

function promptPresetToSettings(preset) {
    return promptPresetToSettingsValues(preset);
}

function applyPromptPresetSelection(name, api) {
    const settings = api.getSettings();
    const presets = getPromptPresets(settings);
    const previousId = getActivePromptPresetId(settings, presets);
    const nextId = normalizePromptPresetName(name);
    if (!nextId || !Object.hasOwn(presets, nextId)) {
        showToast('warning', '未找到这个提示词预设');
        api.render?.();
        return;
    }
    if (nextId === previousId) return;

    const currentPreset = createPromptPresetFromSettings(settings);
    if (isPromptPresetDirty(currentPreset, presets[previousId]) && !confirm('当前提示词预设有未保存的改动。要放弃改动并切换预设吗？')) {
        api.render?.();
        return;
    }

    api.updateSettings({
        novelAiPromptPresetId: nextId,
        novelAiPromptPresets: presets,
        ...promptPresetToSettings(presets[nextId]),
    });
    api.render?.();
}

function saveCurrentPromptPreset(api) {
    const settings = api.getSettings();
    const presets = getPromptPresets(settings);
    const activeId = getActivePromptPresetId(settings, presets);
    const preset = createPromptPresetFromSettings(settings);
    api.updateSettings({
        novelAiPromptPresetId: activeId,
        novelAiPromptPresets: { ...presets, [activeId]: preset },
    });
    api.render?.();
    showToast('success', `已保存提示词预设：${activeId}`);
}

async function saveCurrentPromptPresetAs(api) {
    const settings = api.getSettings();
    const presets = getPromptPresets(settings);
    const currentId = getActivePromptPresetId(settings, presets);
    const preset = createPromptPresetFromSettings(settings);
    if (typeof api.requestPromptPresetName !== 'function') {
        throw new TypeError('NovelAI prompt preset naming UI is not configured.');
    }

    const requestedName = await api.requestPromptPresetName({
        currentId,
        defaultValue: currentId === DEFAULT_PROMPT_PRESET_ID ? '' : currentId,
        presetNames: Object.keys(presets),
    });
    const name = normalizePromptPresetName(requestedName);
    if (!name) return;

    api.updateSettings({
        novelAiPromptPresetId: name,
        novelAiPromptPresets: { ...getPromptPresets(api.getSettings()), [name]: preset },
    });
    api.render?.();
    showToast('success', `已另存为提示词预设：${name}`);
}

function deleteCurrentPromptPreset(api) {
    const settings = api.getSettings();
    const presets = getPromptPresets(settings);
    const activeId = getActivePromptPresetId(settings, presets);
    if (activeId === DEFAULT_PROMPT_PRESET_ID) {
        showToast('warning', '默认预设不能删除');
        return;
    }
    if (!confirm(`确定删除提示词预设「${activeId}」吗？`)) return;

    const nextPresets = { ...presets };
    delete nextPresets[activeId];
    const nextId = DEFAULT_PROMPT_PRESET_ID;
    const nextPreset = nextPresets[nextId];
    api.updateSettings({
        novelAiPromptPresetId: nextId,
        novelAiPromptPresets: nextPresets,
        ...promptPresetToSettings(nextPreset),
    });
    api.render?.();
    showToast('success', `已删除提示词预设：${activeId}`);
}

function exportCurrentPromptPreset(api) {
    const settings = api.getSettings();
    const presets = getPromptPresets(settings);
    const activeId = getActivePromptPresetId(settings, presets);
    const currentPreset = createPromptPresetFromSettings(settings);
    downloadJson(createPromptPresetExport({ [activeId]: currentPreset }), `memorytable-novelai-prompt-preset-${safeFileName(activeId)}.json`);
}

function exportAllPromptPresets(api) {
    const settings = api.getSettings();
    const presets = getPromptPresets(settings);
    const activeId = getActivePromptPresetId(settings, presets);
    const currentPreset = createPromptPresetFromSettings(settings);
    downloadJson(createPromptPresetExport({ ...presets, [activeId]: currentPreset }), 'memorytable-novelai-prompt-presets-all.json');
}

async function importPromptPresets(api) {
    const file = await pickFile('.json,application/json');
    if (!file) return;
    try {
        if (file.size > 4 * 1024 * 1024) throw new Error('提示词预设文件超过 4 MiB 上限');
        const text = await file.text();
        const data = JSON.parse(text);
        const imported = normalizeImportedPromptPresets(data);
        const importedNames = Object.keys(imported);
        if (importedNames.length === 0) throw new Error('没有找到可导入的提示词预设');

        const settings = api.getSettings();
        const presets = getPromptPresets(settings);
        const newCount = importedNames.filter(name => !Object.hasOwn(presets, name)).length;
        const nextId = importedNames[0];
        api.updateSettings({
            novelAiPromptPresetId: nextId,
            novelAiPromptPresets: { ...presets, ...imported },
            ...promptPresetToSettings(imported[nextId]),
        });
        api.render?.();
        showToast('success', `已导入 ${importedNames.length} 个提示词预设，其中 ${newCount} 个是新增预设`);
    } catch (error) {
        console.error('[MemoryTable][NovelAI] 提示词预设导入失败:', error);
        showToast('error', `导入失败：${error.message || error}`);
    }
}

function normalizeImportedPromptPresets(data) {
    if (data?.type !== PROMPT_PRESET_EXPORT_TYPE || data.version !== 1) {
        throw new TypeError('提示词预设文件必须使用当前导出格式');
    }
    return readPromptPresets(data.presets, { requireDefault: false });
}

function createPromptPresetExport(presets) {
    return {
        version: 1,
        type: PROMPT_PRESET_EXPORT_TYPE,
        presets,
    };
}

function isPromptPresetDirty(currentPreset, savedPreset) {
    const current = normalizePromptPreset(currentPreset);
    const saved = normalizePromptPreset(savedPreset);
    return !arePromptPresetsEqual(current, saved);
}

function arePromptPresetsEqual(left, right) {
    return NOVELAI_PROMPT_PRESET_COMPARE_KEYS.every(key => left[key] === right[key]);
}

function normalizePromptPresetName(name) {
    return String(name ?? '').trim().replace(/[\\/:*?"<>|]/g, '_');
}

function downloadJson(data, filename) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
}

function safeFileName(name) {
    return normalizePromptPresetName(name).replace(/\s+/g, '_') || 'preset';
}

function pickFile(accept) {
    return new Promise(resolve => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = accept;
        input.addEventListener('cancel', () => resolve(null), { once: true });
        input.addEventListener('change', () => resolve(input.files?.[0] || null), { once: true });
        input.click();
    });
}

function showToast(type, message) {
    notify(type, message, 'MemoryTable');
}
