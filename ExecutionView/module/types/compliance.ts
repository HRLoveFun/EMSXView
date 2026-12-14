/**
 * Pre-trade compliance types.
 *
 * P3-SRP: Extracted from types/index.ts.
 */

/**
 * 必须与 backend/api/schemas/batch.py 的 `Violation.code` Literal 保持一致：
 * 后端新增 code、前端漏加时，UI 会退回显示原始常量而不是可读标签。
 */
export type ViolationCode =
  // 通用合规（072）
  | 'NOTIONAL_TOO_SMALL'
  | 'NOTIONAL_TOO_LARGE'
  | 'JP_ODD_LOT'
  | 'NOTIONAL_UNKNOWN'
  // 整手与碎股（057 DL-17a/071）
  | 'ROUND_LOT_UNKNOWN'
  | 'ODD_LOT_MANUAL_REVIEW'
  // 准入白名单（071）
  | 'TRADER_MARKET_NOT_ALLOWED'
  | 'TRADER_PORTFOLIO_NOT_ALLOWED'
  | 'BROKER_MARKET_NOT_ALLOWED'
  // 数量守恒与同日反向单（072）
  | 'QUANTITY_EXCEEDS_REMAINING'
  | 'REVERSE_ORDER_BROKER_BLOCKED'
  | 'REVERSE_ORDER_MANUAL_REVIEW'
  // 算法参数合规（073）
  | 'VOLUME_CAP_MISSING'
  | 'RELEASE_TIME_MISSING'
  | 'ALGO_WHITELIST_UNKNOWN'
  // 策略注册表层（审计 A02 / H2）
  | 'STRATEGY_PARAM_INVALID'
  | 'STRATEGY_NOT_ALLOWED'
  | 'STRATEGY_WARNING';

export interface Violation {
  code: ViolationCode;
  message: string;
  severity: 'BLOCK' | 'WARN';
  details?: Record<string, unknown> | null;
}
