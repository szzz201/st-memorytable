import { renderButton, renderField, renderGroup } from '../settingsUi.js';
import { createMemoizedModuleLoader } from '../../../utils/optionalModuleLoader.js';

function renderTransferSettingsHtml() {
    return renderGroup({
        title: '个人设置',
        note: '包含个人设置、文本宏和已导入的异步请求预设。不包含固定表结构、部位映射、模型 URL 或 API Key。',
    },
    renderField({ label: '导出为文件', kind: 'actions' }, renderButton({ id: 'mt_export_all_settings', label: '导出设置' }))
        + renderField({ label: '从文件导入', kind: 'actions' }, renderButton({ id: 'mt_import_all_settings', label: '导入设置' })));
}

const importExportLoader = createMemoizedModuleLoader(() => import('../../importExport.js'));

export const page = {
    render(container) { container.innerHTML = renderTransferSettingsHtml(); },
    async click(event, ctx) {
        const btn = event.target?.closest?.('button');
        if (!btn) return false;
        if (btn.id === 'mt_export_all_settings') {
            const importExport = await importExportLoader.load();
            importExport.exportAllSettingsToFile();
            return true;
        }
        if (btn.id === 'mt_import_all_settings') {
            const importExport = await importExportLoader.load();
            await importExport.importAllSettingsFromFile({
                afterImport: () => ctx.navigate('main'),
            });
            return true;
        }
        return false;
    },
};
