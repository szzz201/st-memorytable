import { requestChatSave } from '../../../host/chatPersistence.js';
import { getSettings, updateSettings } from '../../../settings/settings.js';
import { getSettingDefinition } from '../../../settings/settingsSchema.js';
import { getTtsAdapterOptions } from '../../../voice/model/adapterRegistry.js';
import { escapeHtml } from '../../../utils/html.js';
import { renderTextModelOptions, fetchGeneralModelList } from './generalModelSettings.js';
import {
    renderActionBar, renderButton, renderEditorGroup, renderEmpty, renderField, renderGroup, renderIconButton,
    renderInput, renderNumberField, renderOptions, renderSelectField, renderSettingsLink, renderToggle,
} from '../settingsUi.js';
import { fetchTtsModels } from '../../../voice/runtime/ttsModelClient.js';
import { getPrimaryTable } from '../../../table/tableManager.js';
import { findColumnIndexByKey } from '../../../table/model/tableSchema.js';
import { VOICE_CATEGORY_COLUMN_KEY, normalizeVoiceCategories } from '../../../voice/model/characterVoices.js';
import { getCharacterVoiceBindings, syncCharacterVoiceBindings } from '../../../table/characterVoiceStore.js';
import { normalizeRowName } from '../../../table/model/tableIdentityIndex.js';
import { updateVoiceConcurrency } from '../../../voice/voiceRuntimeBridge.js';
import { notify } from '../../../utils/notifications.js';
import { DEFAULT_SPEAKER_CONTEXT_CHARACTERS, DEFAULT_SPEAKER_RECOGNITION_PROMPT } from '../../../voice/model/speakerRecognitionPrompt.js';

const TTS_SETTING_KEYS = ['voiceEnabled', 'voiceQuotePairs', 'ttsAdapter', 'ttsBaseUrl', 'ttsApiKey', 'ttsModel', 'ttsMaxConcurrency', 'speakerRecognitionModel', 'speakerContextCharacters', 'speakerRecognitionPrompt'];

let ttsDraft = null;
let savedTtsForm = '';

let modelList = null;

function resetTtsSettingsDraft() {
    ttsDraft = null;
}

