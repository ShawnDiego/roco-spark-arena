# 官方阵容码查表（interop facts）

`codec.json` / `pets.json` / `skills.json` / `natures.json` 是从社区工具
[sitkinYip/Rocodesk](https://github.com/sitkinYip/Rocodesk) 的 `assets/data/` 查表数据
整理而来的兼容性事实（阵容码 token → 名称、系别、字母），用于解码游戏原生 `B~...` 阵容码。

- 来源仓库在同步时没有单独列出 LICENSE 文件；本目录不复制它的 Dart 实现。
- 解码实现 `src/roco_arena/official_codec.py` 为本项目独立编写的只读解码器。
- 游戏名称、数据、图像版权归腾讯 / 魔方工作室及相应权利人；此处仅用于本地、非商业的互操作研究。
- 如需公开再分发，请自行确认该查表数据的授权边界。
