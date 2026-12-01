/**
 * BatchOperationDialogs — multi-route cancel / modify dialogs.
 *
 * 实现已按职责拆分到 `./batch-operation/`：
 * - `batch-cancel-dialog.tsx`：逐路由取消确认
 * - `batch-modify-dialog.tsx`：公共增量编辑器（表单状态见 use-batch-modify-form）
 *
 * 本文件保留原导入路径作为稳定出口。
 */
export { BatchCancelDialog } from './batch-operation/batch-cancel-dialog';
export { BatchModifyDialog } from './batch-operation/batch-modify-dialog';