function renderVoiceSettingsHtml(subView) {
    if (subView === 'voice-library') return renderVoiceLibraryHtml();
    ttsDraft ??= Object.fromEntries(TTS_SETTING_KEYS.map(key => [key, getSettings()[key]]));
    const contextLimits = getSettingDefinition('speakerContextCharacters');
    const hasModels = matchesModelConnection(ttsDraft);
    const adapters = getTtsAdapterOptions();
    return `<div id="mt_tts_settings_editor" class="mt-page">`
        + renderGroup({},
            renderToggle({
                id: 'mt_voiceEnabled', label: '启用人物语音', checked: ttsDraft.voiceEnabled,
                hint: '关闭后不再为新对白生成语音，已有语音仍可播放。',
            })
            + renderField({
                id: 'mt_voiceQuotePairs', label: '对话引号',
                hint: '每组由开头和结尾两个引号组成，可自行增删。',
            }, renderInput({ id: 'mt_voiceQuotePairs', value: ttsDraft.voiceQuotePairs.join(' '), attrs: 'placeholder="「」 『』"' })))
        + renderGroup({ title: '语音模型' },
            renderSelectField({
                id: 'mt_ttsAdapter', label: '接口方案', hidden: adapters.length === 1, value: ttsDraft.ttsAdapter,
                options: adapters.map(({ id, label }) => ({ value: id, label })),
            })
            + renderField({ id: 'mt_ttsBaseUrl', label: 'URL', hint: '服务基础地址' },
                renderInput({ id: 'mt_ttsBaseUrl', type: 'url', value: ttsDraft.ttsBaseUrl, attrs: 'placeholder="https://example.com"' }))
            + renderField({ id: 'mt_ttsApiKey', label: 'API Key' },
                renderInput({ id: 'mt_ttsApiKey', type: 'password', value: ttsDraft.ttsApiKey }))
            + renderField({
                id: 'mt_ttsModel', label: '模型',
                hint: `<span id="mt_tts_model_status" role="status" aria-live="polite">${hasModels ? `已拉取 ${modelList.models.length} 个模型` : ''}</span>`,
            },
            renderInput({ id: 'mt_ttsModel', value: ttsDraft.ttsModel, attrs: 'placeholder="模型 ID"' })
                + renderButton({ id: 'mt_tts_fetch_models', label: '拉取模型' }))
            + renderField({ id: 'mt_ttsModelList', rowId: 'mt_tts_model_list_row', label: '已拉取模型', kind: 'select', hidden: !hasModels },
                `<select id="mt_ttsModelList">${renderTtsModelOptions(ttsDraft)}</select>`)
            + renderNumberField({
                id: 'mt_ttsMaxConcurrency', label: '最大并发量', hint: '同时进行的语音请求数，其余排队',
                value: ttsDraft.ttsMaxConcurrency, min: 1, attrs: 'required',
            }))
        + renderGroup({ title: '识别模型', note: 'URL 和 API Key 使用设置总览中的通用基础模型。' },
            renderField({ id: 'mt_speakerRecognitionModel', label: '模型' },
                `<select id="mt_speakerRecognitionModel">${renderTextModelOptions(getSettings(), ttsDraft.speakerRecognitionModel)}</select>`
                + renderButton({ id: 'mt_speakerFetchModels', label: '拉取模型' }))
            + renderNumberField({
                id: 'mt_speakerContextCharacters', label: '前文字数', unit: '字',
                hint: '从对白往前至少取这么多字，再补到完整的一句。越长越容易认对人，每句的费用也越高。',
                value: ttsDraft.speakerContextCharacters ?? DEFAULT_SPEAKER_CONTEXT_CHARACTERS,
                min: contextLimits.min, max: contextLimits.max, attrs: 'required',
            }))
        + renderEditorGroup({
            id: 'mt_speakerRecognitionPrompt', title: '识别提示词', rows: 9, value: ttsDraft.speakerRecognitionPrompt || DEFAULT_SPEAKER_RECOGNITION_PROMPT,
            actions: renderButton({ id: 'mt_speakerPromptReset', label: '恢复默认' }),
            note: [
                '没有改过时使用插件内置的提示词，并随插件更新；修改并保存后使用你的版本。',
                '{{renwuliebiao}} 发送时展开为当前人物名单。说话人还没进人物表时会先记下姓名，进表后再生成语音。',
                '只识别对话引号内带 [情绪] 标记的对白，识别时发送整句对白和它前面的正文。',
            ],
        })
        + renderGroup({ title: '音色与缓存' },
            renderSettingsLink({ page: 'voice-library', icon: 'people', label: '人物音色库', detail: `${getSettings().voiceCategories.length} 个分类` })
            + renderSettingsLink({ page: 'audio-cache', icon: 'storage', label: '音频缓存' }))
        + renderActionBar(renderButton({ id: 'mt_tts_save', label: '保存设置', kind: 'primary' }), '本页修改保存后生效。')
        + '</div>';
}

function matchesModelConnection(settings) {
    return modelList?.adapter === settings.ttsAdapter
        && modelList?.baseUrl === settings.ttsBaseUrl && modelList?.apiKey === settings.ttsApiKey;
}

function renderTtsModelOptions(settings) {
    const models = matchesModelConnection(settings) ? modelList.models : [];
    const selected = models.includes(settings.ttsModel) ? settings.ttsModel : '';
    return renderOptions([{ value: '', label: '请选择模型' }, ...models], selected);
}

function captureTtsDraft() {
    ttsDraft = Object.fromEntries(TTS_SETTING_KEYS.map(key => {
        const { value, checked } = document.getElementById(`mt_${key}`);
        if (key === 'voiceEnabled') return [key, checked];
        if (key === 'voiceQuotePairs') return [key, value.replace(/\s+/gu, '').match(/.{1,2}/gu) ?? []];
        if (key === 'ttsMaxConcurrency' || key === 'speakerContextCharacters') return [key, Number(value)];
        if (key === 'speakerRecognitionPrompt') return [key, value.trim() === DEFAULT_SPEAKER_RECOGNITION_PROMPT ? '' : value.trim()];
        return [key, value.trim()];
    }));
    return ttsDraft;
}

function handleTtsSettingsBlur(event) {
    if (!TTS_SETTING_KEYS.some(key => event.target.id === `mt_${key}`)) return false;
    captureTtsDraft();
    return true;
}

