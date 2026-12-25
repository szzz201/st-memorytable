import * as hostLibraries from '/lib.js';

/**
 * 宿主用来高亮代码块的同一个 highlight.js 实例。
 * 原生酒馆由 lib.js 直接导出；TauriTavern 改为按需加载，要先等 getHljs()。
 */
export const hljs = hostLibraries.hljs ?? await hostLibraries.getHljs();
