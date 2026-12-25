# 实现说明

这份文档记录星辉推演台在上游 `roco-arena` 之上新增的实现边界。机制与数据口径仍以上游 `docs/` 和引擎代码为准。

## 分层

- `src/roco_arena/engine/`、`pvp/`、`services.py`：战斗引擎与持久化服务。除可选的逐帧快照钩子外，不改变规则。
- `src/roco_arena/spark.py`：演示层编排。只打包引擎状态、解析队伍、生成/读取分享码；伤害与回合计算不在这里。
- `src/roco_arena/spark_api.py`：`/api/spark/*` 路由。
- `web/`：零构建原生意图客户端（`index.html` / `style.css` / `app.js`）。所有对局结果来自 API。

## 逐帧战报

`run_battle(..., on_snapshot=...)` 在 `battle_start()` 之后以及每次 `engine.step()` 之后触发只读回调。`BattleService.start()` 仅在请求带 `capture_frames: true` 时捕获 `compact_snapshot(state, ...)`，写入 `data/spark_frames/<battle_id>.json`。

每帧包含：

- `turn`、`finished`、`winner`、`field`；
- 双方 `available_hp` 与当前场位；
- 每只精灵的 `hp` / `max_hp` / `energy` / `max_energy` / 状态 / 能力等级 / 招式使用次数；
- `event_from`、`event_to`：本帧对应的引擎事件半开区间。

前端时间线、播放控制与事件转述严格使用同一份帧数据，不根据事件文本反推血量。未捕获帧的旧战报会退回纯事件阅读模式。

## 队伍与手动配队

图鉴按官方 PETBASE id 访问，`TeamService.create()` 按 NRC species id 建队。`_official_to_nrc()` 提供手动配队可用的合法映射（340 只）。`POST /api/spark/builder/teams` 将 `{pet_id, moves}` 转为 `TeamService.create()` 的合法输入；技能池、4 技能、进化链与基础合法性仍由原服务校验。

随机队伍可能使用 `sp-xxxx` NRC 映射或 `mvxxxx` 技能 id；分享编码统一先转为官方 PETBASE id 与招式 id，导入时再映射到规范 NRC 行，因此不要求与手动配队使用同一内部 id。

## SPARK1 分享码

- 形式：`SPARK1:` + URL-safe Base64(zlib.compress(JSON, level 9))，去掉 Base64 padding。
- 大小：3v3 一般约 600–1000 字符；允许首尾空白和聊天换行。
- 内容：`v`（版本）、`name`、`members`、可选 `magic`（玩家魔法）。
- 每个成员包含：`pet`（官方 PETBASE id）、`moves`（4 个技能 id）、性格、血脉、等级、星级、成长等级、天赋、努力值、资质、能力、体型、`generated`（随机技能池来源标记；没有该标记的随机技能会失败于技能池校验）。
- 生成：`GET /api/spark/teams/{team_id}/share-code`。
- 导入：`POST /api/spark/teams/import-code`，`{code}`，返回新建并展开的队伍。
- 校验：前缀/长度、Base64、zlib、版本、成员数、字段范围、精灵映射、技能重复、血脉/技能池、进化链、玩家魔法；最后全部走 `TeamService.create()`。
- 不是加密也不是签名：本地工具，只做压缩和格式校验，不用于不可信输入隔离。JSON 解压上限 30,000 字节，分享码长度上限 6,000 字符。

分享/导入 UI 位于队伍工坊：卡片上的「分享码」打开复制弹窗；工具栏「导入分享码」接受粘贴或剪贴板读取（需要浏览器授权）。导入始终创建新队伍，不覆盖原队伍。

## 数据完整性与测试隔离

上游若干审计脚本会把官方 JSON 原样重写，只改变 mtime；原 `_db_is_ready()` 仅比较 mtime/size，下一次连接就会自动重建 `data/roco.db`，清空本地队伍和战报。

修复：

1. `build_db.py` 在 `meta.data_inputs` 每项记录 `[mtime_ns, size, sha256]`。
2. `db._db_is_ready()` 优先用 stat 热路径；mtime 不匹配时计算 sha256。内容一致则更新 meta 缓存并继续使用 DB；内容变化才返回未就绪。
3. `tests/conftest.py` 在导入测试前设置隔离的 `ROCO_ARENA_DB` / `ROCO_ARENA_CUSTOM_DIR` / `ROCO_ARENA_FRAME_DIR`，避免遗漏 monkeypatch 的上游测试连接真实运行库。

回归：`tests/test_db_auto_build.py`、`tests/test_spark_api.py::test_identical_input_rewrite_does_not_invalidate_runtime_db`、以及本文件所述运行库在整套测试后的保留检查。

## 测试面

`tests/test_spark_api.py` 覆盖：

- 总览数字与模式/天气；
- 手动配队创建、技能数校验、队伍库可见性；
- 逐帧事件区间连续、首帧 HP 上限、最终帧与 `winner` 一致；
- 同 seed / 同策略的 `state_hash` 与回合数一致；
- 战报历史与快照标记、404；
- 队伍实例 id 对齐；
- 分享码生成→换行包裹→导入→原始字段/面板/技能一致→可开战；
- 手动队与随机技能模式队往返，重复再分享；
- 损坏、截断、错误前缀与不存在的分享目标；
- 输入原样重写不误杀运行库。

全量结果见 README；2026-12-25 为 `997 passed, 1 skipped`。
