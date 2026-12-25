# 星辉推演台 · roco-spark-arena

《洛克王国：世界》PVP 的本地推演、配队与逐帧复盘工作台。  
以 [`FeiQ825/roco-arena`](https://github.com/FeiQ825/roco-arena) 的 MIT battle engine 为基座，重做了前端和信息架构，并补上「逐帧快照回放」「可手动配队、可复制分享码的队伍工坊」「官方阵容码导入」「本地精灵头像」「带完整数据口径的本地战报」等能力。

> 社区研究工具，与腾讯 / 魔方工作室无隶属或背书关系。数据与第三方声明见 [`NOTICE.md`](NOTICE.md)。

![总览页](docs/app-home.png)

| 推演台 · 开战前 | 推演战报 · 逐帧回放 |
|---|---|
| ![推演台](docs/app-arena.png) | ![推演战报](docs/app-theater.png) |

| 伤害工坊 | 精灵图鉴 · 详情抽屉 |
|---|---|
| ![伤害工坊](docs/app-damage.png) | ![精灵图鉴](docs/app-dex-detail.png) |

| 队伍分享码 | 导入分享码 |
|---|---|
| ![分享码](docs/app-share.png) | ![导入分享码](docs/app-import.png) |

![官方阵容码导入结果](docs/app-official-import.png)

## 一分钟启动

要求 Python 3.12+。已在 macOS / Python 3.14 上验证。

```bash
cd roco-spark-arena
python3 scripts/bootstrap.py          # 建 .venv、安装依赖、初始化本地数据库
.venv/bin/python -m roco_arena serve --port 8765
```

打开 <http://127.0.0.1:8765/>。

如果默认 PyPI 源连接受限，可换镜像（本环境使用清华源成功）：

```bash
UV_DEFAULT_INDEX=https://pypi.tuna.tsinghua.edu.cn/simple python3 scripts/bootstrap.py
```

已有虚拟环境时也可以：

```bash
make run             # 启动 http://127.0.0.1:8765
make test            # 全量测试
make test-spark      # 只跑新功能 API 测试
```

## 现在能做什么

| 工作区 | 已实现的能力 |
|---|---|
| **总览** | 629 只玩家精灵 / 609 个可学技能 / 251 个玩家特性 / 10 个官方 PVP 模式的数据全景；模式入口；最近 6 场战报。 |
| **推演台** | 10 个官方模式（含 4 个 3v3 变体）一键切换；双方队伍随机生成或从队伍库选择；seed、双方策略 AI 可设（**队伍模型 / 规则 AI / 随机 AI**，我方默认队伍模型）；开战后进入逐帧战报。 |
| **推演战报** | 回放每一帧的双方当前精灵、HP、能量、能力等级、状态、可用魔力、天气与替补席；自动播放 / 前后单步 / 时间线跳转 / 键盘 ← → / JSON 导出。事件转述与引擎原始事件并列。 |
| **队伍工坊** | 浏览 / 删除 / 随机生成队伍；把库内队伍载入推演；复制编辑已有队伍；**为任意队伍生成、复制 SPARK1 分享码；导入 SPARK1 或游戏原生 `B~...` 官方阵容码**；从 340 只「可手动配队的合法形态」中挑选 3 或 6 只精灵、逐只选择 4 个技能并保存。重复进化链、非法技能池由引擎校验。 |
| **伤害工坊** | 直接调用与生产对局相同的 `DamageModel.compute`：攻防精灵、技能、等级、性格、天气、能力等级、连击数、随机浮动与 seed；显示伤害区间、倍率拆解、目标剩余 HP 与击倒次数。 |
| **精灵图鉴** | 629 只玩家口径 / 1321 个全表形态；585 只带本地化 BWIKI 头像（缺图回退首字徽章），并接入图鉴卡片、详情抽屉、推演台队伍与战报当前精灵；按名字搜索、按 18 系别筛选；详情抽屉展示 60 级 PVP 参考面板、特性、进化链、全部可学技能及技能说明。支持把精灵直接送进伤害工坊。 |

所有页面无外部 CDN / 图片 / 字体依赖，启动后离线可用。

### 这一版新增的关键技术能力

- **精确逐帧快照，而不是从事件反推**  
  `BattleEngine.step()` 后由同一个状态机实例捕获 `BattleState`：HP、能量、能力等级、状态、可用魔力、天气、当前场位。`capture_frames` 为可选开关，不影响随机数、回合数或 `state_hash`。每帧绑定 `[event_from, event_to)` 事件区间，时间线和事件流能严格对齐。
- **面向官方 PETBASE 的手动配队入口**  
  图鉴按官方形态 ID 展示，而 `TeamService.create()` 按 NRC species ID 建队。新 API 在两者间做合法映射，并继续复用原有技能池、血脉、进化链、模式规则校验，没有复制一套更宽松的规则。
- **带状态语义的导出**  
  战报 JSON 包含 `events`、`frames`、两队展开后的成员、`state_hash`、策略与 seed，可以直接用于后续分析或回归。
- **新前端**  
  原生 HTML / CSS / ES2020，无打包步骤。包含 5 个工作区、响应式布局、模态选人器、事件变暖与空状态处理。
- **游戏原生阵容码**  
  `official_codec.py` 支持解析游戏里复制的 `B~...` 阵容码（可连同 `### 队伍` / `# 注释` 整段粘贴），做类型、特性、技能池、血脉、性格与进化链映射后走 `TeamService.create()`。如果官方码里的「进化之力」在本单位配置里没有可合法装备的目标，会保留完整队伍并明确提示已清除该魔法字段。
- **本地精灵头像**  
  头像下载到 `web/pet-images/avatar/`（585 / 629 有图，约 7.5 MB），完全离线读取；`/api/spark/images` 返回索引。缺失形态仍用首字徽章，不会产生 404。
- **队伍策略模型（自动选精灵 / 出招）**
  `TeamPolicyAgent` 读取己方完整队伍与对手当前可见精灵，把所有合法出招、换人、聚能放进同一个线性打分器，权重在 `configs/team_policy.json`。`agent_player="model"` 即可使用；推演台我方默认选择该模型。官方阵容对 100 支随机 5001 对手：模型 71%，规则 AI 55%；50 组随机队伍换座一共 100 场对规则 AI：模型 65%。详见 [`docs/队伍策略模型.md`](docs/队伍策略模型.md)。
- **配队强度模型（自动选最佳配队）**
  `TeamStrengthModel` 用 22 项队伍特征预测 5001 6v6 强度；`scripts/train_team_model.py` 拟合权重，并从 500 支合法候选队里选出预测 Top-1。该队在 100 支密封对手实测 **85.0%**，在第二套 100 支对手实测 **81.0%**（同池官方阵容 55%）；换用 `TeamPolicyAgent` 出招时 **97.0%**（官方阵容 71%）。验证集预测相关 `r=0.348`、Top-3 实测跌到 46.5%，所以「最佳」仅指候选池内预测第一，不能当精确胜率。详见 [`docs/配队强度模型.md`](docs/配队强度模型.md)。

## 数据口径（与上游一致）

| 口径 | 精灵 | 技能 | 特性 | 来源 |
|---|---:|---:|---:|---|
| 玩家池 | 629 | 609/609 | 251/251 | `PETBASE.legal_petbase` + 首领形态 + `PetSkillIndex` |
| 全表 | 1,321 形态 | ok 2016 / partial 78 | ok 598 / partial 0 | 官方解包配置 |
| 手动配队可选 | 340 | 各自合法池 | — | 需要同时存在合法 NRC 映射且技能池 ≥ 4 |
| 官方 PVP 模式 | 10 | — | — | 6v6 × 5 + 3v3 × 5 |

当前数据快照：`community-2026-11-27`（由 `data/game/sources.json` 与构建元信息给出）。  
上游将 `roco-arena` 原创代码/文档标为 MIT，但 `data/` 下游戏数据与第三方资料不在 MIT 范围内；完整边界、来源和授权说明请读 [`NOTICE.md`](NOTICE.md) 与 [`LICENSE`](LICENSE)。公开分发数据前请自行确认权利。

## 目录

```
roco-spark-arena/
├── src/roco_arena/
│   ├── engine/                 # 上游战斗引擎（本轮仅给 runner 加只读 on_snapshot 钩子）
│   ├── spark.py                # 新：快照、队伍展开、配队映射、总览/历史包装
│   ├── spark_api.py            # 新：/api/spark/* 路由
│   ├── services.py             # 上游服务（加可选 capture_frames 流程）
│   └── app.py                  # 挂载新路由并服务新 web/
├── web/                        # 新：index.html / style.css / app.js
├── tests/
│   ├── ...                     # 上游引擎与数据回归测试
│   └── test_spark_api.py       # 新：总览 / 配队 / 逐帧快照 / 可复现 / 历史
├── scripts/bootstrap.py        # 一键安装脚本
├── data/                       # 上游数据快照（构建产物 roco.db 本地生成）
├── configs/ data_import/ docs/ # 上游规则、导入器与机制文档
├── NOTICE.md LICENSE Makefile pyproject.toml
```

运行后会新增 `data/roco.db`（SQLite 本地库）和 `data/spark_frames/<battle_id>.json`（逐帧快照）。它们在 `.gitignore` 中，属本机运行数据。

## 使用路线

1. **第一次来**：总览 → 点「开始一场推演」→ 默认 `极速对决 6001`（3v3），系统生成两支合法队伍。
2. **想换模式**：推演台上方有 10 个模式药丸；切换后会按该模式的 `team_num` 与规则重新生成合规阵容。
3. **想用自己的队**：队伍工坊 → 新建自定义队伍 / 从库中复制编辑 → 载入推演。也可以用「随机生成一队」后微调。
4. **看懂一局**：战报页 `自动播放` 可按步骤看 HP / 能量如何变化；`下一步` 逐帧；时间线可以直接点任意一步；底部事件流会区分主要行动和原始机制记录。
5. **算一次伤害**：伤害工坊选攻击方 → 技能列表自动收窄为它的合法技能池 → 看克制 / 本系 / 天气 / 伤害区间。  
6. **查一只精灵**：图鉴搜索 / 按系别筛选，打开详情可看可用技能与完整说明。
7. **复制分享码配对**：队伍工坊 → 任意队伍卡片点「分享码」→「复制分享码」发给朋友。对方在队伍工坊点「导入分享码」→ 粘贴 →「导入到队伍库」→「载入推演」→ 生成对手即可同规则开打。分享码保留成员、技能、性格、血脉、天赋/努力/资质、体型、队伍魔法与随机技能池来源；导入不覆盖原队伍。
8. **导入游戏官方阵容码**：直接复制游戏内编队界面的 `B~...` 阵容码（或带 `### 队伍3` / `#` 注释的整段分享）。在「导入分享码」里粘贴即可——不用手动删注释，系统会自动找出阵容码并还原 6 只精灵的名称、技能、性格、血脉与个体资质标记。

## API 摘要

新增接口（与原有 `/api/*` 并存）：

- `GET /api/spark/overview` — 数据规模、模式、天气名称、最近统计。
- `GET /api/spark/teams` — 展开后的队伍库（成员 HP / 面板 / 合法技能）。
- `GET /api/spark/teams/{id}/share-code` — 生成 `SPARK1:` 分享码（zlib + URL-safe Base64，约 0.6–1.2 KB 文本）。
- `POST /api/spark/teams/import-code` — `{code}`；自动识别 `SPARK1:` 或游戏原生 `B~...` 官方阵容码，校验、解码并作为新队伍入库，返回展开后的队伍。
- `GET /api/spark/images` — 585 只玩家精灵头像的 URL 表与覆盖率统计。
- `GET /api/spark/builder/catalog` — 可手动配队的 340 只形态。
- `POST /api/spark/builder/teams` — `{name, members:[{pet_id, moves:[4 ids]}]}`，返回新队。
- `GET /api/spark/battles?limit=30` — 带队名、模式、快照标记的战报历史。
- `GET /api/spark/battles/{id}` — `{battle, mode, teams:{a,b}, events, frames}` 完整战报。

既有接口仍可用：`POST /api/teams/generate`、`POST /api/battles`（增加可选 `capture_frames:true`）、`POST /api/damage/simulate`、`GET /api/dex` 等。

示例：

```bash
curl http://127.0.0.1:8765/api/spark/overview
curl 'http://127.0.0.1:8765/api/spark/builder/catalog' | python3 -m json.tool | head
```

## 测试与验证

```bash
.venv/bin/python -m pytest -q
```

- 上游回归测试：**987 passed, 1 skipped**（复制自上游、未改断言）。
- 新增 `tests/test_spark_api.py`：总览数字、手动配队合法性、逐帧区间 / 完整性 / HP 边界、同 seed `state_hash` 一致、历史标记、队伍实例 ID 一致性，分享码往返完整性 / 随机技能模式 / 损坏码拒绝，**官方阵容码解码 / 导入 / 可开战**，以及**头像索引与 PNG 静态资源可读**。
- 本项目最终全量测试结果：**1009 passed, 1 skipped**（2026-12-25 实测）。
- 新增 `tests/test_team_policy_agent.py`：队伍策略模型换人联防、斩杀出招、权重加载、API 对局无 `agent_error`、同 seed 可复现；并保留规则 Agent / 同速对称 / 力竭扣魔等回归。
- 新增 `tests/test_team_model.py`：队伍特征完整性、22 项权重文件 schema、Top-1 候选种子可复现同一支队伍；实测报告见 `reports/team_strength_report.json`。
- 浏览器验收：Chrome via Playwright 完成 5 个页面与核心交互链路（生成两队 → 开战 → 自动播放 / 单步 / 时间线 → 导出 → 伤害试算 → 图鉴抽屉），验证分享码**真实剪贴板复制 → 全新浏览器会话 → 粘贴导入 → 载入推演 → 开战**，也验证了**整段官方分享原文导入**和头像在推演台 / 战报 / 图鉴 / 详情抽屉的正常加载。

### 已修复：强制换人下的重复力竭扣魔

官方 `config0_official` 开启 `turn.forced_switch_selection` 后，精灵在行动中力竭会先挂起等待换人；原实现让回合末扫描再次命中同一只已力竭精灵，造成同一次力竭重复记 `faint`、重复扣 1 点魔力。4 格魔力只撑 2 次力竭，先手拿到第一杀的一方会异常滚雪球。修复后 `_check_side_faints` 跳过已处于 `forced_switch_pending` 的一方；并在 `tests/test_spark_api.py::test_forced_switch_faint_is_charged_once` 锁定“同一回合同一精灵只触发一次力竭 / 扣魔”。150 场敌方轮换 + A/B 对调复测中，玩家位与对手位各 75 胜，不再有座位偏差。

### 已修复：同速时固定偏袒玩家的 60% 先手

旧实现把 `BATTLE_GLOBAL_CONFIG.battle_Random_speed=[3,2]` 固定解释为 `player=3 / opponent=2`，等于每次「最终速度完全相等」时玩家都有 60% 先手（官方字段并没有给出权重属于哪一边，方向是此前补的 E3 口径）。现保留 3:2 比例，但每次同速先公平随机分配权重，双方最终先手各 50%；`speed_tie` 事件同时记录 `official_weights`、`weights`、`side_order`、`first`。回归测试：`tests/test_pvp_mode_rules.py::test_same_speed_tie_break_is_seat_symmetric`、`tests/test_pvp_design_completions.py::test_tie_weights_are_symmetric_and_deterministic`。普通异速对局不受此规则影响；155 场随机配对里 10 场出现过 `speed_tie`，而 120 场常规 1001/5001 配对的玩家/对手胜场分别为 32:28、28:32。

另外 RuleAgent 的换人打分会在镜像局中互相追克制，旧实现 30 场同队镜像全部 **50 回合零出招**；现在主动换上精灵后会锁场到它力竭，同队镜像已有实际技能释放（20 场平均 72 次 `move_used`、8 次 `switch_out`），但完全相同阵容 + 同一规则 AI 仍会打满 50 回合按血量判平。回归测试：`tests/test_rule_agent.py::test_rule_agent_does_not_switch_every_turn_in_a_mirror`。

## 已知边界

- 这是**自动对弈推演**：双方由队伍模型 / 规则 / 随机 AI 代打，暂未提供人类逐回合手动出招。事件流与快照已为此打好基础。
- 引擎仍有少量未决规则 / partial 技能（上游 `docs/未解事项.md`），伤害工坊也会在结果里显示 `unsupported_rule`；不要把仿真当成官方客服的最终裁定。
- 手动队伍固定 60 级、5 星、无血脉能力（bloodline 0）与默认 PVP 努力值口径；这是为了让手动入口严格遵守当前官方 PVP 配置。随机队伍可以生成合法的血脉与性格。
- 特殊模式的阵容限制（例如「至少 1 只御三家」「3 只首领血脉」）仍按模式规则由后端校验。队伍库里的通用队若不符合当前特殊模式，开战会给出明确的 400 说明，而不是静默改规则。
- 旧版本已保存、未带快照的战报可以阅读完整事件，但不会补画精确 HP 面板（会明确提示为「旧战报」）。
- 分享码是 zlib 压缩的明文配置，不是加密或签名；请只分享自己的队伍。导入仍走 `TeamService.create()` 的全部合法性检查，重复导入会创建副本而不是覆盖原队伍。
- 官方阵容码的「个体资质」三槽写入资质标记；当前引擎没有从原生码还原精确个体值。原生码里的「进化之力」如果与本地快照的可进化形态表不一致（已见千棘盔 3332 无 NRC 映射），导入会保留整套阵容并清除该魔法后给出提示。

## 许可与上游致谢

- 引擎与上游数据/文档来自 [`FeiQ825/roco-arena`](https://github.com/FeiQ825/roco-arena)，原创代码为 MIT；本目录保留上游 `LICENSE`、`NOTICE.md`。
- 本轮的编排层、API、测试与前端同样以 MIT 发布；修改/新增文件可参见 `docs/IMPLEMENTATION.md`（如后续补充）。
- 游戏名称、角色、技能、文本、美术及解包数据归腾讯 / 魔方工作室及相应权利人所有；数据仅用于本地互操作研究。
- 精灵头像来自社区 BWIKI 镜像（[qaqdeyan/Rczs](https://github.com/qaqdeyan/Rczs) → [JayeGT002/rocom-wiki-data](https://github.com/JayeGT002/rocom-wiki-data) → BWIKI），索引标注 CC BY-NC-SA 4.0，不随代码 MIT 再授权；官方阵容码查表事实来自 [sitkinYip/Rocodesk](https://github.com/sitkinYip/Rocodesk)。详见 `web/pet-images/README.md` 与 `data/official_codec/README.md`。
- 上游声明的其他数据来源包括 `aoe-top/rocom.aoe.top`（MIT）、`ColinHong10/NRC_AI`（MIT）、BWIKI（CC BY-SA 4.0）等，详见 `NOTICE.md`。
