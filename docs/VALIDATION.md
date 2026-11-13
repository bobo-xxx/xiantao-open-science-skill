# 原型验收记录

核对日期为 2026-11-13。

## 已验证

- 使用真实安装的 Open-Science 1.2.1 和其 Node.js 22.23.4 启动独立测试服务。
- 测试服务使用本项目的独立 profile、数据、安装状态和本地浏览器配置目录。
- 实际服务监听本机回环地址，启动时分配的 Web 端口为 51870。重新启动时以 `status` 的实际端口为准。
- 原生 `doctor` 已识别技能 `personal-xiantao`。
- 启动、安装技能、准备模型运行时后，抽查的生产配置和授权文件的大小、修改时间与操作前基线相同。核对过程仅取文件元数据。
- 本地行为测试共 43 项通过，覆盖执行确认、文件散列与独占输入快照、准备阶段断点恢复、prepared 复用、提交结果不明时恢复、异步状态识别与有界等待、历史歧义、收集失败记录及恢复、敏感信息脱敏、沙盒隔离、兼容 backend 选择和参数格式兼容。技能格式验证通过。
- 合成 XLSX 为两组 24 行人工数据，已回读检查。
- 仙桃 `status` 已返回 `authorized=true`，`inspect` 成功取得 `violin_flat` 动态 schema。输入说明为首列分类、第二列数值，合成表格符合该布局。
- 用户已完成 DeepSeek API key 配置和 onboarding Finish。`doctor` 返回 `ready=true`、`framework=open-science-agent`，provider 已就绪，UI 的 Main model 已设为 `deepseek-flash`。
- 真实 Flash Agent 会话已通过 `doctor`、`status`、`inspect`，并由宿主发布 636 字节 JSON 记录。文件 SHA-256 与宿主存储一致，产物来源绑定实际 REPL run `notebook-run-1794470151950-2`。会话为 `aed892bf-e3ac-44a5-a78c-e4cb086f1b11`，产物版本为 `94c35365-65d8-483b-bd56-e090d4dbd0d6`。
- 用户切换 Flash 前，一次 Pro 只读测试已经完成。随后新建 Flash 会话并重复通过上述测试，当前绘图沿 Flash 会话执行。

## 真实接入进度

- 用户已确认合成数据绘图计划 `1e820887-515a-4121-a84d-e0b800224d8a`。真实 Flash Agent 完成批准、准备及一次提交，参数与计划一致，随后沿同一任务收集结果，最终状态为 `complete`。
- 当前按用户要求沿用仙桃 CLI 0.1.42 原有上传下载行为和服务返回的下载链接。上传实现已从与 lockfile integrity 一致的官方归档恢复，原生 `plot.js` 的 SHA-256 为 `e74b4bf7b1efce0c76b2e6caa480a990943fef0baa828a3aa2288dedfaf8c3dd`。
- 本次复用了早期版本已上传并生成结果的任务。当前原生上传实现通过官方包字节比对与本地回归验证，真实结果下载及宿主交付由本轮 Flash 会话执行。
- 远端任务号为 `UYsMTUxNDcwOTY4LjE3OWYxn`，已写入脱敏记录的 `remote_task_ids`。
- PDF 为 15,576 字节，TIFF 为 50,736 字节。两份图及 14,823 字节的运行记录已在宿主发布，源文件、宿主文件与 API checksum 一致。
- 产物通过真实 REPL 复制到 Session 工作目录后发布。三份产物的来源均绑定 `notebook-run-1794473253165-24`，宿主 `execution.json` 和 `evidence.json` 核验通过。
- PDF 已用 Poppler 渲染检查，Control 和 Treatment 两组的半小提琴、散点、箱线及图例显示正常。

此前适配器附加了输入 private ACL，输入匿名 Range GET 返回 403，仙桃输入校验成功。结果 PNG、PDF、TIFF 链接未带签名或有效期参数，匿名 Range GET 返回 206，文件魔数符合对应格式。本轮已按用户要求取消适配器附加的访问控制，沿用仙桃现有上传下载行为并完成交付。早期收集失败仍保留在历史事件中，当前运行的 message 已清空。

