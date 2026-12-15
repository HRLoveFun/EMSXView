"""MarketView 路由测试的公共路径设置。

将 MarketView 目录与仓库根加入 sys.path，保证：
- `import config` / `from routers...` 按 standalone 服务的方式解析
- platform_data（仓库根下的包）可导入
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

MV_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = MV_ROOT.parent

for _path in (str(MV_ROOT), str(REPO_ROOT), str(Path(__file__).resolve().parent)):
    if _path not in sys.path:
        sys.path.insert(0, _path)

# 测试不依赖本机 .env：显式关闭 bypass，保证 fail-closed 用例在任何开发机上都可复现。
# 需要验证 bypass 的用例自行 monkeypatch config.BYPASS_AUTH。
os.environ["BYPASS_AUTH"] = "false"
