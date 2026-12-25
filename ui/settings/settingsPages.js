export const SETTINGS_PAGES = Object.freeze({
    main: { title: '设置总览', parent: null, view: 'settings', load: () => import('./pages/mainSettingsPage.js') },
    injection: { title: '提示词注入', parent: 'main', view: 'settings', load: () => import('./pages/injectionSettingsPage.js') },
    template: { title: '人物表说明', parent: 'main', view: 'template' },
    'macro-settings': { title: '表格宏', parent: 'main', view: 'settings', load: () => import('./pages/macroSettingsPage.js') },
    'advanced-macros': { title: '高级文本宏', parent: 'macro-settings', section: 'macro-settings', view: 'settings', load: () => import('./pages/macroSettingsPage.js') },
    'advanced-row-macros': { title: '部位宏说明', parent: 'macro-settings', section: 'macro-settings', view: 'settings', load: () => import('./pages/macroSettingsPage.js') },
    'novelai-settings': { title: 'NovelAI 生图', parent: 'main', view: 'settings', load: () => import('./pages/novelAiSettingsPage.js') },
    'novelai-cache': { title: '缓存图片', parent: 'novelai-settings', section: 'novelai-settings', view: 'settings', load: () => import('./pages/novelAiCachePage.js') },
    'async-settings': { title: '异步处理', parent: 'main', view: 'settings', load: () => import('./pages/asyncSettingsPage.js') },
    'voice-settings': { title: '人物音色', parent: 'main', view: 'settings', load: () => import('./pages/voiceSettingsPage.js') },
    'voice-library': { title: '人物音色库', parent: 'voice-settings', section: 'voice-settings', view: 'settings', load: () => import('./pages/voiceSettingsPage.js') },
    'audio-cache': { title: '音频缓存', parent: 'voice-settings', section: 'voice-settings', view: 'settings', load: () => import('./pages/audioCachePage.js') },
    transfer: { title: '导入与导出', parent: 'main', view: 'settings', load: () => import('./pages/transferSettingsPage.js') },
    appearance: { title: '外观与配色', parent: 'main', view: 'settings', load: () => import('./pages/appearanceSettingsPage.js') },
    debug: { title: '运行日志', parent: 'main', view: 'debug' },
});

export const SETTINGS_SIDEBAR = Object.freeze([
    { title: '通用', items: [
        { page: 'main', icon: 'overview', label: '设置总览' },
        { page: 'appearance', icon: 'palette', label: '外观与配色' },
        { page: 'template', icon: 'table', label: '人物表说明' },
        { page: 'injection', icon: 'prompt', label: '提示词注入' },
    ] },
    { title: '模型与生成', items: [
        { page: 'macro-settings', icon: 'macro', label: '表格宏' },
        { page: 'voice-settings', icon: 'voice', label: '人物音色' },
        { page: 'async-settings', icon: 'workflow', label: '异步处理' },
        { page: 'novelai-settings', icon: 'image', label: 'NovelAI 生图' },
    ] },
    { title: '数据与诊断', items: [
        { page: 'transfer', icon: 'transfer', label: '导入与导出' },
        { page: 'debug', icon: 'logs', label: '运行日志' },
    ] },
]);
