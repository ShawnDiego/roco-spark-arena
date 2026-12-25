# 本地精灵头像

`avatar/<petbase_id>.png` 来自社区维护的 BWIKI 镜像索引：

- 索引：[qaqdeyan/Rczs · site/pokedex.json](https://github.com/qaqdeyan/Rczs)
- 上游整理：[JayeGT002/rocom-wiki-data](https://github.com/JayeGT002/rocom-wiki-data)
- 图片服务：[BWIKI 洛克王国世界](https://wiki.biligame.com/nrc/)

图片版权归腾讯 / 魔方工作室及相应权利人所有；索引侧标注 CC BY-NC-SA 4.0。
这些图片不随本项目的代码 MIT 许可证授权，仅用于本地非商业研究与互操作展示。

## 覆盖与回退

`manifest.json` 记录了每个 `petbase_id` 的来源与匹配方式；当前 585 / 629 只玩家精灵有头像，
缺失的 44 只在界面里回退为现有首字徽章，不会发出 404 请求。所有网络请求只发生在
`scripts/sync_pet_images.py` 同步时，运行时完全离线。

```bash
.venv/bin/python scripts/sync_pet_images.py --force
```
