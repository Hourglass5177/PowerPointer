# 应用限制清单

更新日期：2026-11-21。保留原清单的 62 个编号，逐项记录当前行为。旧规则列用于对应改动，不表示仍在执行。

默认不设模型请求、应用工具、修订、并发、正常等待、内容长度和固定字节额度。临时故障重试经用户确认默认 4 次，可配置为 0、自定义次数或无限。服务实际容量、来源权限、格式和数据一致性校验继续有效。

模型配置按连接与模型独立保存；刷新目录不覆盖运行设置。容量未知时保持未知。原始内容留存，服务确认超容量后分批整理；摘要不是原文，必要时可补读。达到用户指定的执行额度时保留进度并暂停，调整设置后继续。

## 执行次数与容量

| 编号 | 旧规则 | 当前行为 | 主要位置 |
|---|---|---|---|
| A01 | 每个 `ReadTools` 实例累计最多 16 次调用；翻页、搜索、目录和历史搜索共用额度 | 已移除累计 16 次限制。 | `server/reader-tools.ts` |
| A02 | 普通问答、解释窗等的原生 API 路径最多 20 次模型请求 | 默认不限模型请求与工具次数；仅用户指定额度时保存进度并暂停。 | `server/ai-runtime.ts`，`NativeWorker.run` |
| A03 | 总览／持续阅读的原生 API 路径最多 20 次模型请求 | 默认不限，保存完整阅读历史及待执行工具，恢复时复用已完成结果。 | `server/knowledge-runtime.ts` |
| A04 | 研究任务每次最多 20 轮；继续时再增加 20 | 默认不限；旧 callLimit 不再自动续加 20。API 请求次数与应用工具次数分别统计，Codex 内部请求由 CLI 管理。 | `server/ai-research.ts`，`budget`、`nativeRun`、`codexRun` |
| A05 | 一次模型响应最多允许 12 个工具调用 | 已移除；按顺序执行本响应全部完整工具调用，未完成参数不执行。 | `server/ai-runtime.ts`、`server/ai-research.ts` |
| A06 | 同一总览对话轮次最多保存两份改稿：初稿加一次修订 | 已移除；不同草稿依次审稿，同内容提交复用已有结果。 | `server/knowledge.ts`，`propose`；`server/guide-turns.ts` |
| A07 | 总览生成最多两轮教学审稿，中间只自动修订一次 | 已移除；使用最新草稿与对应意见继续修订，可由用户指定修订次数。 | `server/target-guide.ts` |
| A08 | 临时模型故障最多自动重试 4 次 | 经用户确认保留默认 4 次；可设为 0、自定义或无限。退避间隔不限制任务总时长。 | `server/ai-retry.ts` |
| A09 | 总览证据摘要最多继续压缩 6 层；新摘要不比旧摘要短则停止 | 已移除固定层数；实际容量不足时继续分批整理，原文可补读。 | `server/target-guide.ts`、`server/mind-maps.ts` |
| A10 | 应用自己估算上下文容量并提前拒绝 | 已移除未知容量猜测及百分比拒绝。估算只组织批次，实际超容量由服务响应确认。 | `server/portable-context.ts` |
| A11 | Anthropic 输出参数默认 8192 Token；自适应思考时 16384；固定思考预算限定 1024–32768，输出参数取预算加 8192 | 已移除固定输出与预算封顶；协议必填值来自服务元数据或用户容量配置。服务输出耗尽自动续写，用户输出额度耗尽暂停。协议要求的思考预算最小值仍保留。 | `server/ai-provider.ts` |

## 读取、图像与上下文