## Reviewer 兼容修复

2026-11-13 从当前会话的真实 `reviewer.run` 入口复现 `Built-in Agent requires host-provided HTTP MCP servers`。Windows 的 Reviewer 默认将命名管道包装为 stdio 配置，内置 Agent 对该配置执行 HTTP 类型检查时抛出错误。

修复在 Reviewer 的实际 backend 确定后创建 MCP 服务，内置 Agent 使用已有的 loopback HTTP 传输，其余框架使用各自原有的传输选择。服务的 token、审查范围和连接清理由原实现管理。修复部署在本项目的 backend 副本，启动器按摘要核验后选用。

- 14 项 Reviewer 传输回归检查通过，覆盖原错误复现、已连接及新建的固定模型 runtime、外部框架、旧数组请求、loopback 限制和异常清理。
- 同一真实审查入口已完成运行，review ID 为 `cmwecpnzo0000z2ykk9rzm0wi`，模型为 `deepseek-flash`，返回 5 项检查，界面显示 `No issues found · 5 checks`。
- 端到端命令为 `node .sandbox/reviewer-diagnosis/replay-review.cjs`。修复前结果为 `red`，修复后为 `green`。
- 诊断、源码候选和部署摘要位于 `.sandbox/reviewer-diagnosis/`。原安装 bundle 的 SHA-256 为 `f0a58773a1ce376be5fb70e0203d46e978cb110b93cc65bba8bf441f4830abc7`，副本为 `6c4a8d87df5b914ce8ff1692d6b7c3d3cd6f7a1855f15736625af97247217d68`。

## 参数交互实测

2026-11-13 使用真实 Open-Science Agent 与 DeepSeek Flash 完成三个交互场景和一个修复后复查场景，测试答案由测试代理代填，输入沿用人工合成 XLSX。

- 含糊的“调整参数”请求出现主要参数、详细参数和全部参数的范围选择。Plan first 场景先批准仅含参数预览的整体计划，再进入范围选择。
- 详细参数列出 10 个分组，选择雨点组后展示全部 6 个字段，再分批收集修改值。菱形、自定义不透明度 0.35 和抖动宽度 0 正确保留。
- “只改尺寸”由 5×5 cm 改为 8×6 cm，同时保留原标题、Times New Roman 和 8pt 字号。
- “展示全部参数”的输出与实际 schema 逐字段核对，46 个字段全部覆盖。
- 真实模型使用了简写参数，暴露旧适配器在后续准备与提交检查中的格式不一致。修复将简写值和带 `value` 的字段合并为统一格式，保留候选信息。先复现 required parameter 错误，再通过 3 项新增入口回归。修复后的新 Flash 会话中 46 个字段格式一致，数值 0、布尔 false、空标题完整保留。
- 本次产生的 5 份仙桃计划均停留 `planned`，没有上传、准备或提交事件。准备与提交的兼容回归使用本地 fake remote。

10 项实测验收检查通过。证据位于 `.sandbox/open-science/parameter-interaction-tests/verification.json`，截图为同目录的 `detailed-parameters.jpg`。

宿主日志另出现 Windows `ENAMETOOLONG`，发生于 Notebook 文件证据结算。本次参数预览和计划写入均已完成，其对产物发布的影响尚未核查。

## 再次验收

运行 `npm test` 可复查本地行为。需要重新配置模型时，通过 `node scripts/sandbox.cjs model-setup` 打开沙盒 UI。仙桃授权状态可通过 `node skills/xiantao/scripts/adapter.cjs status --json '{}'` 复查。

复查 `status` 和 `inspect`，展示本次计划并取得用户确认，然后完成上传、提交、恢复查询、产物收集及宿主交付，核对实际参数与产物摘要。

调用过程保存在项目 `.sandbox` 中。可分享的单次运行记录为 `record.json`，内部恢复状态为 `state.json`。分发包包含源代码和示例文件，运行中的授权及任务状态保存在各自本地沙盒。
