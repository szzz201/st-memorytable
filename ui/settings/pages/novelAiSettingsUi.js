import { createSettingBindings } from '../settingBindings.js';
import { renderButton, renderField, renderGroup, renderInput, renderNumberField, renderPair, renderSelectField, renderSettingsLink, renderToggle } from '../settingsUi.js';
import { getNovelAiModelDefinition, isNovelAiV5Model, modelSupportsSmea, modelSupportsDynamicThresholding, modelSupportsTransparency, getNovelAiFixedNoiseSchedule, getNovelAiSamplerOptions, NOVELAI_SAMPLERS, NOVELAI_MODELS, NOVELAI_NOISE_SCHEDULES, NOVELAI_SIZE_PRESETS, NOVELAI_DEFAULT_POSITIONS } from '../../../image/novelai/novelAiSettings.js';
import { handlePromptPresetChange, handlePromptPresetClick } from './novelAiPromptPresetsUi.js';
import { renderNovelAiReferenceSettingsHtml, handleNovelAiReferenceSettingsChange, handleNovelAiReferenceSettingsClick } from './novelAiReferenceSettingsUi.js';
import { fetchNovelAiSubscriptionUsage, formatNovelAiSubscriptionUsage } from '../../../image/novelai/novelAiClient.js';
import { clearNovelAiCache } from '../../../image/runtime/imageCache.js';
import { getSettingDefinition } from '../../../settings/settingsSchema.js';
import { notify } from '../../../utils/notifications.js';

const settingBindings = createSettingBindings([
    { key: 'novelAiEnabled', id: 'mt_nai_enabled', event: 'change', read: 'checked' },
    { key: 'novelAiApiKey', id: 'mt_nai_api_key', event: 'blur', read: 'value' },
    { key: 'novelAiRequestTimeoutMs', id: 'mt_nai_request_timeout', event: 'blur', read: 'number', scale: 1000 },
    { key: 'novelAiSafeRetryCount', id: 'mt_nai_safe_retry_count', event: 'blur', read: 'number' },
    { key: 'novelAiModel', id: 'mt_nai_model', event: 'change', read: 'value', rerender: true },
    { key: 'novelAiSampler', id: 'mt_nai_sampler', event: 'change', read: 'value', rerender: true },
    { key: 'novelAiNoiseSchedule', id: 'mt_nai_schedule', event: 'change', read: 'value' },
    { key: 'novelAiSteps', id: 'mt_nai_steps', event: 'blur', read: 'number' },
    { key: 'novelAiScale', id: 'mt_nai_scale', event: 'blur', read: 'number' },
    { key: 'novelAiCfgRescale', id: 'mt_nai_cfg_rescale', event: 'blur', read: 'number' },
    { key: 'novelAiSeed', id: 'mt_nai_seed', event: 'blur', read: 'number' },
    { key: 'novelAiQualityToggle', id: 'mt_nai_quality', event: 'change', read: 'checked' },
    { key: 'novelAiSmea', id: 'mt_nai_smea', event: 'change', read: 'checked', rerender: true },
    { key: 'novelAiSmeaDyn', id: 'mt_nai_smea_dyn', event: 'change', read: 'checked' },
    { key: 'novelAiDynamicThresholding', id: 'mt_nai_decrisper', event: 'change', read: 'checked' },
    { key: 'novelAiVarietyBoost', id: 'mt_nai_variety', event: 'change', read: 'checked' },
    { key: 'novelAiTransparentBackground', id: 'mt_nai_transparent_background', event: 'change', read: 'checked', rerender: true },
    { key: 'novelAiStraightAlpha', id: 'mt_nai_straight_alpha', event: 'change', read: 'checked' },
    { key: 'novelAiUseCoords', id: 'mt_nai_use_coords', event: 'change', read: 'checked' },
    { key: 'novelAiDefaultPosition', id: 'mt_nai_default_position', event: 'change', read: 'value' },
    { key: 'novelAiPositiveQualityPreset', id: 'mt_nai_positive_quality', event: 'change', read: 'value' },
    { key: 'novelAiFixedPositivePrompt', id: 'mt_nai_fixed_positive', event: 'blur', read: 'value' },
    { key: 'novelAiFixedPositivePromptEnd', id: 'mt_nai_fixed_positive_end', event: 'blur', read: 'value' },
    { key: 'novelAiNegativePreset', id: 'mt_nai_negative_preset', event: 'change', read: 'value', rerender: true },
    { key: 'novelAiFixedNegativePrompt', id: 'mt_nai_fixed_negative', event: 'blur', read: 'value' },
    { key: 'novelAiVibeTransferEnabled', id: 'mt_nai_vibe_enabled', event: 'change', read: 'checked' },
    { key: 'novelAiNormalizeReferenceStrength', id: 'mt_nai_normalize_refs', event: 'change', read: 'checked' },
    { key: 'novelAiCharacterReferenceEnabled', id: 'mt_nai_char_ref_enabled', event: 'change', read: 'checked' },
]);