| 编号 | 旧规则 | 当前行为 | 主要位置 |
|---|---|---|---|
| B01 | `read_pages` 每次最多 2 页，每页文字最多 9000 字符 | 完整返回授权页文字与图片，无固定页数或字符截尾。 | `server/reader-tools.ts` |
| B02 | `read_materials` 每次最多 10 个资料请求、合计 60 页、50000 字符、6 张图片 | 完整处理所请求页数和图片；文字偏移仍可用于补读。 | `server/reader-tools.ts` |
| B03 | 目录每次最多 80 页，每页仅前 150 字符 | 返回完整目录页内容，无 80 页或 150 字符限制。 | `server/reader-tools.ts` |
| B04 | 课件工具搜索最多使用 60 个词；先取 40 个候选，最多 6 个主命中；再给前 3 个命中各补相邻页 | 全部关键词和匹配结果参与检索，保留完整命中及邻页正文。 | `server/reader-tools.ts`、`server/store.ts` |
| B05 | 冻结讨论搜索最多 4 条，每条回答摘录 3500 字符；研究工具历史搜索最多最近 6 个匹配 | 冻结边界内的匹配讨论全文可读，无固定条数或回答截尾。 | `server/reader-tools.ts`、`server/ai-tool-broker.ts` |
| B06 | 笔记工具最多返回最近 12 个匹配，每条正文最多 10000 字符 | 返回全部匹配笔记及完整正文，保留版本核对。 | `server/ai-tool-broker.ts` |
| B07 | 普通原生 API 对话、原生 API 研究把一次工具处理返回的图片只转交前 4 张 | 全部工具图片进入后续消息，超出服务容量时分批处理。 | `server/ai-runtime.ts`、`server/ai-research.ts` |
| B08 | 普通问题初始资料：本课件搜索最多 6 条，当前页最多 5000 字符，其他页最多 1800，合计目标 12000；跨资料再取 8 条、每条 1600；额外选区摘录 2000；最终初始来源只发送前 24 条 | 初始证据不再按字符、来源数量和图片数量截尾；按用户范围选择资料。 | `server/index.ts`，`sourcesFor`、`execute`；`server/ai-research.ts` |
| B09 | 通用 AI 快照只保留最近 24 个已完成轮次；发模型的历史中，最后 4 轮回答各取 5000 字符，其余各取 1200 | 保留全部已完成历史和完整回答；容量不足时语义整理，原文留存。 | `server/ai-runtime.ts` |
| B10 | 点读窗口背景挑最近 3 轮和搜索相关 4 轮，每条回答最多 6000 字符，总预算 16000；本窗口局部历史用 14000；指定追问目标的回答取前 8000 | 保留冻结边界内完整历史、追问目标与背景；不含边界之后的讨论。 | `server/reading.ts`、`server/index.ts` |
| B11 | 普通学习背景最多 8 条笔记，发问题时每条 2500；通用 AI 背景最多 12 条、每条 2000；导图最多 12 条、每条 1800 | 笔记及继承来源完整保存与传递。 | `server/learning-context.ts`、`server/index.ts`、`server/ai-runtime.ts`、`server/mind-maps.ts`、`server/global-guide.ts`、`server/target-guide.ts` |
| B12 | 研究历史“压缩”：首条最多 24000 字符，最近 4 条各最多 14000，其他各最多 2000，目标总额 85000，每条仍至少给 300；公开网页摘要每条取 3000 | 已移除字符裁剪；真实超容量时分批整理并保留原文索引。 | `server/ai-research.ts` |
| B13 | 总览规划每份资料建议页只保留前 60 个、规划理由 400 字符、关注点 1800；传规划的 PDF 目录只保留前 60 条，结构标题按容量抽样，标题每页 180 字符 | 完整传递规划、目录与结构标题；资料用途仍可根据文件名和开头作明确标注的初步判断。 | `server/target-guide.ts`、`server/material-index.ts`、`server/material-context.ts` |
| B14 | 定向总览在全文不适合一次放入时，默认正文选择规划页加第 1、2、中间、末页；试卷／复习／作业则选全部正文。定向自动图像只取选中图像页的前 4 个及最后 1 个 | 保留用户选择的阅读深度与图像策略；移除图片前 4 加末页限制。定向导读按规划选材，精读选择全部正文，明确整份阅读要求优先。 | `server/target-guide.ts`，`selectEvidence` |
| B15 | 总览按估算容量分批：文字上限取 `min(90000,max(4000,窗口×0.7))`，图片每批最多 12；旧全局导读图片每批最多 24；逐章精读默认每批 6 页／24000 字符 | 移除固定批量及未知窗口默认值；可根据真实容量组织批次，用户可指定总览每批页数或图片数。全部批次继续处理。 | `server/target-guide.ts`、`server/global-guide.ts`、`server/knowledge-reader.ts`、`server/guidance-evidence.ts`、`server/knowledge-runtime.ts` |
| B16 | 背景压缩每批 2000–24000 字符，模型摘要要求最多 2400 字；单份背景预算最多 24000 Token，并取窗口 30%／可用预算 60% 的较小值；原生阅读历史超过窗口 75% 时摘要为 2000 字 | 移除固定字符预算和摘要字数；不因估算先裁剪，真实容量不足时整理并保存原文。 | `server/portable-context.ts`、`server/knowledge-runtime.ts` |
| B17 | 旧逐页整理要求每页 350 字、章节合并 700 字、课程合并 1000 字；连续精读初框架 800 字、章节／课程成果 1200 字；旧全局导读批摘要 1200 字 | 移除固定字数提示，按任务需要完整说明；用户选择的简洁风格仍有效。 | `server/knowledge.ts`、`server/knowledge-reader.ts`、`server/global-guide.ts` |
| B18 | Brave 搜索只请求／返回 6 条、摘要 2000 字符；网页正文只取前 22000；外部 MCP 返回文本只取前 30000 | 网页和 MCP 正文完整读取，工具目录遍历服务分页。Brave 使用服务返回的页并提供 nextPage，页码范围属于服务协议。 | `server/ai-external.ts` |
| B19 | 导图输入：单资料超 18000 字符分批摘要为 1500 字，每批结果只保留 6000；全课程超 48000 则再按 18000 分批压缩；总览输入只取 8000 | 移除导图输入及摘要截尾，交给统一容量处理；完整来源保留。 | `server/mind-maps.ts` |
| B20 | 页图尺寸：工具缓存长边 1600 像素，研究初始图片 1200，普通页面／截图默认 2100；渲染放大倍率最多 3 | 页图支持按指定分辨率及区域读取，移除渲染倍率封顶；必要时保留像素切片，显示缩略图不改变原始 PDF。 | `server/pdf.ts`、`server/ai-research.ts`、`server/index.ts` |

