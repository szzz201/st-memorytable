/**
 * NovelAI 参考图设置 UI Module。
 *
 * 这个 Module 负责角色参考图与 Vibe Transfer 的渲染、资源写入、重新编码、
 * 导入和删除。主 NovelAI 设置面板只转交 reference 相关 DOM 事件。
 *
 * @module imageGen/novelAiReferenceSettingsUi
 */

import {
    getModelEncodingKey,
    NOVELAI_REFERENCE_TYPES,
    NOVELAI_VIBE_MODELS,
    isNovelAiV4Model,
    isNovelAiV3Model,
    modelSupportsCharacterReference,
    modelSupportsVibeTransfer,
    resolveNovelAiVibeModel,
} from '../../../image/novelai/novelAiSettings.js';
import { escapeHtml } from '../../../utils/html.js';
import { renderButton, renderEmpty, renderField, renderGroup, renderIconButton, renderNumberField, renderSelectField, renderToggle, settingsIcon } from '../settingsUi.js';
import { createVibeEncodingBinding, getVibeReferenceProblem } from '../../../image/novelai/novelAiReferenceModel.js';
import { encodeVibeImage } from '../../../image/novelai/novelAiClient.js';
import { createId, createThumbnail, deleteNovelAiAsset, getNovelAiAsset, processReferenceImage, putNovelAiAsset, readFileAsDataUrl } from '../../../image/novelai/novelAiAssetStore.js';
import { notify } from '../../../utils/notifications.js';

const encodingInFlight = new Set();

export function renderNovelAiReferenceSettingsHtml(settings) {
    return renderCharacterReferenceSettings(settings) + renderVibeTransferSettings(settings);
}

export function handleNovelAiReferenceSettingsChange(el, api) {
    const charItem = el.closest?.('.memorytable-nai-ref-item[data-kind="char"]');
    if (charItem) {
        updateReferenceArrayItem('novelAiCharacterReferences', charItem.dataset.id, api, item => updateItemFromElement(item, el));
        return true;
    }

    const vibeItem = el.closest?.('.memorytable-nai-ref-item[data-kind="vibe"]');
    if (vibeItem) {
        updateReferenceArrayItem('novelAiVibeReferences', vibeItem.dataset.id, api, item => updateItemFromElement(item, el));
        return true;
    }

    return false;
}

export async function handleNovelAiReferenceSettingsClick(e, api) {
    const btn = e.target.closest?.('button');
    if (!btn) return false;

    if (btn.id === 'mt_nai_add_char_ref') {
        await addCharacterReference(api);
        return true;
    }
    if (btn.id === 'mt_nai_add_vibe_ref') {
        await addVibeReference(api);
        return true;
    }
    if (btn.id === 'mt_nai_import_vibe_file') {
        await importVibeFile(api);
        return true;
    }
    if (btn.classList.contains('mt_nai_reencode_vibe')) {
        await reencodeVibeReference(btn.dataset.id, api, btn);
        return true;
    }
    if (btn.classList.contains('mt_nai_delete_char_ref')) {
        await deleteCharacterReference(btn.dataset.id, api);
        return true;
    }
    if (btn.classList.contains('mt_nai_delete_vibe_ref')) {
        await deleteVibeReference(btn.dataset.id, api);
        return true;
    }

    return false;
}

function renderCharacterReferenceSettings(settings) {
    const supported = modelSupportsCharacterReference(settings.novelAiModel);
    return renderGroup({ title: '角色参考图', note: supported ? '' : '当前模型不支持角色参考，生成时会自动跳过。' },
        renderToggle({
            id: 'mt_nai_char_ref_enabled', label: '启用角色参考图', hint: '仅 V4.5 模型可用',
            checked: settings.novelAiCharacterReferenceEnabled, disabled: !supported,
        })
        + renderField({ label: '参考图', kind: 'actions' },
            renderButton({ id: 'mt_nai_add_char_ref', label: '添加图片', attrs: supported ? '' : 'disabled' }))
        + renderReferenceList(settings.novelAiCharacterReferences || [], 'char'));
}

