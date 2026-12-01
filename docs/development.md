# 开发说明

PowerPointer 使用 React、TypeScript 和 Vite 构建界面，Express 提供本地服务，SQLite 保存资料与学习记录。运行环境为 Windows、Node.js 24+。

## 本地运行

在项目根目录执行：

```powershell
npm ci
npm run build
npm run dev
```

`npm run dev` 启动后端并提供已构建的前端，默认地址为 `http://127.0.0.1:17317`。修改前端后重新构建并刷新页面；修改后端后重启服务。

开发界面时，可在另一个终端运行 `npx vite`，通过终端显示的地址访问支持热更新的前端；API 和实时消息转发到默认后端端口。

更换应用端口：

```powershell
$env:PORT='17318'
npm start
```

`启动.cmd` 会根据源码和依赖变化准备构建，适合日常使用。

## 项目结构

| 目录 | 内容 |
| --- | --- |
| `src` | 阅读器、课程工作区和 AI 交互界面 |
| `server` | 导入、检索、模型连接与本地接口 |
| `shared` | 共享类型、数据处理与交互逻辑 |
| `docs/manual` / `public/manual` | 应用内使用手册及配图 |
| `docs/images` | README 的实际界面截图 |
| `samples` | 内置微积分 PDF、PPTX 与 PPT 示例 |
| `scripts` | 启动、构建、示例生成与专项检查工具 |
| `tests` | 自动测试 |
| `data` | 本机资料库、课件副本、笔记与附件 |

本地数据、依赖、构建产物及 `output` 中的检查输出由 `.gitignore` 管理。依赖版本记录在 `package-lock.json`。

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `npm run build` | TypeScript 类型检查与前端构建 |
| `npm test` | 使用模拟模型运行自动测试 |
| `npx tsx --test tests/指定文件.test.ts` | 运行与改动相关的测试 |
| `npm run sample` | 使用 Windows 黑体重新生成 PDF 示例 |
| `npm run verify:ai` | 实际调用 Codex，检查文字、图像和线程恢复 |
| `npx tsx scripts/verify-policy.ts` | 实际调用 Codex，检查资料工具权限 |
| `npx tsx scripts/verify-pointer-ephemeral.ts` | 检查 Codex 临时线程的关闭与恢复行为 |
| `node scripts/verify-mind-map-browser.mjs` | 使用模拟接口检查导图交互与导出 |

实际调用模型的检查会使用所连接服务的额度。导图浏览器检查需要已构建的前端，以及 Chrome、Edge 或通过 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 指定的浏览器。

## 文档与演示素材

应用直接读取 `docs/manual` 中的 Markdown；章节格式与稳定锚点规则见[手册维护说明](manual/README.md#维护方式)。

README 配图使用内置微积分课件，在当前阅读器中完成真实操作后截取。截图保留原文、回答和关键操作，统一使用桌面视口；更新界面后同步核对图片中的按钮与正文描述。

## Codex 存储与旧会话迁移

应用资料默认保存在 `data`，可通过 `LECTURE_DATA_DIR` 指定其他目录。Codex 登录与会话使用对应资料库的独立存储，默认根目录为 `%USERPROFILE%\.powerpointer\codex\<资料库标识>`，其中 `home` 保存登录、线程及索引，`workspace` 用于模型运行。

`LECTURE_CODEX_STORAGE_DIR` 可指定独立存储根目录。`local-settings.json` 中的 `codexHome` 用作首次登录导入与旧会话迁移的来源。

从早期共享 Codex 目录迁移时，先关闭应用，再运行：

```powershell
npx tsx scripts/migrate-codex-storage.ts --source-home "原 Codex 目录"
```

脚本复制本项目的线程、分页历史、背景祖先与分支检查点，保留已有目标记录。可用 `--source-sqlite-home`、`--data-dir`、`--storage-dir` 分别指定原索引目录、应用资料库与新存储根目录。迁移清单保存在新 `home/powerpointer-migration.json`。

完整备份与恢复方法见[备份与迁移](manual/help.md#备份与迁移)。
