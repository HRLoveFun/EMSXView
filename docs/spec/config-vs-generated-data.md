# 配置真相源 vs 生成/运行时数据（backend/api）

> L2 | 权威：backend/api 配置真相源与运行时生成数据的边界规则 | 不权威：数据层总体架构（见 docs/spec/data-domain.md）、具体数据访问实现（见 data_access/）

> 状态: Accepted
> 日期: 2026-12-02
> 相关: [ADR-0012](adr/0012-config-isolation-rule.md)（配置单一来源）、
> [ADR-0016](adr/0016-external-data-store-readonly-split.md)（数据外置、读写分离）

## 背景

`backend/api/data/` 曾被 `.gitignore` 整目录忽略（`backend/api/data/`），
但目录里同时混着三类东西：

| 文件 | 性质 | 谁写 |
|---|---|---|
| `broker_algorithms.json` | EMSX 策略菜单刷新缓存 | `POST /api/broker-algorithms/refresh` |
| `market_broker_mapping.json` | 市场↔券商准入/名册，UI（密码门禁）可改 | `routers/market_broker_mapping.py` |
| `broker_hand_instruction.json` | 每券商 HAND_INSTRUCTION 默认值 | 人工编辑 |
| `broker_volume_cap_params.json` | 每券商 volume cap 参数名 | 人工编辑 |
| `fills/`、`fill_fetch_history.db` | 运行产物 | 运行时 |

后果：手工配置不入库 → 新 clone / worktree / 部署后缺失，行为静默降级
（HAND_INSTRUCTION 全部回落 `ANY`、volume cap 回落缺省）；
且曾因写入路径与读取路径分叉（`./data` 相对 cwd vs 按文件锚定）导致刷新数据读不到。

## 决策

**按「谁写」分目录，不按「是不是 JSON」分。**

1. `backend/api/config/` —— **手工维护的配置真相源，入库**。
   - 当前：`broker_hand_instruction.json`、`market_broker_mapping.json`（种子）。
   - 修改配置 = 改这里的文件 + 提交 PR。
2. `backend/api/data/` —— **生成/运行时数据，保持整目录 git-ignored**。
   - 刷新缓存、UI 运行时状态、fills 等。
3. **覆盖层语义**（运维逃生门）：读取方先看 `data/<name>`，存在即用；
   否则回落 `config/<name>`。
   - `broker_hand_instruction.json`、`broker_volume_cap_params.json`：
     `data/` 覆盖 `config/`（`route_service._hand_instruction_config_path`、
     `order_compliance_service._manual_config_path`）。
   - `market_broker_mapping.json`：运行时状态文件 `data/` 优先，缺失时以
     `config/` 种子初始化（`routers/market_broker_mapping.py`）。
   - 覆盖层文件不入库；需要长期生效的改动应回写到 `config/`。
4. `broker_algorithms.json` **只**在 `data/`（纯生成物），读写同源
   （`BrokerAlgorithmStorageService` 与 `order_compliance_service._broker_algorithms_path`
   都锚定 `backend/api/data/`，与进程 cwd 无关）。

## 为什么不用别的方案

- **把手工配置加进 `.gitignore` 例外、留在 `data/`**：可行，但 `data/` 里生成物与
  配置物仍混放，`rm -rf data/`、备份、清理脚本会一起误伤；且「data 目录可随意清空」
  的心智模型被破坏。
- **全部外置到 `EMSXVIEW_DATA_DIR`（ADR-0016 模式）**：适合大体积 DB；这些是
  小体积、需评审的配置，入库更好——变更可 review、可回滚、可审计。
- **迁到数据库表**：`market_broker_mapping` 已在 ADR 中明确「复用既有 JSON 单一数据源，
  不新建表」；引入表反而增加迁移成本。

## 测试

- `backend/api/tests/test_broker_storage_path.py`：读写路径同源、cwd 无关、写→读闭环。
- `backend/api/tests/test_broker_config_resolution.py`：`config/` 回落与 `data/` 覆盖优先级。
