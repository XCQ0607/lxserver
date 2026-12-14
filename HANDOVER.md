# lxserver 交接文档

生成时间：2026-12-14

## 仓库状态

| 项目 | 值 |
|---|---|
| 本地分支 | `main` |
| 当前 HEAD | `ddf4c428` — Merge remote-tracking branch 'upstream/main' |
| origin | `https://github.com/pyss56/lxserver.git` |
| upstream | `https://github.com/XCQ0607/lxserver.git` |
| upstream/main | `834c25e9` |
| 远端同步 | `origin/main` 已推送 `ddf4c428`，与 HEAD 一致 |
| 备份分支 | `backup/main-pre-upstream-merge-20261214` @ `2973ed4d` |
| 未提交改动 | 见下文「待提交流程」 |

## 电台模块（2026-12-14 重构后）

### 设计原则
- 代码和仓库**不内置任何电台源**，`src/server/music/officialRadios.ts` 默认返回空列表。
- Subsonic `getInternetRadioStations` 只返回：
  1. 管理员在后台维护的**服务器共享电台**（读 `data/official-radios.json`）
  2. 当前用户**自建的外部电台**（读 `data/users/<uid>/subsonic-radio-stations.json`）
- 已移除 QQ 自动电台 `radio_tx_*`、音乐源热门歌单轮播台 `radio_pl_*`、以及歌单电台游标模块。

### 后台入口
- 侧边栏：**共享电台**（`data-view="official-radios"`）
- API：`GET/PUT /api/admin/official-radios`（鉴权 `x-frontend-auth`）
- 字段：`id, name, streamUrl, group, homepageUrl, coverArt`
- 支持：添加/删除/排序/编辑、模糊搜索、CSV 全量导入/导出

### CSV 导入导出
- 导出：UTF-8 BOM，列名 `id,name,streamUrl,group,homepageUrl,coverArt`
- 导入：支持英文/中文表头，RFC 4180 转义，含双引号/逗号/字段内换行
- 导入流程：选文件 → 确认全量覆盖（不合并、旧条目删除） → 页面替换待保存列表 → 手动点「保存」才写入服务器
- 校验：name/streamUrl 必填、URL 必须 `http(s)://`、ID 不可重复

### 运行时数据
| 文件 | 说明 |
|---|---|
| `data/official-radios.json` | 服务器共享电台，Git 未跟踪，当前 175 台 |
| `data/shared-radios-cn.csv` | 预生成的 175 台导入文件，名称保持原样（原始数据无 FM 频率） |

## 2026-12-14 未提交改动

### 已修改（待 commit）
| 文件 | 改动 |
|---|---|
| `public/app.js` | 模糊搜索（NFKC 归一 + 多关键词 AND）、CSV 导入导出、复用状态避免重复进入闭包 |
| `public/index.html` | 页面文案改为「共享电台」、CSV 导入导出按钮、说明文字 |
| `src/server/integrations/subsonic.ts` | 移除 QQ 电台/歌单电台列表+目录+播放逻辑；`getInternetRadioStations` 只返回共享+用户自建 |
| `src/server/utils/discovery.ts` | 移除 `fetchRadios`/`fetchRadioSongs` |
| `src/server/music/officialRadios.ts` | 注释改为服务器共享电台，不含任何源地址 |
| `src/server/music/radioStations.ts` | 注释修正 |
| `src/server/server.ts` | 注释修正 |
| `docs/api/subsonic.md` | 同步实际行为 |
| `src/server/music/radioCursor.ts` | 已删除（歌单电台游标，fork 独有） |
| `test/radio-cursor.test.ts` | 已删除 |
| `package-lock.json` | 从 upstream/main 恢复 npm 丢失的 `libc` 平台元数据（已暂存，独立提交） |

## 验证

| 检查 | 结果 |
|---|---|
| `npx tsc --noEmit` | ✅ 通过 |
| `node --check public/app.js` | ✅ 通过 |
| `git diff --check` | ✅ 无空白/冲突残留 |
| `test/backup-center-ui.test.cjs` | 17/17 通过 |
| `test/subsonic-*.test.ts` | 19/19 通过 |
| CSV 特殊字符往返 | ✅ BOM + 逗号 + 双引号 + 字段内换行 |
| 导入取消不改数据 | ✅ |
| 导入确认后不自动保存 | ✅ 必须手动点保存 |
| 模糊搜索（NFKC + 多关键词 AND） | ✅ |

## CI 状态

| Commit | 工作流 | 结果 |
|---|---|---|
| `ddf4c428` | Release server | ✅ success |
| `ddf4c428` | Build and Push Docker Image | ✅ success |

## 待完成 / 待确认

1. **package-lock 恢复**：已暂存，需独立提交推送到 origin/main，不应混入电台改动。
2. **频率数据缺失**：175 台原始数据中仅 1 台名称自带 AM846，其余无 FM/AM 频率。CSV 已生成，名称保持原样。如需拼接频率需补充数据源。
3. **部署**：Docker 镜像已构建推送，但 ECS/容器拉起需手动（GitHub workflow 不含自动 ECS 部署）。
4. **旧客户端缓存**：Subsonic 客户端可能缓存旧电台列表，需手动刷新或重启客户端。

## 关键文件路径速查

```
src/server/music/officialRadios.ts       # 共享电台 JSON 读写
src/server/music/radioStations.ts        # 用户自建电台
src/server/integrations/subsonic.ts      # Subsonic 协议实现（含 getInternetRadioStations）
src/server/server.ts                     # API 路由 /api/admin/official-radios
src/server/utils/discovery.ts            # 发现页（已移除 fetchRadios/fetchRadioSongs）
public/app.js                            # 后台管理前端
public/index.html                        # 后台 HTML
data/official-radios.json                # 运行时电台数据（Git 未跟踪）
data/shared-radios-cn.csv                # 预生成导入文件
docs/api/subsonic.md                     # Subsonic 接口文档
HANDOVER.md                              # 本文件
```