function renderVibeTransferSettings(settings) {
    const supported = modelSupportsVibeTransfer(settings.novelAiModel);
    const supportsNormalize = supported && isNovelAiV4Model(settings.novelAiModel);
    const disabled = supported ? '' : 'disabled';
    return renderGroup({ title: '氛围转移（Vibe Transfer）', note: supported ? '' : '当前模型不支持 Vibe Transfer，生成时会自动跳过。' },
        renderToggle({ id: 'mt_nai_vibe_enabled', label: '启用氛围转移', checked: settings.novelAiVibeTransferEnabled, disabled: !supported })
        + renderToggle({
            id: 'mt_nai_normalize_refs', label: '归一化参考强度', hint: 'V4 及以上模型可用',
            checked: settings.novelAiNormalizeReferenceStrength, disabled: !supportsNormalize,
        })
        + renderField({ label: '参考图', kind: 'actions' },
            renderButton({ id: 'mt_nai_add_vibe_ref', label: '添加图片', attrs: disabled })
            + renderButton({ id: 'mt_nai_import_vibe_file', label: '导入 .naiv4vibe', attrs: disabled }))
        + renderReferenceList(settings.novelAiVibeReferences || [], 'vibe'));
}

const EMPTY_REFERENCES = { char: renderEmpty('暂无角色参考图。'), vibe: renderEmpty('暂无氛围参考图。') };

function renderReferenceList(refs, kind) {
    return `<div class="memorytable-nai-ref-list" data-kind="${kind}">${refs.map((ref, index) => renderReferenceItem(ref, index, kind)).join('') || EMPTY_REFERENCES[kind]}</div>`;
}

