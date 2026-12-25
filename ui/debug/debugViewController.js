/**
 * 调试视图事件 controller。
 *
 * @module ui/debugViewController
 */

import { handleDebugViewClick } from './debugView.js';

export async function handleDebugControllerClick(event) {
    const btn = event.target?.closest?.('button');
    if (!btn) return false;
    return await handleDebugViewClick(btn);
}
