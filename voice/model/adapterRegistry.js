/** 平台变化只扩展适配器；设置页和语音业务使用统一契约。 */
const ADAPTERS = new Map([
    ['model-header-v1', {
        label: '语音接口 v1',
        load: () => import('../adapters/modelHeaderV1.js'),
    }],
]);

export const DEFAULT_TTS_ADAPTER = 'model-header-v1';

export function getTtsAdapterOptions() {
    return Array.from(ADAPTERS, ([id, adapter]) => ({ id, label: adapter.label }));
}

export function loadTtsAdapter(id) {
    const adapter = ADAPTERS.get(id);
    if (!adapter) throw new TypeError(`未注册的 TTS 接口方案：${id}`);
    return adapter.load();
}
