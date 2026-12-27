/**
 * MemoryTable 调试视图 Module。
 *
 * 负责调试日志与异步错误请求记录的渲染和交互。
 *
 * @module ui/debugView
 */

import { getPipelineTrace, clearPipelineTrace } from '../../utils/pipelineTrace.js';
import { clearErrorRequestEntries, formatBytes, getErrorRequestEntries, getErrorRequestEntry } from '../../utils/errorRequestLogger.js';
import { copyTextToClipboard } from '../../utils/clipboard.js';
import { escapeHtml } from '../../utils/html.js';
import { renderButton, renderEmpty } from '../settings/settingsUi.js';
import { notify } from '../../utils/notifications.js';

let debugViewMode = 'logs';
let selectedErrorRequestId = null;

/**
 * 渲染调试日志视图。
 */
export function renderDebugView() {
    const container = document.getElementById('memorytable_debug_view');
    if (!container) return;

    if (debugViewMode === 'error-requests') {
        renderErrorRequestView(container);
        return;
    }

    const entries = getPipelineTrace();
    const rows = entries.map(({ timestamp, stage, ...details }) => `<div class="mt-log-entry">
        <time>${new Date(timestamp).toLocaleTimeString('zh-CN', { hour12: false })}</time><b>${escapeHtml(stage)}</b><span>${escapeHtml(JSON.stringify(details))}</span>
    </div>`).join('');
    const html = `${renderDebugToolbar(entries.length)}
        <div class="mt-card mt-debug-log-list">${rows || renderEmpty('暂无处理记录。生成、请求、图片与保存的阶段状态会自动记录。')}</div>`;

    container.innerHTML = html;

    const logList = container.querySelector('.mt-debug-log-list');
    if (logList) logList.scrollTop = logList.scrollHeight;
}

/** 两种记录共用的工具栏：左侧切换，右侧刷新和清空当前这一种。 */
function renderDebugToolbar(count) {
    const showsErrors = debugViewMode === 'error-requests';
    const prefix = showsErrors ? 'mt_error_requests' : 'mt_debug';
    return `<div class="mt-toolbar">
        <div class="mt-segments" role="group" aria-label="记录类型">
            <button type="button" id="mt_error_requests_back_btn" aria-pressed="${!showsErrors}">处理记录</button>
            <button type="button" id="mt_error_requests_btn" aria-pressed="${showsErrors}">错误请求</button>
        </div>
        <span>共 ${count} 条</span>
        <div class="mt-actions">${renderButton({ id: `${prefix}_refresh_btn`, label: '刷新' })}${renderButton({ id: `${prefix}_clear_btn`, label: '清空', kind: 'danger' })}</div>
    </div>`;
}

/**
 * 处理调试视图点击事件。
 *
 * @param {HTMLButtonElement} btn
 * @returns {Promise<boolean>} 是否已消费事件
 */
export async function handleDebugViewClick(btn) {
    if (btn.id === 'mt_debug_clear_btn') {
        clearPipelineTrace();
        renderDebugView();
        return true;
    }
    if (btn.id === 'mt_debug_refresh_btn') {
        renderDebugView();
        return true;
    }
    if (btn.id === 'mt_error_requests_btn') {
        debugViewMode = 'error-requests';
        selectedErrorRequestId = null;
        renderDebugView();
        return true;
    }
    if (btn.id === 'mt_error_requests_back_btn') {
        debugViewMode = 'logs';
        selectedErrorRequestId = null;
        renderDebugView();
        return true;
    }
    if (btn.id === 'mt_error_requests_refresh_btn') {
        renderDebugView();
        return true;
    }
    if (btn.id === 'mt_error_requests_clear_btn') {
        clearErrorRequestEntries();
        selectedErrorRequestId = null;
        renderDebugView();
        return true;
    }
    if (btn.id === 'mt_error_request_copy_btn') {
        const entry = getErrorRequestEntry(btn.dataset.errorRequestCopyId);
        if (!entry) {
            notify('warning', '错误请求记录不存在或已被清理', 'MemoryTable');
            return true;
        }
        await copyTextToClipboard(JSON.stringify(entry, null, 2));
        notify('success', '错误请求信息已复制', 'MemoryTable');
        return true;
    }

    const errorRequestItem = btn.closest?.('.mt-error-request-item[data-error-request-id]');
    if (errorRequestItem) {
        selectedErrorRequestId = errorRequestItem.dataset.errorRequestId;
        renderDebugView();
        return true;
    }

    return false;
}

function renderErrorRequestView(container) {
    let entries;
    try {
        entries = getErrorRequestEntries();
    } catch (error) {
        console.error('[MemoryTable] 错误请求日志读取失败:', error);
        container.innerHTML = `${renderDebugToolbar(0)}<p class="mt-empty" role="alert">错误请求日志读取失败：${escapeHtml(error.message)}</p>`;
        return;
    }
    const toolbar = renderDebugToolbar(entries.length);
    const note = '<p class="mt-note">异步绘图模型的失败请求记录，不包含 API Key 和 Base URL。</p>';
    if (entries.length === 0) {
        container.innerHTML = `${toolbar}<div class="mt-card">${renderEmpty('暂无错误请求。')}</div>${note}`;
        return;
    }
    const selected = entries.find(entry => entry.id === selectedErrorRequestId);
    container.innerHTML = `${toolbar}
        <div class="mt-error-request-layout">
            <div class="mt-card mt-error-request-list">${entries.map(entry => renderErrorRequestItem(entry, entry === selected)).join('')}</div>
            <div class="mt-card mt-error-request-detail">${selected ? renderErrorRequestDetail(selected) : renderEmpty('选择一条错误请求查看详情。')}</div>
        </div>${note}`;
}

function renderErrorRequestItem(entry, active) {
    const meta = [
        formatBytes(entry.sizeBytes),
        new Date(entry.timestamp).toLocaleString(),
        entry.response?.status ? `HTTP ${entry.response.status}` : entry.stage,
        entry.job?.attempt && `第 ${entry.job.attempt} 次`,
    ].filter(Boolean).join(' · ');
    return `<button type="button" class="mt-error-request-item" data-error-request-id="${escapeHtml(entry.id)}" aria-pressed="${active}">
        <strong>${escapeHtml(entry.error?.message || '未知错误')}</strong>
        <small>${escapeHtml(meta)}</small>
        <small>${escapeHtml(entry.filename || entry.id)}</small>
    </button>`;
}

function renderErrorRequestDetail(entry) {
    const sections = [
        ['基本信息', {
            id: entry.id,
            filename: entry.filename,
            time: new Date(entry.timestamp).toLocaleString(),
            source: entry.source,
            stage: entry.stage,
            size: formatBytes(entry.sizeBytes),
        }],
        ['Job', entry.job],
        ['错误', entry.error],
        ['请求', entry.request],
        ['响应', entry.response],
    ];

    const header = `<div class="mt-actions">${renderButton({
        id: 'mt_error_request_copy_btn', label: '复制全部信息', attrs: `data-error-request-copy-id="${escapeHtml(entry.id)}"`,
    })}</div>`;

    return header + sections.map(([title, value]) => {
        return `<details class="mt-error-request-section" open>
            <summary>${escapeHtml(title)}</summary>
            <pre>${escapeHtml(JSON.stringify(value ?? null, null, 2))}</pre>
        </details>`;
    }).join('');
}