## 输入、规模与并发

| 编号 | 旧规则 | 当前行为 | 主要位置 |
|---|---|---|---|
| C01 | 提问、总览补充要求、解释窗草稿最多 6000 字符；研究目标和继续要求最多 12000 | 已移除问题、总览要求、草稿和研究目标的固定长度。 | `server/index.ts`、`server/power-routes.ts`、`server/ai-research.ts`、各输入组件 |
| C02 | 选中文字最多 12000 字符、选区矩形最多 300；自动“解释选区”问题只写前 5000，“围绕选区研究”默认问题只写前 1000 | 已移除文字、矩形数和自动问题中的内容截尾。 | `src/selection.ts`、`src/PdfReader.tsx`、`src/useReadingWindows.ts`、`src/main.tsx`、`server/power-routes.ts` |
| C03 | 一次提问最多 6 个选区引用；搜索结果最多额外附加 2 页 | 已移除引用数与附加页数限制。 | `src/useReader.ts`、`src/Navigation.tsx`、`server/index.ts`、`server/reader-tools.ts` |
| C04 | 笔记、研究成果、改稿正文最多 200000 字符；共享结论最多 30000；资料备注最多 4000；学习记忆最多 20000 | 已移除正文、备注及记忆长度限制。 | `server/power-routes.ts`、`server/ai-tool-broker.ts`、`server/research-routes.ts`、`server/ai-config.ts` |
| C05 | 学习预设提示词 12000、风格 3000；助手提示词 20000、风格 2000 | 已移除提示词长度和 1–3 并行范围；新预设默认不限，可主动指定并发。 | `server/guide-presets.ts`、`server/ai-config.ts` |
| C06 | 课程目录最多 2000 份支持格式资料、嵌套深度最多 24 层；课程来源、勾选、扫描路径数组最多 2000；课程分组最多 100 | 已移除课程文件数、目录深度和分组数组长度限制；保留授权目录边界。 | `server/courses.ts`、`server/power-routes.ts`、`server/ai-research.ts` |
| C07 | 一次上传请求只接收 1 个文件；普通 JSON 请求体最多 1 MiB；应用工具桥请求体最多 1000000 字符；实时订阅消息最多 8192 字节 | 移除 JSON、工具桥和订阅消息的固定字节上限；请求流暂存后解析。上传接口一次一文件，批量导入逐文件提交。 | `server/index.ts`、`server/ai-tool-broker.ts`、`server/live-events.ts` |
| C08 | PPTX 格式探测选取的解压内容总计最多 512 MiB、单条目最多 100 MiB；Markdown 相对图片单张最多 25 MiB；导图 JSON 导入文件最多 1000000 字节 | 移除 XML 解压、Markdown 图片和导图 JSON 固定大小限制；XML 按块识别，保留格式与图片目录校验。 | `server/imports.ts`、`server/text-documents.tsx`、`src/MindMapWorkspace.tsx` |
| C09 | 应用调度同时最多 4 个模型任务，其中后台最多 3；总览资料并行预设 1–3、默认 2 | 全局、后台、模型和总览独立任务默认不限并发；可主动指定。同会话及依赖任务保持顺序。 | `server/index.ts`、`server/scheduler.ts`、`server/guide-presets.ts`、`shared/guide.ts` |
| C10 | 单份导图最多 300 节点；AI 提示词要求 15–80 节点、3–6 层；AI 解析每节点子节点最多 12，转换时节点到 160 或深度超过 6 就直接停止添加 | 移除人工和 AI 节点数、子节点数、层数上限；保留唯一节点和无环结构校验。 | `shared/mind-map.ts`、`server/mind-maps.ts`、`server/power-routes.ts` |
| C11 | 导图标题 200，节点标题 160，简介 1200，备注 4000，链接 2000，生成关注点 500 字符；撤销／重做最多保留 80 步 | 移除内容长度与撤销 80 步上限；图片导出完整换行。 | `server/mind-maps.ts`、`server/power-routes.ts`、`src/MindMapWorkspace.tsx` |
| C12 | 单批逐题记录最多 1000 题；单题知识点最多 12，任务说明 2000，题号／题型各 80；分值／分数组总分最多 1000；审稿意见最多 20 条、每条 1500 字符 | 移除题数、知识点数、文本、分值和意见数量上限；保留非负分值和结构格式校验。 | `server/guide-quality.ts` |
| C13 | 配置清单：每连接模型最多 2000，模型推理档位最多 20；收藏最多 200，最近模型接口最多 40、界面只保存 30；助手授权 MCP 工具最多 100、服务启用工具最多 200 | 移除模型、推理档位、收藏、最近使用和授权工具列表数量上限。 | `server/ai-config.ts`、`server/ai-external.ts`、`src/AIControls.tsx` |
| C14 | 名称和标识的格式限长：课程／分组／会话名通常 100，资料显示名／笔记／成果名 200；预设名 80、介绍 300；助手介绍 1000；模型 ID 100 或 200，推理档位 30；URL／路径通常 2000，密钥 8192 | 移除名称、描述、模型标识、URL、路径和密钥的应用固定长度；保留标识、URL 等有效格式要求。 | `server/index.ts`、`server/power-routes.ts`、`server/guide-presets.ts`、`server/ai-config.ts`、`server/ai-external.ts` |
| C15 | 搜索输入：课件工具／笔记工具／网页搜索 1000 字符；阅读区搜索取 2000；会话搜索取 200；手册搜索最多 160 | 移除搜索词长度限制。 | `server/reader-tools.ts`、`server/ai-tool-broker.ts`、`server/index.ts`、`server/power-routes.ts`、`src/ManualPage.tsx` |

