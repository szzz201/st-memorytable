/**
 * 插件运行时资源 URL seam。
 *
 * 所有随包资源和 vendor 文件的 Web URL 都从本模块基于
 * `import.meta.url` 派生，业务模块不再拼接扩展目录字符串。
 *
 * @module core/extensionRuntime
 */

const EXTENSION_RUNTIME_MODULE_URL = import.meta.url;

export function getExtensionRootUrl({ moduleUrl = EXTENSION_RUNTIME_MODULE_URL, baseUrl = getBrowserBaseUrl() } = {}) {
    return new URL('../', new URL(moduleUrl, baseUrl)).href;
}

export function getExtensionAssetUrl(relativePath, options = {}) {
    const rootUrl = options.rootUrl || getExtensionRootUrl(options);
    const cleanPath = String(relativePath || '').replace(/^\/+/, '');
    return new URL(cleanPath, rootUrl).href;
}

function getBrowserBaseUrl() {
    return location.href;
}