function handleTtsSettingsChange(event) {
    const field = event.target;
    if (field.id === 'mt_ttsModelList') {
        if (field.value) document.getElementById('mt_ttsModel').value = field.value;
        captureTtsDraft();
        return true;
    }
    if (!TTS_SETTING_KEYS.some(key => field.id === `mt_${key}`)) return false;
    captureTtsDraft();
    const matches = matchesModelConnection(ttsDraft);
    document.getElementById('mt_tts_model_list_row').hidden = !matches;
    document.getElementById('mt_ttsModelList').innerHTML = renderTtsModelOptions(ttsDraft);
    document.getElementById('mt_tts_model_status').textContent = matches ? `已拉取 ${modelList.models.length} 个模型` : '';
    return true;
}

async function fetchTtsModelList(button, { isCurrent }) {
    const settings = captureTtsDraft();
    const urlInput = document.getElementById('mt_ttsBaseUrl');
    if (!urlInput.reportValidity()) return;
    if (!settings.ttsBaseUrl) {
        notify('warning', '请先填写 TTS 的 URL');
        return;
    }
    const root = document.getElementById('mt_tts_settings_editor');
    const status = document.getElementById('mt_tts_model_status');
    const ownsResult = () => isCurrent() && root.isConnected
        && document.getElementById('mt_ttsAdapter').value === settings.ttsAdapter
        && document.getElementById('mt_ttsBaseUrl').value.trim() === settings.ttsBaseUrl
        && document.getElementById('mt_ttsApiKey').value.trim() === settings.ttsApiKey;
    button.disabled = true;
    button.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 拉取中…';
    status.textContent = '正在拉取模型…';
    try {
        const models = await fetchTtsModels({ adapter: settings.ttsAdapter, baseUrl: settings.ttsBaseUrl, apiKey: settings.ttsApiKey });
        if (!ownsResult()) return;
        modelList = { adapter: settings.ttsAdapter, baseUrl: settings.ttsBaseUrl, apiKey: settings.ttsApiKey, models };
        captureTtsDraft();
        document.getElementById('mt_ttsModelList').innerHTML = renderTtsModelOptions(ttsDraft);
        document.getElementById('mt_tts_model_list_row').hidden = false;
        status.textContent = models.length ? `已拉取 ${models.length} 个模型，请选择所需的 TTS 模型` : '接口未返回可用模型';
    } catch (error) {
        if (ownsResult()) {
            status.textContent = error.message;
            throw error;
        }
    } finally {
        button.disabled = false;
        button.textContent = '拉取模型';
    }
}

function renderVoiceLibraryHtml() {
    const categories = getSettings().voiceCategories;
    return `<div class="mt-page">
        <section class="mt-group">
            <header class="mt-group-header"><h3>分类与音色 ID</h3><div class="mt-actions">${renderButton({ id: 'mt_voice_add', label: '添加分类' })}</div></header>
            <div id="mt_voice_categories">${categories.map(renderCategory).join('')}</div>
            <p class="mt-note">人物建档时从所属类别随机选定一个音色 ID 并一直使用，修改音色池只影响尚未绑定的人物。</p>
        </section>`
        + renderGroup({ title: '当前聊天的人物音色' }, renderBindings(categories))
        + renderActionBar(renderButton({ id: 'mt_voice_save', label: '保存音色库', kind: 'primary' }), '分类修改保存后生效。')
        + '</div>';
}

function renderCategory({ name, voiceIds }) {
    return `<div class="mt-card mt-voice-category">
        <input class="mt-input mt-input-title" data-voice-category-name aria-label="分类名称" placeholder="分类名称" value="${escapeHtml(name)}" autocomplete="off" required>
        <small>${voiceIds.length} 个</small>
        ${renderIconButton({ icon: 'trash', label: '移除分类', attrs: 'data-voice-remove' })}
        <textarea class="mt-input" data-voice-ids aria-label="音色 ID 池" rows="3" placeholder="每行一个音色 ID" spellcheck="false">${escapeHtml(voiceIds.join('\n'))}</textarea>
    </div>`;
}

function renderBindings(categories) {
    const table = getPrimaryTable();
    if (!table) return renderEmpty('选择聊天后显示人物音色绑定。');
    const column = findColumnIndexByKey(table.columns, VOICE_CATEGORY_COLUMN_KEY);
    if (column < 0) return renderEmpty('人物表尚未配置人物音色列。');
    const bindings = new Map(getCharacterVoiceBindings().map(binding => [binding.name, binding]));
    if (table.rows.length === 0) return renderEmpty('当前聊天尚无人物档案。');
    return table.rows.map(row => {
        const name = normalizeRowName(row[0]);
        const binding = bindings.get(name);
        const category = row[column].trim();
        const pool = categories.find(entry => entry.name === category);
        const state = !category ? '未填写音色类别' : !pool ? '分类不在音色库中' : '分类音色池为空';
        return `<div class="mt-voice-binding">
            <strong>${escapeHtml(name)}</strong><span>${escapeHtml(binding ? binding.category : category || '未分类')}</span>
            ${binding ? `<code>${escapeHtml(binding.voiceId)}</code>` : `<small>未绑定：${state}</small>`}
        </div>`;
    }).join('');
}