## 等待、传输与清理

| 编号 | 旧规则 | 当前行为 | 主要位置 |
|---|---|---|---|
| D01 | Codex 版本探测 5 秒，启动握手 10 秒；Windows 安装目录查询 5 秒 | 默认无版本、握手或安装目录查询超时；可指定连接等待，支持取消。 | `server/codex.ts`、`server/codex-command.ts` |
| D02 | Codex 控制 RPC 默认 30 秒 | 控制 RPC 默认无超时；用户指定连接等待时应用，取消与退出清理仍有界。 | `server/codex.ts`，`rpc` |
| D03 | 应用 MCP 工具服务器启动 30 秒 | 移除应用固定启动超时。CLI 自身协议等待由 CLI 管理；长应用工具先返回凭据，再查询同一操作，避免同步等待触发重复执行。 | `server/codex.ts`，`mcp_servers` |
| D04 | Codex 分支等待索引同步最多额外重试 3 次，间隔 200、500、1000 毫秒 | 移除分支索引同步固定 3 次重试；按用户重试策略处理，保留原检查点。 | `server/codex.ts`，`forkAt` |
| D05 | 获取 API 模型目录 20 秒；AI 连接的模型试问 45 秒 | 移除固定 20／45 秒；按应用连接等待设置执行，可取消。 | `server/ai-provider.ts`、`server/ai-config.ts` |
| D06 | 公共网页读取、Brave 搜索各 20 秒；搜索服务检查外层 30 秒；网页最多 3 次重定向 | 移除默认网页／搜索超时、响应大小及重定向次数上限；逐跳校验地址并检测循环。外部服务连接可设置等待。 | `server/ai-external.ts`、`server/research-routes.ts` |
| D07 | 外部 MCP 单次请求 30 秒，工具发现过程外层 45 秒；非流式 JSON 响应最多 1500000 字符 | 移除默认 MCP 超时和 JSON 大小限制；按连接等待设置执行，响应流暂存，目录完整翻页。 | `server/ai-external.ts` |
| D08 | 凭据保险库 PowerShell 调用 15 秒 | 移除默认保险库辅助进程超时，失败仍明确返回。 | `server/ai-vault.ts` |
| D09 | 单个导入任务 180 秒；取消后最多等 15 秒再结束辅助进程 | 移除默认 180 秒导入超时；可指定导入等待，取消后保留 15 秒辅助进程清理。 | `server/imports.ts` |
| D10 | 启动器检查旧服务 1200 毫秒；启动后最多检查 80 次，每次 500 毫秒，间隔 250 毫秒 | 移除启动固定轮询次数和默认超时；启动等待可设置，可取消。 | `scripts/launch.mjs` |
| D11 | Codex 关闭过程最多等待 5 秒 | 保留关闭／中断时的有界清理等待，仅用于用户已要求结束的操作。 | `server/codex.ts`，`shutdown` |
| D12 | 模型 SSE 未分隔事件缓冲超过 8000000 字符 | 移除 SSE 事件缓冲的固定 800 万字符限制；保留事件格式完整性检查。 | `server/ai-provider.ts` |