export function renderNovelAiSettingsHtml(settings) {
    const definition = getNovelAiModelDefinition(settings.novelAiModel);
    const v5Model = isNovelAiV5Model(settings.novelAiModel);
    const supportsSmea = modelSupportsSmea(settings.novelAiModel, settings.novelAiSampler);
    const supportsSmeaDyn = supportsSmea && settings.novelAiSmea;
    const supportsDynamicThresholding = modelSupportsDynamicThresholding(settings.novelAiModel);
    const supportsTransparency = modelSupportsTransparency(settings.novelAiModel);
    const fixedNoiseSchedule = getNovelAiFixedNoiseSchedule(settings.novelAiModel);
    const supportedSamplers = new Set(getNovelAiSamplerOptions(settings.novelAiModel).map(option => option.value));
    const samplerOptions = NOVELAI_SAMPLERS.map(option => supportedSamplers.has(option.value)
        ? option
        : { ...option, disabled: true, label: `${option.label}（当前模型不支持）` });
    const { vertical, square, landscape } = NOVELAI_SIZE_PRESETS;

    const service = renderGroup({
        title: 'NovelAI 服务',
        note: '使用 NovelAI 官方服务。只有 NovelAI 明确拒绝且尚未开始生成时才自动重试。',
    },
    renderToggle({
        id: 'mt_nai_enabled', label: '启用 NovelAI 生图', checked: settings.novelAiEnabled,
        hint: '关闭后不再请求新图片，已有图片仍可查看。',
    })
        + renderField({ id: 'mt_nai_api_key', label: 'API Key' },
            renderInput({ id: 'mt_nai_api_key', type: 'password', value: settings.novelAiApiKey || '' })
            + renderButton({ id: 'mt_nai_check_subscription', label: '查询额度' }))
        + renderNumberSetting('mt_nai_safe_retry_count', '自动重试', settings, { hint: '0 = 关闭', unit: '次' })
        + renderNumberSetting('mt_nai_request_timeout', '请求总超时', settings, { unit: '秒' })
        + renderField({ label: '缓存图片', kind: 'actions' },
            renderButton({ id: 'mt_nai_open_cache', label: '查看', attrs: 'data-mt-settings-page="novelai-cache"' })
            + renderButton({ id: 'mt_nai_clear_cache', label: '清空', kind: 'danger' })));

    const parameters = renderGroup({
        title: '模型与生成参数',
        note: [
            `每张图的尺寸由 Scene Composition 指定：<code>vertical|</code> ${vertical.width}×${vertical.height}，<code>square|</code> ${square.width}×${square.height}，<code>landscape|</code> ${landscape.width}×${landscape.height}。`,
            v5Model && 'V5 官网推荐值：Euler Ancestral、23 Steps、Prompt Guidance 7；噪点表由 V5 固定为 Karras。',
        ],
    },
    renderSelectField({ id: 'mt_nai_model', label: '模型', value: settings.novelAiModel, options: NOVELAI_MODELS })
        + renderSelectField({ id: 'mt_nai_sampler', label: '采样方法', value: settings.novelAiSampler, options: samplerOptions })
        + renderSelectField({
            id: 'mt_nai_schedule', label: '噪点表', options: NOVELAI_NOISE_SCHEDULES,
            value: fixedNoiseSchedule || settings.novelAiNoiseSchedule, disabled: Boolean(fixedNoiseSchedule),
        })
        + renderPair(
            renderNumberSetting('mt_nai_steps', 'Steps', settings),
            renderNumberSetting('mt_nai_seed', 'Seed', settings, { hint: '0 或 -1 = 随机' }),
        )
        + renderPair(
            renderNumberSetting('mt_nai_scale', 'Prompt Guidance', settings, { step: 0.1, max: definition.maxGuidance }),
            renderNumberSetting('mt_nai_cfg_rescale', 'Guidance Rescale', settings, { step: 0.01 }),
        ));

    const toggles = [
        { id: 'mt_nai_quality', label: '质量开关', checked: settings.novelAiQualityToggle !== false },
        { id: 'mt_nai_variety', label: '多样性', checked: settings.novelAiVarietyBoost !== false },
        { id: 'mt_nai_smea', label: 'SMEA', checked: settings.novelAiSmea !== false, supported: supportsSmea },
        { id: 'mt_nai_smea_dyn', label: 'SMEA DYN', checked: supportsSmeaDyn && settings.novelAiSmeaDyn, disabled: !supportsSmeaDyn, supported: supportsSmea },
        { id: 'mt_nai_transparent_background', label: '透明背景（V5）', checked: settings.novelAiTransparentBackground === true, supported: supportsTransparency },
        { id: 'mt_nai_straight_alpha', label: 'Straight Alpha', checked: settings.novelAiStraightAlpha === true, supported: supportsTransparency },
        { id: 'mt_nai_decrisper', label: 'Dynamic Thresholding', checked: settings.novelAiDynamicThresholding !== false, supported: supportsDynamicThresholding },
        { id: 'mt_nai_use_coords', label: '启用角色坐标', checked: settings.novelAiUseCoords !== false },
    ];
    const visible = toggles.filter(({ supported = true }) => supported).map(renderToggle);
    const unsupported = toggles.filter(({ supported = true }) => !supported).map(({ label }) => label);
    const options = renderGroup({
        title: '画面辅助参数',
        note: [
            definition.supportsCoords
                ? `当前模型支持最多 ${definition.maxCharacters} 个人物的独立提示词与负面词。指定坐标时，未填写位置的人物使用默认位置。`
                : '当前模型将人物提示词和人物 UC 分别合入全局正向与负面提示词，不支持人物坐标。',
            unsupported.length && `当前模型或采样方法不支持，已隐藏：${unsupported.join('、')}。`,
        ],
    },
    Array.from({ length: Math.ceil(visible.length / 2) }, (_, index) => renderPair(...visible.slice(index * 2, index * 2 + 2))).join('')
        + renderSelectField({ id: 'mt_nai_default_position', label: '默认位置', value: settings.novelAiDefaultPosition || 'none', options: NOVELAI_DEFAULT_POSITIONS }));

    const prompts = renderGroup({}, renderSettingsLink({
        page: 'novelai-prompts', icon: 'prompt', label: '固定提示词', detail: settings.novelAiPromptPresetId,
    }));

    return service + prompts + parameters + options + renderNovelAiReferenceSettingsHtml(settings);
}

