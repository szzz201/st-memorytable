/**
 * MemoryTable — SillyTavern 人物表与绘图宏插件
 *
 * 入口文件：初始化插件 Module 与 SillyTavern 事件接入
 *
 * @module index
 */


import { registerMacros } from './prompt/macroProvider.js';
// 宏系统模块
import { initOutputMacroConfigs, setMacroResolverSettingsAccessors } from './message/compile/macroResolver.js';
import { getSettings, updateSettings } from './settings/settings.js';
import { getPromptMacroValues, interceptGeneration, registerMessageLifecycleHandlers, reportStartupFailure, syncCurrentChatLifecycle } from './generation/messageLifecycle.js';
import { initDrawer, refreshDataView } from './ui/drawerController.js';
import { createOptionalFeatureHandle, scheduleIdleModulePreload } from './utils/optionalModuleLoader.js';
import { getImageArtifactOutbox } from './image/imageArtifactOutbox.js';
import { saveWhenPageHides } from './host/chatPersistence.js';

export { DEFAULT_SETTINGS, EXTENSION_NAME, getSettings, replaceSettings, updateSettings } from './settings/settings.js';

globalThis.memoryTableGenerationInterceptor = interceptGeneration;

const asyncRuntimeFeature = createOptionalFeatureHandle(
    () => import('./asyncDrawing/asyncDrawingMessageRuntime.js'),
);
const imageRuntimeFeature = createOptionalFeatureHandle(
    () => import('./image/runtime/imageRuntime.js'),
    {
        initialize: moduleValue => moduleValue.initMemoryTableImageGeneration(getSettings),
    },
);

jQuery(() => {
    void initialize().catch(error => {
        reportStartupFailure(error);
        console.error('[MemoryTable] 初始化失败:', error);
        toastr.error(`MemoryTable 初始化失败：${error.message}`);
    });
});

async function initialize() {
    console.log('[MemoryTable] 开始加载...');

    // 初始化设置
    getSettings();
    setMacroResolverSettingsAccessors({ getSettings, updateSettings });

    // 准备绘图宏和个人文本宏
    initOutputMacroConfigs();

    // 初始化 UI
    await initDrawer();

    // 注册宏
    registerMacros(getPromptMacroValues);

    // 监听事件
    // GENERATION_STARTED is adapted by messageLifecycle using one captured table baseline.
    registerMessageLifecycleHandlers({
        refreshDataView,
        asyncRuntimeFeature,
        imageRuntimeFeature,
    });
    saveWhenPageHides(() => getSettings().enabled);

    // 首次载入时先同步当前聊天。历史图片展示策略必须在任何图片运行时
    // 初始化/投影之前捕获，避免待写 ArtifactRef 触发旧消息自动补图。
    await syncCurrentChatLifecycle();

    // Off-chat image tasks persist a tiny pending ArtifactRef record. If one is
    // present, activate the image feature after history policy capture so it can
    // merge the record into the exact source chat without treating history as live.
    if ((await getImageArtifactOutbox().read()).length > 0) {
        await imageRuntimeFeature.use();
    }

    // Import one common optional runtime per idle turn. Preload never calls the
    // feature initializer; an earlier user trigger shares the same import promise.
    const idlePreload = scheduleIdleModulePreload([
        asyncRuntimeFeature,
        imageRuntimeFeature,
    ]);
    addEventListener('pagehide', () => idlePreload.cancel(), { once: true });

    console.log('[MemoryTable] 加载完成');
}