## 展示与界面

| 编号 | 旧规则 | 当前行为 | 主要位置 |
|---|---|---|---|
| E01 | 用量页最多显示最近 1000 条；设置页模型列表最多显示当前筛选的前 100 个；API 模型目录只接收前 2000 个；Codex 模型目录一次请求 100 个且未翻页 | 用量与模型列表不再裁剪；服务模型目录按其分页标记读取完整结果。 | `server/ai-routes.ts`、`src/AIConnectionCenter.tsx`、`server/ai-provider.ts`、`server/codex.ts` |
| E02 | 研究列表答案预览 250、会话命中预览 160、阅读搜索卡片 170、学习记忆预览 120；自动会话标题 26；自动笔记／研究标题和错误详情也有预览截取 | 保留列表摘要、自动标题及诊断预览；回答、工具完整结果与资料全文独立保存，可打开原记录或范围读取。 | `server/research-routes.ts`、`server/chat.ts`、`src/Navigation.tsx`、`src/AIConnectionCenter.tsx`、`shared/chat.ts`、`server/ai-tool-broker.ts`、`server/imports.ts`、`server/codex.ts` |
| E03 | 导图 SVG／PNG 节点文字最多两行、每行约 13 字符；导出文件名最多 100 字符 | 节点标题按完整内容换行并增加高度，不再只显示两行；导出文件名清理仍保留。 | `src/mindMapExport.ts` |
| E04 | 阅读缩放 10%–400%；问答栏宽 320–520；解释窗保存宽 280–1800、高 180–1400；导图坐标 ±1000000 | 保留缩放、浮窗尺寸、面板宽度及画布坐标边界，属于界面几何约束。 | `src/main.tsx`、`server/index.ts`、`server/power-routes.ts` |

## 保留的边界

- 只读取已选来源、有效页码及冻结历史；不读取边界之后的讨论。
- 外部工具需要启用和授权；公共网页拒绝本机、私网和特殊地址，每次重定向重新检查。
- Markdown 相对图片必须位于授权目录；导入继续核对格式。
- 引用对应实际来源；更新核对版本并去重，同内容草稿不重复执行。
- 用户主动选择的定向阅读、仅文本、简洁风格仍有效，明确的完整阅读要求优先。
- 本机内存、磁盘、转换器和外部服务的实际能力仍有限；应用不把这些能力伪装成固定额度。
- 旧摘要无法还原已缺失的细节；新的完整处理缓存使用独立版本，原始资料可重新读取。