export function handleNovelAiSettingsChange(e, api) {
    const el = e.target;
    const binding = getNovelAiSettingBinding(el, 'change');
    if (binding) {
        try {
            api.updateSettings({ [binding.key]: settingBindings.read(el, binding) });
        } catch (error) {
            if (el.tagName === 'SELECT') el.value = api.getSettings()[binding.key];
            throw error;
        }
        if (binding.rerender) api.render?.();
        return true;
    }

    if (handlePromptPresetChange(el, api)) {
        return true;
    }

    if (handleNovelAiReferenceSettingsChange(el, api)) {
        return true;
    }
    return false;
}

export function handleNovelAiSettingsBlur(e, api) {
    const el = e.target;
    const binding = getNovelAiSettingBinding(el, 'blur');
    if (binding) {
        settingBindings.save(el, binding, api);
        return true;
    }
    return false;
}

function getNovelAiSettingBinding(el, event) {
    const binding = settingBindings.find(el?.id, event);
    return binding;
}

export async function handleNovelAiSettingsClick(e, api) {
    const btn = e.target.closest?.('button');
    if (!btn) return false;

    if (btn.id === 'mt_nai_check_subscription') {
        const apiKeyInput = btn.closest('.mt-field').querySelector('#mt_nai_api_key');
        const liveApiKey = apiKeyInput.value.trim();
        if (!liveApiKey) {
            showToast('warning', '请先填写 NovelAI API Key');
            return true;
        }

        const originalHtml = btn.innerHTML;
        btn.disabled = true;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 查询中…';
        const ownsResult = () => api.isCurrent() && btn.isConnected
            && apiKeyInput.value.trim() === liveApiKey && api.getSettings().novelAiApiKey.trim() === liveApiKey;
        try {
            const subscription = await fetchNovelAiSubscriptionUsage({ apiKey: liveApiKey });
            if (ownsResult()) showNovelAiSubscriptionToast(subscription);
        } catch (error) {
            console.error('[MemoryTable][NovelAI] 查询订阅额度失败:', error);
            if (ownsResult()) showToast('error', `查询 NovelAI 额度失败：${error.message}`);
        } finally {
            if (btn.isConnected) {
                btn.disabled = false;
                btn.innerHTML = originalHtml;
            }
        }
        return true;
    }

    if (btn.id === 'mt_nai_clear_cache') {
        if (globalThis.confirm && !globalThis.confirm('确定清空 MemoryTable 的全部已保存图片？此操作不能恢复，但不会修改聊天正文。')) return true;
        await clearNovelAiCache();
        showToast('success', '已清空 MemoryTable 已保存图片');
        api.render?.();
        return true;
    }

    if (await handlePromptPresetClick(btn, api)) {
        return true;
    }

    if (await handleNovelAiReferenceSettingsClick(e, api)) {
        return true;
    }

    return false;
}

function renderNumberSetting(id, label, settings, { step = 1, max, hint, unit } = {}) {
    const { key, scale = 1 } = settingBindings.find(id, 'blur');
    const definition = getSettingDefinition(key);
    const upper = max ?? definition.max;
    return renderNumberField({
        id, label, hint, unit, step, value: settings[key] / scale,
        min: definition.min / scale, max: upper === undefined ? undefined : upper / scale, attrs: 'required',
    });
}

function showNovelAiSubscriptionToast(subscription) {
    const info = formatNovelAiSubscriptionUsage(subscription);
    showToast('success', [
        `订阅信息：${info.subscription}`,
        `当前 V5 免费额度：${formatPercent(info.percent)}`,
        `状态：${info.status}`,
        `每恢复 1% 所需时间：${info.refill}`,
    ].join('\n'));
}

function formatPercent(value) {
    return `${Number(value.toFixed(2))}%`;
}

function showToast(type, message) {
    notify(type, message, 'MemoryTable NovelAI');
}