function renderReferenceItem(ref, index, kind) {
    const isChar = kind === 'char';
    const id = escapeHtml(ref.id);
    const fieldId = name => `mt_${id}_${name}`;
    const withoutImage = !ref.imageAssetId;
    const fields = isChar
        ? renderSelectField({ id: fieldId('type'), className: 'mt_nai_char_type', label: '类型', value: ref.type, options: NOVELAI_REFERENCE_TYPES })
        : renderSelectField({ id: fieldId('model'), className: 'mt_nai_vibe_model', label: '适用模型', value: ref.model, options: NOVELAI_VIBE_MODELS, disabled: withoutImage })
            + renderNumberField({
                id: fieldId('info'), className: 'mt_nai_vibe_info', label: '信息提取',
                value: Number(ref.informationExtracted ?? 1), min: 0, max: 1, step: 0.01, attrs: withoutImage ? 'disabled' : '',
            });
    const encoding = isChar ? '' : renderField(
        { label: `<span class="memorytable-nai-ref-badge">${escapeHtml(getReferenceStatus(ref))}</span>`, kind: 'actions' },
        renderButton({
            label: '重新处理', className: 'mt_nai_reencode_vibe',
            attrs: `data-id="${id}" title="${withoutImage ? '此编码没有附带原图' : '按当前参数处理原图'}" ${canReencode(ref) ? '' : 'disabled'}`,
        }),
    );
    return `<div class="memorytable-nai-ref-item" data-kind="${kind}" data-id="${id}">
        <div class="memorytable-nai-ref-thumb">${ref.thumbnail ? `<img src="${escapeHtml(ref.thumbnail)}" alt="">` : settingsIcon('image')}</div>
        <div class="memorytable-nai-ref-fields">
            <div class="memorytable-nai-ref-title">
                <strong>${escapeHtml(ref.name || `${isChar ? '角色参考' : '氛围参考'} #${index + 1}`)}</strong>
                ${renderIconButton({ icon: 'trash', label: '删除', className: isChar ? 'mt_nai_delete_char_ref' : 'mt_nai_delete_vibe_ref', attrs: `data-id="${id}"` })}
            </div>
            ${renderToggle({ id: fieldId('enabled'), className: 'mt_nai_ref_enabled', label: '启用', checked: ref.enabled !== false })}
            ${fields}
            ${renderNumberField({ id: fieldId('strength'), className: 'mt_nai_ref_strength', label: '强度', value: Number(ref.strength ?? 0.6), min: 0, max: 1, step: 0.01 })}
            ${encoding}
        </div>
    </div>`;
}

function getReferenceStatus(ref) {
    return getVibeReferenceProblem(ref) || (isNovelAiV3Model(ref.model) ? '使用图片，无需编码' : '已处理');
}

function canReencode(ref) {
    return !encodingInFlight.has(ref.id) && !isNovelAiV3Model(ref.model) && Boolean(ref.imageAssetId);
}

function refreshReferenceLists(api) {
    const settings = api.getSettings();
    for (const [kind, refs] of [['char', settings.novelAiCharacterReferences], ['vibe', settings.novelAiVibeReferences]]) {
        const list = document.querySelector(`.memorytable-nai-ref-list[data-kind="${kind}"]`);
        if (!list) continue;
        const rows = new Map([...list.querySelectorAll('.memorytable-nai-ref-item')].map(row => [row.dataset.id, row]));
        const ids = new Set(refs.map(ref => ref.id));
        for (const [id, row] of rows) if (!ids.has(id)) row.remove();
        list.querySelector('.mt-empty')?.remove();
        let previous = null;
        refs.forEach((ref, index) => {
            let row = rows.get(ref.id);
            if (!row) {
                const template = document.createElement('template');
                template.innerHTML = renderReferenceItem(ref, index, kind);
                row = template.content.firstElementChild;
            }
            const next = previous ? previous.nextElementSibling : list.firstElementChild;
            if (next !== row) list.insertBefore(row, next);
            previous = row;
            const values = {
                '.mt_nai_ref_strength': ref.strength,
                '.mt_nai_char_type': ref.type,
                '.mt_nai_vibe_model': ref.model,
                '.mt_nai_vibe_info': ref.informationExtracted,
            };
            for (const [selector, value] of Object.entries(values)) {
                const field = row.querySelector(selector);
                if (field && field !== document.activeElement) field.value = value;
            }
            row.querySelector('.mt_nai_ref_enabled').checked = ref.enabled !== false;
            if (kind === 'vibe') {
                row.querySelector('.mt_nai_reencode_vibe').disabled = !canReencode(ref);
                row.querySelector('.memorytable-nai-ref-badge').textContent = getReferenceStatus(ref);
            }
        });
        if (!refs.length) list.innerHTML = EMPTY_REFERENCES[kind];
    }
}

async function addCharacterReference(api) {
    const file = await pickFile('image/png,image/jpeg,image/webp');
    if (!file) return;
    const savedAssetIds = [];
    let settingsUpdated = false;
    try {
        showToast('info', '正在处理角色参考图…');
        const dataUrl = await readFileAsDataUrl(file);
        const thumbnail = await createThumbnail(dataUrl);
        const processedBase64 = await processReferenceImage(dataUrl);
        const original = await putTrackedNovelAiAsset(savedAssetIds, { id: createId('char_original'), kind: 'char-original', data: dataUrl, name: file.name });
        const processed = await putTrackedNovelAiAsset(savedAssetIds, { id: createId('char_processed'), kind: 'char-processed', data: processedBase64, name: `${file.name}.processed` });
        const refs = [...(api.getSettings().novelAiCharacterReferences || [])];
        refs.push({
            id: createId('char_ref'),
            name: file.name,
            enabled: true,
            type: 'character',
            strength: 0.6,
            assetId: original.id,
            processedAssetId: processed.id,
            thumbnail,
            createdAt: Date.now(),
        });
        api.updateSettings({ novelAiCharacterReferences: refs });
        settingsUpdated = true;
        refreshReferenceLists(api);
        showToast('success', '角色参考图已添加');
    } catch (error) {
        if (!settingsUpdated) await cleanupNovelAiAssets(savedAssetIds, '[MemoryTable][NovelAI] 清理角色参考资源失败');
        console.error('[MemoryTable][NovelAI] 添加角色参考失败:', error);
        showToast('error', `添加失败：${error.message || error}`);
    }
}

async function addVibeReference(api) {
    const settings = api.getSettings();
    const model = resolveNovelAiVibeModel(settings.novelAiModel);
    const rawVibe = isNovelAiV3Model(model);
    if (!rawVibe && !settings.novelAiApiKey.trim()) {
        showToast('warning', '请先填写 NovelAI API Key，再添加氛围参考图');
        return;
    }
    const file = await pickFile('image/png,image/jpeg,image/webp');
    if (!file) return;
    const savedAssetIds = [];
    let settingsUpdated = false;
    try {
        showToast('info', '正在处理氛围参考图…');
        const dataUrl = await readFileAsDataUrl(file);
        const thumbnail = await createThumbnail(dataUrl);
        const processedBase64 = await processReferenceImage(dataUrl);
        const encodedData = rawVibe ? null : await encodeVibeImage({
            apiKey: settings.novelAiApiKey,
            model,
            imageBase64: dataUrl,
            informationExtracted: 1,
            safeRetryCount: settings.novelAiSafeRetryCount,
        });
        const original = await putTrackedNovelAiAsset(savedAssetIds, { id: createId('vibe_original'), kind: 'vibe-original', data: dataUrl, name: file.name });
        const processed = await putTrackedNovelAiAsset(savedAssetIds, { id: createId('vibe_processed'), kind: 'vibe-processed', data: processedBase64, name: `${file.name}.processed` });
        const encodingAsset = rawVibe ? null : await putTrackedNovelAiAsset(savedAssetIds, { id: createId('vibe_encoding'), kind: 'vibe-encoding', data: encodedData, name: `${file.name}.${getModelEncodingKey(model)}` });
        const refs = [...api.getSettings().novelAiVibeReferences];
        refs.push({
            id: createId('vibe_ref'),
            name: file.name,
            enabled: true,
            model,
            informationExtracted: 1,
            strength: 0.6,
            imageAssetId: original.id,
            processedAssetId: processed.id,
            encoding: encodingAsset ? createVibeEncodingBinding(encodingAsset.id, { imageAssetId: original.id, model, informationExtracted: 1 }) : null,
            thumbnail,
            createdAt: Date.now(),
        });
        api.updateSettings({ novelAiVibeReferences: refs });
        settingsUpdated = true;
        refreshReferenceLists(api);
        showToast('success', '氛围参考图已添加');
    } catch (error) {
        if (!settingsUpdated) await cleanupNovelAiAssets(savedAssetIds, '[MemoryTable][NovelAI] 清理氛围参考资源失败');
        console.error('[MemoryTable][NovelAI] 添加 Vibe 失败:', error);
        showToast('error', `氛围参考图处理失败：${error.message || error}`);
    }
}

async function importVibeFile(api) {
    const file = await pickFile('.naiv4vibe,application/json');
    if (!file) return;
    const savedAssetIds = [];
    let settingsUpdated = false;
    try {
        const json = JSON.parse(await file.text());
        if (json.identifier !== 'novelai-vibe-transfer') throw new Error('不是有效的氛围参考文件');
        const model = resolveNovelAiVibeModel(json.importInfo?.model ?? api.getSettings().novelAiModel);
        const encodingKey = getModelEncodingKey(model);
        const modelEncodings = json.encodings?.[encodingKey];
        if (!modelEncodings) throw new Error(`氛围参考文件没有 ${model} 对应的编码`);
        const candidates = Object.values(modelEncodings);
        const requestedInfo = json.importInfo?.information_extracted;
        const selected = requestedInfo === undefined
            ? (candidates.length === 1 ? candidates[0] : null)
            : candidates.find(item => Number(item.params?.information_extracted) === Number(requestedInfo));
        if (!selected) throw new Error('氛围参考文件未指定唯一、匹配的信息提取参数');
        const informationExtracted = Number(selected.params?.information_extracted ?? requestedInfo);
        if (!Number.isFinite(informationExtracted) || informationExtracted < 0 || informationExtracted > 1) {
            throw new Error('氛围参考文件缺少有效的信息提取参数');
        }
        const encoding = typeof selected.encoding === 'string' ? selected.encoding : selected.encoding?.data;
        if (typeof encoding !== 'string' || !encoding) throw new Error('氛围参考文件缺少编码数据');

        const encodingAsset = await putTrackedNovelAiAsset(savedAssetIds, { id: createId('vibe_encoding'), kind: 'vibe-encoding', data: encoding, name: file.name });
        let imageAssetId = '';
        let processedAssetId = '';
        let thumbnail = json.thumbnail || '';
        if (json.image) {
            const imageData = String(json.image).startsWith('data:') ? json.image : `data:image/png;base64,${json.image}`;
            const original = await putTrackedNovelAiAsset(savedAssetIds, { id: createId('vibe_original'), kind: 'vibe-original', data: imageData, name: `${file.name}.image` });
            const processed = await putTrackedNovelAiAsset(savedAssetIds, { id: createId('vibe_processed'), kind: 'vibe-processed', data: await processReferenceImage(imageData), name: `${file.name}.processed` });
            imageAssetId = original.id;
            processedAssetId = processed.id;
            if (!thumbnail) thumbnail = await createThumbnail(imageData);
        }
        const refs = [...api.getSettings().novelAiVibeReferences];
        refs.push({
            id: createId('vibe_ref'),
            name: json.name || file.name,
            enabled: true,
            model,
            informationExtracted,
            strength: Number(json.importInfo?.strength ?? 0.6),
            imageAssetId,
            processedAssetId,
            encoding: createVibeEncodingBinding(encodingAsset.id, { imageAssetId, model, informationExtracted }),
            thumbnail,
            createdAt: Date.now(),
        });
        api.updateSettings({ novelAiVibeReferences: refs });
        settingsUpdated = true;
        refreshReferenceLists(api);
        showToast('success', '氛围参考文件已导入');
    } catch (error) {
        if (!settingsUpdated) await cleanupNovelAiAssets(savedAssetIds, '[MemoryTable][NovelAI] 清理导入的氛围参考资源失败');
        console.error('[MemoryTable][NovelAI] 导入 Vibe 失败:', error);
        showToast('error', `导入失败：${error.message || error}`);
    }
}

async function reencodeVibeReference(id, api, button) {
    if (encodingInFlight.has(id)) return;
    encodingInFlight.add(id);
    const originalHtml = button.innerHTML;
    button.disabled = true;
    button.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 处理中…';
    let encodingAsset = null;
    let settingsUpdated = false;
    try {
        const settings = api.getSettings();
        const ref = { ...settings.novelAiVibeReferences[findReferenceIndex(settings.novelAiVibeReferences, id)] };
        const model = resolveNovelAiVibeModel(ref.model);
        if (isNovelAiV3Model(model)) throw new Error('V3 使用参考图片，无需编码');
        if (!settings.novelAiApiKey.trim()) throw new Error('请先填写 NovelAI API Key');
        const imageAsset = await getNovelAiAsset(ref.imageAssetId);
        if (!imageAsset?.data) throw new Error('此氛围参考没有原图，无法重新处理');
        const encodingKey = getModelEncodingKey(model);
        const currentReferences = () => {
            const refs = [...api.getSettings().novelAiVibeReferences];
            const index = findReferenceIndex(refs, id);
            const current = refs[index];
            if (['imageAssetId', 'model', 'informationExtracted'].some(key => current[key] !== ref[key]) || ['assetId', 'imageAssetId', 'model', 'informationExtracted'].some(key => current.encoding?.[key] !== ref.encoding?.[key])) {
                throw new Error('参考图或编码参数已更改，本次编码结果未提交');
            }
            return { refs, index, current };
        };
        const encoding = await encodeVibeImage({
            apiKey: settings.novelAiApiKey,
            model,
            imageBase64: imageAsset.data,
            informationExtracted: Number(ref.informationExtracted),
            safeRetryCount: settings.novelAiSafeRetryCount,
        });
        currentReferences();
        encodingAsset = await putNovelAiAsset({ id: createId('vibe_encoding'), kind: 'vibe-encoding', data: encoding, name: `${ref.name}.${encodingKey}` });
        const { refs, index, current } = currentReferences();
        refs[index] = { ...current, model, encoding: createVibeEncodingBinding(encodingAsset.id, { imageAssetId: ref.imageAssetId, model, informationExtracted: ref.informationExtracted }) };
        api.updateSettings({ novelAiVibeReferences: refs });
        settingsUpdated = true;
        showToast('success', '氛围参考已更新');
        if (ref.encoding?.assetId) {
            await cleanupNovelAiAssets([ref.encoding.assetId], '[MemoryTable][NovelAI] 清理旧 Vibe 编码失败');
        }
    } catch (error) {
        if (!settingsUpdated && encodingAsset) await cleanupNovelAiAssets([encodingAsset.id], '[MemoryTable][NovelAI] 清理新 Vibe 编码失败');
        console.error('[MemoryTable][NovelAI] 重新编码 Vibe 失败:', error);
        showToast('error', `更新失败：${error.message}`);
    } finally {
        encodingInFlight.delete(id);
        if (button.isConnected) {
            button.disabled = false;
            button.innerHTML = originalHtml;
        }
        refreshReferenceLists(api);
    }
}

async function deleteCharacterReference(id, api) {
    if (!confirm('确定删除这张角色参考图吗？删除后不能恢复。')) return;
    const refs = [...api.getSettings().novelAiCharacterReferences];
    const [removed] = refs.splice(findReferenceIndex(refs, id), 1);
    api.updateSettings({ novelAiCharacterReferences: refs });
    refreshReferenceLists(api);
    await deleteAssetsForRef(removed, ['assetId', 'processedAssetId']);
}

async function deleteVibeReference(id, api) {
    if (!confirm('确定删除这张氛围参考图吗？删除后不能恢复。')) return;
    const refs = [...api.getSettings().novelAiVibeReferences];
    const [removed] = refs.splice(findReferenceIndex(refs, id), 1);
    api.updateSettings({ novelAiVibeReferences: refs });
    refreshReferenceLists(api);
    await cleanupNovelAiAssets([removed.imageAssetId, removed.processedAssetId, removed.encoding?.assetId], '[MemoryTable][NovelAI] 删除氛围资源失败');
}

async function deleteAssetsForRef(ref, keys) {
    if (!ref) return;
    await cleanupNovelAiAssets(keys.map(key => ref[key]).filter(Boolean), '[MemoryTable][NovelAI] 删除参考资源失败');
}

async function putTrackedNovelAiAsset(savedAssetIds, asset) {
    const record = await putNovelAiAsset(asset);
    if (record?.id) savedAssetIds.push(record.id);
    return record;
}

async function cleanupNovelAiAssets(assetIds, logPrefix) {
    const uniqueIds = [...new Set((assetIds || []).filter(Boolean))];
    for (const id of uniqueIds) {
        try {
            await deleteNovelAiAsset(id);
        } catch (error) {
            console.error(`${logPrefix}: ${id}`, error);
            showToast('error', `${logPrefix.replace('[MemoryTable][NovelAI] ', '')}：${error.message}`);
        }
    }
}

function updateReferenceArrayItem(settingsKey, id, api, updater) {
    const items = [...api.getSettings()[settingsKey]];
    const index = findReferenceIndex(items, id);
    const current = items[index];
    const next = updater({ ...current });
    if (areReferenceItemsEqual(current, next)) return;
    items[index] = next;
    api.updateSettings({ [settingsKey]: items });
    refreshReferenceLists(api);
}

function updateItemFromElement(item, el) {
    if (el.classList.contains('mt_nai_ref_enabled')) item.enabled = el.checked;
    if (el.classList.contains('mt_nai_ref_strength')) item.strength = clamp01(Number(el.value));
    if (el.classList.contains('mt_nai_char_type')) item.type = el.value;
    if (el.classList.contains('mt_nai_vibe_model')) item.model = el.value;
    if (el.classList.contains('mt_nai_vibe_info')) item.informationExtracted = clamp01(Number(el.value));
    return item;
}

function pickFile(accept) {
    return new Promise(resolve => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = accept;
        input.addEventListener('cancel', () => resolve(null), { once: true });
        input.addEventListener('change', event => resolve(event.target.files?.[0] || null), { once: true });
        input.click();
    });
}

function clamp01(value) {
    if (!Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(1, value));
}

function findReferenceIndex(items, id) {
    const index = items.findIndex(item => item.id === id);
    if (index < 0) throw new Error(`参考图 ${id} 已被删除`);
    return index;
}

function areReferenceItemsEqual(left, right) {
    if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return left === right;

    const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
    for (const key of keys) {
        if (!Object.is(left[key], right[key])) return false;
    }
    return true;
}

function showToast(type, message) {
    notify(type, message, 'MemoryTable NovelAI');
}
