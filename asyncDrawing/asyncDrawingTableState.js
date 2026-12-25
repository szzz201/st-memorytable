/**
 * 异步绘图工作表状态模块。
 *
 * AsyncDrawingSession 负责调度 job；这个 Module 负责把异步模型返回的
 * table_updates 应用到工作副本。pureTableData 序列化统一由
 * core/tablePromptSerializer.js 负责，避免 wire format 双实现。
 *
 * @module asyncData/asyncDrawingTableState
 */

import { executeTableOperations } from '../table/model/tableOperationModel.js';
import { cloneTable } from '../table/model/tableClone.js';

/**
 * 在独立副本上应用一整批操作。调用者只有在后续绘图宏解析也成功后，才把返回值
 * 替换为新的 stagedTable，因此任何本地失败都不会污染当前已暂存状态。
 */
export function stageTableUpdates(updates, table) {
    const nextTable = cloneTable(table);
    applyTableUpdates(updates, nextTable);
    return nextTable;
}

export function applyTableUpdates(updates, table) {
    if (!Array.isArray(updates)) throw new TypeError('table_updates 必须是数组');
    if (updates.length === 0) return;

    if (!table) throw new Error('当前聊天不存在可写入主表');

    executeTableOperations(table, updates, {
        source: 'async.table_updates',
        path: 'table_updates',
    });
}
