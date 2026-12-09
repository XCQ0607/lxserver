# 测试目录结构与编写规范

在项目根目录运行（先安装开发依赖）：

```sh
npm test           # 运行全部回归测试（*.test.cjs + *.test.ts）
npm run test:unit  # 仅运行 TypeScript 单元测试（test/**/*.test.ts）
```

## 目录结构

测试文件按**业务域 / 模块**归类，禁止全部平铺在 `test/` 根目录：

| 目录 | 职责范围 |
| --- | --- |
| `test/admin/` | 管理后台认证、主题、列表、备份中心、CPU 监控、用户同步 |
| `test/cache/` | 音乐缓存、音质升级、清理、Read-Through、自定义目录、下载与歌词缓存 |
| `test/integrations/` | Subsonic、WebDAV 等第三方协议与存储集成 |
| `test/openlist/` | OpenList 同步、元数据、完整性校验、锁与恢复 |
| `test/player/` | Web 播放器逻辑、队列、播放恢复、音效、AirPlay、搜索与 UI |
| `test/rating/` | 评分服务、迁移、偏好设置、快照与前端评分控件 |
| `test/server/` | 核心服务、安全、文件 API、备份策略、更新器、音源与发现服务 |
| `test/integration/` | 需要真实端口或跨模块联调的集成脚本（不纳入默认 `npm test`） |
| `test/fixtures/` | 静态测试夹具（音频样本等） |

## 编写规范（新增与重构必读）

1. **按模块归档，不按 PR / 单次修复建文件**
   - 修复 bug 或扩展已有功能时，优先在对应业务域目录下的已有测试文件中追加 `test(...)` 用例，不要每次都新建独立文件。
   - 只有引入全新独立模块时，才在对应子目录下新建 `<module>.test.ts`。

2. **统一使用 `.test.ts`，禁止新增高脆性切片测试**
   - 新增测试一律编写 `.test.ts`（由 `tsx --test` 执行）。
   - **禁止**新增从 `public/music/app.js` 或 `src/server/server.ts` 通过 `indexOf` / `slice` 硬切源码放到 `node:vm` 中运行的 `.test.cjs` 测试。
   - **禁止**新增用正则扫描前端 HTML/JS 文本来充当功能验证的测试。
   - 前端新逻辑若需单测，应将纯状态/计算逻辑抽离为独立模块（如 `public/music/js/` 下的小模块）后直接导入测试，而不是在测试中手工伪造大量全局 DOM/变量环境。

3. **路径与环境隔离**
   - 测试文件位于 `test/<domain>/` 子目录，读取仓库根目录文件统一使用 `process.cwd()` 或 `path.resolve(__dirname, '../..')`（注意是两层 `..`）。
   - 不访问外网、不读取或修改真实 `data/` 与账号数据；临时文件统一使用 `os.tmpdir()` 创建并在 `finally` 或 `t.after()` 中清理。
   - 提交或合入 PR 前必须在本地跑通 `npm test`（Windows 符号链接权限受限时，目录测试使用 `junction`）。