async function handleVoiceSettingsClick(event, { pageId, render, isCurrent }) {
    const button = event.target.closest('button');
    if (!button) return false;
    if (pageId === 'voice-settings') {
        if (button.id === 'mt_tts_save') {
            if (!document.getElementById('mt_ttsBaseUrl').reportValidity()) return true;
            if (!document.getElementById('mt_ttsMaxConcurrency').reportValidity()) return true;
            if (!document.getElementById('mt_speakerContextCharacters').reportValidity()) return true;
            updateSettings(captureTtsDraft());
            savedTtsForm = JSON.stringify(ttsDraft);
            updateVoiceConcurrency(getSettings());
            notify('success', '语音与识别设置已保存');
            return true;
        }
        if (button.id === 'mt_speakerPromptReset') {
            document.getElementById('mt_speakerRecognitionPrompt').value = DEFAULT_SPEAKER_RECOGNITION_PROMPT;
            captureTtsDraft();
            notify('info', '已填入默认提示词，保存设置后生效');
            return true;
        }
        if (button.id === 'mt_tts_fetch_models') {
            await fetchTtsModelList(button, { isCurrent });
            return true;
        }
        if (button.id === 'mt_speakerFetchModels') {
            captureTtsDraft();
            await fetchGeneralModelList(button, {
                isCurrent,
                select: document.getElementById('mt_speakerRecognitionModel'),
                selectedModel: () => ttsDraft.speakerRecognitionModel,
            });
            return true;
        }
        return false;
    }
    const root = document.getElementById('mt_voice_categories');
    if (button.id === 'mt_voice_add') {
        root.insertAdjacentHTML('beforeend', renderCategory({ name: '', voiceIds: [] }));
        root.lastElementChild.querySelector('input').focus();
        return true;
    }
    if (button.hasAttribute('data-voice-remove')) {
        button.closest('.mt-voice-category').remove();
        return true;
    }
    if (button.id !== 'mt_voice_save') return false;
    updateSettings({ voiceCategories: normalizeVoiceCategories(readVoiceLibrary()) });
    const table = getPrimaryTable();
    if (table && syncCharacterVoiceBindings(table)) requestChatSave();
    await render();
    notify('success', '音色库已保存');
    return true;
}

function readVoiceLibrary() {
    return Array.from(document.getElementById('mt_voice_categories').children, card => ({
        name: card.querySelector('[data-voice-category-name]').value,
        voiceIds: card.querySelector('[data-voice-ids]').value.split(/\r?\n/).map(id => id.trim()).filter(Boolean),
    }));
}

/** 语音设置的草稿在本分区内一直保留，离开分区才会丢；音色库的修改离开页面就会丢。 */
function hasUnsavedChanges({ pageId, leavesSection }) {
    if (pageId === 'voice-settings') captureTtsDraft();
    const saved = getSettings().voiceCategories.map(({ name, voiceIds }) => ({ name, voiceIds }));
    return (pageId === 'voice-library' && JSON.stringify(readVoiceLibrary()) !== JSON.stringify(saved))
        || (leavesSection && ttsDraft !== null && JSON.stringify(ttsDraft) !== savedTtsForm);
}

export const page = {
    render(container, ctx) {
        const startsDraft = ctx.pageId === 'voice-settings' && ttsDraft === null;
        container.innerHTML = renderVoiceSettingsHtml(ctx.pageId);
        if (startsDraft) savedTtsForm = JSON.stringify(captureTtsDraft());
    },
    hasUnsavedChanges,
    click: handleVoiceSettingsClick,
    change(event, ctx) { return ctx.pageId === 'voice-settings' ? handleTtsSettingsChange(event) : false; },
    blur(event, ctx) { return ctx.pageId === 'voice-settings' ? handleTtsSettingsBlur(event) : false; },
    leaveSection: resetTtsSettingsDraft,
};
