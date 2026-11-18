# 验收记录

更新日期为 2026-11-19。

## 2026-11-19 首次浏览器授权与重启复用

在 Windows 上用 Open-Science 1.2.2 创建独立测试配置，初始凭证和连接器均为 0。使用仙桃连接器 0.4.0 打开原生授权页，在浏览器确认后，设置命令返回 `authorized`，经 SDK 核对凭证已存入并绑定到启用的连接器。正常重启测试实例后，原有凭证和连接器绑定仍可用。再次运行设置命令返回 `reused`，发现 5 个工具，全程只需在浏览器确认一次。[脱敏回执](../.sandbox/credential-first-login-20261119/acceptance.json)

## 2026-11-18 Open-Science 凭证接入

Skill 0.4.0 与独立 Windows 本地 stdio 连接器通过 219 项本地回归。测试覆盖凭证绑定和续期、传输中断、隔离工作区、校验值、长操作轮询以及原生运行恢复。正式 Open-Science 原生导入的 33 个 Skill 文件与 ZIP 逐项一致。独立包解压后可启动，不需要另装 npm 依赖。[连接器设置](../connector/README.md) [测试输出](../.sandbox/credential-acceptance/unit-tests.txt) [安装核验](../.sandbox/credential-acceptance/installation.json)

Windows 实际 Notebook 先以一次性测试值核对了凭证库注入，未向仙桃发请求，测试连接器和凭证已清理。随后把此前已授权的仙桃账号存入 Open-Science 凭证库，系统发现 5 个工具，真实 `host.mcp` 调用返回 `authorized=true`。使用更新后的客户端只读恢复两条原生运行，均沿原运行目录，状态及运行记录摘要未变。[宿主注入](../.sandbox/credential-acceptance/host-smoke.json) [授权状态](../.sandbox/credential-acceptance/probe-status.json) [旧运行恢复](../.sandbox/credential-acceptance/legacy-recovery.json)

首次尝试重启时，桌面窗口持有 Chromium 文件锁，宿主凭证检查返回 `cookies` 读取 `EBUSY`。经用户确认，完整退出并重新打开桌面应用，核对新后端进程和 Notebook 就绪状态。[重启核验](../.sandbox/credential-acceptance/restart.json)

重启后的两个独立 Notebook 均通过凭证库复用原仙桃授权。合成工作簿的 `violin_flat` 云雨图只提交一次，交付 PDF、TIFF、XLSX、报告 ZIP 和可分享运行记录。5 个 Artifact 均从宿主重新下载并核对大小、SHA-256 及实际 Notebook 生成记录。另一个只读会话返回 10 条云端候选及 1 条已保存的 GSEA 分析记录，提交次数为 0。两个 Notebook 的连接器工作区不同，扫描的 78 个文件中未发现仙桃凭证值或原生 token 文件。再次运行本地设置命令，结果为 `reused`，连接器仍发现 5 个工具。[独立实测核验](../.sandbox/credential-acceptance/independent-live.json) [凭证文件扫描](../.sandbox/credential-acceptance/credential-disclosure-check.json) [设置复用](../.sandbox/credential-acceptance/setup-repeat.json)

## 2026-11-18 验证记录与案例接续收尾

目录已回填 24 条采用的真实运行证据，覆盖 17 个模块。来源包括早期验收 7 条、四个多模块研究案例 16 条、云端过滤与预处理验收 1 条。此次复核比对了 24 份运行记录及 114 个仙桃服务输出文件的摘要，并保存实际测试版本、输入来源和输出格式。当前有 389 个已接入模块，其中 17 个有真实服务调用与产物交付证据，372 个待逐项验证。`gds_diff` 保留不可用标记。保有原验收材料的工作区可以运行 `node scripts/update-tool-verification.cjs` 进行只读复核，加 `--write` 回填目录。[证据来源清单](../scripts/verification-sources.json) [工具目录](../skills/xiantao/references/adapted-tools.json)

案例调度在取消后记录同一会话已关联的仙桃任务，并在接续前刷新任务状态。已有结果进入收集或交付，有提交记录的任务沿原 `run_id` 恢复。若启动响应丢失，重试复用已保存的接续请求与幂等键。新下游步骤可以继续执行。同一步有意重算时通过 `--recompute <run_id> --reason <说明>` 记录目标和原因。外部案例控制脚本的改动以补丁保存，已在原脚本副本验证。[接续实现](../scripts/study-recovery.cjs) [控制脚本补丁](../scripts/study-controller-integration.patch)

Cox 案例按历史取消时点离线重放。接续逻辑找回了已提交一次、当时已出结果的原 Cox 任务，并生成复用该结果的指示。SDK 接续启动和新增仙桃分析调用均为 0。[离线重放命令](../scripts/replay-study-recovery.cjs) [重放结果](../.sandbox/study-recovery-20261118/archived-cox-replay.json)

全量本地回归 188 项通过。新增覆盖验证回填和目录更新、取消后复用结果、提交状态未明的恢复、活跃会话、启动响应丢失、下游步骤及明确重算。[测试输出](../.sandbox/closeout-20261118/unit-tests.txt)

Skill 0.3.0 与仙桃 CLI 0.1.42 的收尾构建为 468,291 字节、32 文件，ZIP SHA-256 为 `a874e4a32a6ca5753d8449402f5e2987fa9b8e0ce829141f0e0bbad0322e1847`，28 项资源的清单 SHA-256 为 `cb63a7932ad5f01c5a6a697a98c4acad0b21d61a454c708a727a79daf0df4779`。已通过官方校验器和本机原生 ZIP 预览、替换及重复导入。源码、ZIP、安装文件和 Agent 实际加载的副本摘要逐项一致，`imported-xiantao` 保持启用，Skill 与 Agent 访问设置一致。旧目录缓存失效后可查到 17 个已验证模块，两条已完成运行的状态、记录文件和批准摘要均与升级前相同。[本机安装与恢复核验](../.sandbox/closeout-20261118/installation-verification.json) [Agent 加载文件核验](../.sandbox/closeout-20261118/agent-projection.json)

## 2026-11-18 不可用模块标记

按用户要求，将服务名称为“占位/不可用”的 `gds_diff` 暂标为不可用模块。目录新增 `availability.status: unavailable`，原因来源为服务菜单，原有 `XTData` 输入边界及技术接入状态保留。工作流说明按该标记展示模块状态，路线图记录后续依据服务可用性和输入协议重新核查。

164项现有测试通过。更新后的32文件标准包已原生替换本机Skill，SHA-256为 `e1b8306471e92305bb0bcd0d51359d629345b562f4ec7733fbb9d4be94128aa9`。源码、包及正式安装逐文件校验一致，既有运行目录的物化仅更新内置目录，模块查询已返回不可用标记，两个已完成运行的state摘要核对相同。[标记与安装核验](../.sandbox/gds-unavailable-20261118/verification.json)

## 2026-11-18 云端过滤与预处理参数

Skill 0.3.0 已接入 `cloud_options.data_filter` 和 `cloud_options.data_process`，复用仙桃 CLI 0.1.42。计划、首次准备和提交前编辑均支持这两项，候选与实际采用值通过在线 schema、参数回显和运行记录展示。编辑请求在准备前持久化，编辑失败保留基线和待处理请求，旧运行继续使用原摘要与断点。

本地164项测试全部通过，其中新增15项覆盖选项选择、首次准备、失败重试、同批参数保留、服务未采纳请求、陈旧候选刷新及旧v3恢复。现有v1/v2和打包、运行时检查通过。[测试输出](../.sandbox/cloud-options-20261118/unit-tests.txt)

标准包为456,726字节、32个文件，SHA-256为 `fcc9c643047cbe90c05fcc9c54e627fb5e2340d3f38c372e39021de16284d351`。已通过原生接口更新正式安装的 `imported-xiantao`，32个文件与源码及ZIP逐项一致，28项运行资源摘要有效。[包校验](../dist/xiantao-validation.json) [正式安装核验](../.sandbox/cloud-options-20261118/installation-check.json)

正式Open-Science Agent与DeepSeek Flash在会话 `0abd697b-3bfe-4a64-a684-e4bc4365dc8e` 完成一次TCGA-LUAD／CXCL9免疫分组图验证。计划保留未去重过滤，首次 `prepare` 修改为“去除正常+去除无临床信息+去除重复”，服务实际回显与选择一致。预处理实际候选只有 `log2(value+1)`，按固定值呈现。新鲜适配器回读同一运行后完成一次提交，运行 `84698545-1ec0-4573-aa61-affc125cc8d8` 已完成。

去重前实表为539条RNAseq样本、516名患者，去重后为516条样本、516名患者，额外重复样本由23条降为0。患者集合一致，高低表达组各258条。旧运行 `f0a83d2a-1c7f-4b5b-98bf-d00dfb02064d` 的恢复读取也通过，原state文件SHA-256前后相同。[实际参数与运行验证](../.sandbox/cloud-options-20261118/results/CLOUD_OPTIONS_VALIDATION.json)

5个原始服务文件、1份运行记录及1份验证JSON，共7个Artifact已完成实际下载、字节数、SHA-256和发布存储一致性核验。全部文件关联真实完成的REPL复制或写入记录，图件已查看。[交付核验](../.sandbox/cloud-options-20261118/delivery-verification.json) [生成记录核验](../.sandbox/cloud-options-20261118/artifact-producer-check.json) [图件预览](../.sandbox/cloud-options-20261118/group-comparison-preview.png)

## 2026-11-17 目录分类修复与正式安装更新

本轮修复与验收已完成。复核确认，2026-11-16 扫描的 402 个菜单项包含 12 个 `category_*` 导航节点和 390 个分析模块。389 个模块可用当前 CLI 输入接口表达，`gds_diff` 使用 `XTData`，构成余下 1 个接口能力边界。历史记录中 12 个导航节点的参数查询错误来自客户端将其误识别为分析模块。

已重新获取线上菜单，并复用身份匹配的参数回执核查模块。390 个分析模块的结果为 389 个已接入、1 个输入不支持、0 个接口阻塞。原有 389 个已接入模块的标识与验证状态全部保留，7 个真实验证工具和 `group_plot` 均保留。[目录复核记录](../.sandbox/category-navigation-fix/catalog-audit.json)

本轮本地回归 149 项全部通过，失败及跳过均为 0。最终 [Skill ZIP](../dist/xiantao.zip) 为 454,301 字节、32 个文件，SHA-256 为 `ce567b41e839f9601989da75178a8cc787a1f1ec227f9a2bfd3e48e9a4eea6bb`，资源清单 SHA-256 为 `c02935077e85179afba48e822bd7e1f9aa54337c9a9cf6682629cd5d2bf0279c`。[本地回归与包记录](../.sandbox/category-navigation-fix/local-regression.json)

常用 App 的原生 ZIP 预览识别 1 个 `xiantao`、32 个文件、MIT 声明，跳过 0 项。通过 `replaceId: 'imported-xiantao'` 更新后，32 个包文件与冻结源码、正式安装逐项字节数和 SHA-256 一致。正式安装额外包含 App 生成的 `.source.json`。更新前后 25 个 Skill 的启用设置及 2 个 Agent 的技能访问设置一致，目标为 `enabled: true`、`activationPolicy: user-controlled`。再次导入同包返回 `unchanged`，列表仍只有一个 `xiantao`。[正式安装核验](../.sandbox/release-repair-20261117/official-install-verification.json)

既有测试配置中的旧 Session 缓存升级与新 Session 只读资源准备均已通过真实 REPL 标记核验。旧缓存从 402 项更新为 390 个模块，12 个导航节点单独保留，`group_plot` 和实际热图模块均可查询。物化后资源清单匹配本轮摘要，旧运行的 `state.json`、`record.json` 与宿主产物保持原内容。[会话执行记录](../.sandbox/category-navigation-fix/navigation-fix.json)

既有测试配置中的 Open-Science Agent 与 DeepSeek Flash 完成三个新运行，共交付 20 个产物。运行资源与本轮清单、冻结源码逐项一致，原有运行状态、记录和产物保持完整。

| 输入类型 | 工具 | 仙桃运行 ID | 交付产物数 |
| --- | --- | --- | --- |
| 上传 | `group_plot` | `98e120ed-a179-486a-bb4d-86dd1206316f` | 6 |
| 云端数据 | `km_plot_gene` | `9ed82b6f-8b4c-43f0-9742-ac73dc5fe35a` | 8 |
| 历史记录 | `gsea_plot2` | `4cec24cc-e050-4f9d-9014-c3ff6c099598` | 6 |

20 个产物全部通过 HTTP 200、MIME、字节数、SHA-256 和实际已完成 REPL 的 `producerRunId` 核验。云端场景使用实际 TCGA-ESCC 数据及 `TP53[ENSG00000141510.18]`，记录绘图使用实际 `record_id` 和首行通路 `REACTOME_CELL_CYCLE_CHECKPOINTS`。独立可打开性检查为 20/20，包含 3 个 PDF 的渲染与查看。[真实任务与资源核验](../.sandbox/category-navigation-fix/verification.json) [产物可打开性记录](../.sandbox/category-navigation-fix/artifact-open-check.json) [本轮会话验收摘要](../.sandbox/category-navigation-fix/acceptance-summary.json)

用户解锁后，已通过正式安装 App 的 Resource center → Skills → Installed 25 → Imported 1 实际找到唯一 `xiantao` 条目，打开详情后显示 Imported、Updated today、当前英文说明、MIT 和 1 个 Agent 的可用性入口。此前锁屏造成的界面操作失败保留为历史观察，最新 AX 与截图已确认管理页及详情可见。[正式界面观察](../.sandbox/release-repair-20261117/official-ui-observation.json) [详情截图](../.sandbox/release-repair-20261117/official-xiantao-details.png)

下列 2026-11-16 及更早记录保留对应日期和当时摘要。

## 2026-11-16 全量目录与通用接口验收

当轮沿用仙桃 CLI 0.1.42，扫描了 402 个菜单项，390 个分析模块成功取得 schema，其中 389 个模块可用当前 CLI 的输入表达调用。旧版客户端另将 12 个导航节点作为模块查询参数，回显保存在当轮原始记录中。2026-11-17 已校正其归因。服务标为占位的 `gds_diff` 返回 `XTData` 输入，记录为现有接口能力边界。

| 输入类型 | 接入工具数 | 核查结果 |
| --- | --- | --- |
| 上传 | 302 | 286 个单文件、16 个双文件工具 |
| 云端数据 | 42 | 当前 schema 字段、实际数据集标识及动态候选查询 |
| 历史记录 | 45 | 当前记录字段和明确的 `record_id` |

完整目录包含工具标识、分类、输入方式、接入状态和独立的执行验证字段。构建阶段保存参数摘要，运行阶段针对选中的工具在线取得 schema。菜单 UUID 或 route 变化时重新核查当前能力和验证状态，旧身份信息保存在历史验证中。

本地测试 140 项全部通过。新增覆盖目录分类与刷新、身份变化、云端数据固定选择、动态参数搜索及联动、嵌套值与 `0/false` 保留、无文件输入、非表格文件、纯文本结果、通用分析保存及旧运行恢复。当前有效目录没有无文件输入工具，该分支通过本地测试核验。

32 文件标准 ZIP 已通过临时干净 Skill Store 的原生预览与导入，MIT 保留，重复导入返回 `unchanged`。源码、ZIP、实际导入文件逐项字节数与 SHA-256 一致，28 项运行资源包括完整目录查询逻辑及原生 `xiantao-cloud.js`。包中仅包含 Skill 资源，目录摘要保留服务元数据，运行状态和参数默认值在本地测试缓存中维护。

完整参数查询回执位于 `.sandbox/catalog-inventory/`，原生导入证据位于 [.sandbox/full-catalog-validation/package-import.json](../.sandbox/full-catalog-validation/package-import.json)。本轮先完成全量接入，逐工具真实执行状态按实际交付证据更新。

### 真实会话与交付

本轮使用现有 AIPOCH Open-Science 1.2.1 测试配置，在五个新会话中由 Open-Science Agent 与 DeepSeek Flash 完成最终七次仙桃运行。输入为公开服务示例、公开云端数据或 24 行人工数据，账号复用既有授权并限定于各会话本地 CLI 配置。

| 工具 | 场景 | 仙桃运行 ID | 交付产物数 |
| --- | --- | --- | --- |
| `km_plot_gene` | 云端数据与 TP53 动态参数 | `306d892c-9797-4603-90a6-2b0703ffadb2` | 8 |
| `group_plot` | 通用单文件上传 | `d2242a5d-16d1-4696-bfb6-9e03043825b1` | 6 |
| `gsea_plot` | 原有 GSEA 记录重绘 | `aab796f6-6d7f-4871-a9b5-60830c654f4f` | 6 |
| `gsea_plot2` | 通用 v3 记录重绘 | `c65ae351-5f34-4795-8f2e-08d5c2d2311f` | 6 |
| `gsea_analysis` | 公开示例 GSEA 分析 | `f5729bcd-10dc-4916-9835-354678dca8a0` | 4 |
| `gsea_customize` | 自定义基因集双文件上传 | `2066cb89-7c8a-4fac-a372-e6070347027d` | 4 |
| `violin_flat` | 24 行人工数据云雨图 | `3972b04c-7b04-408f-99f0-c7be5e72773d` | 5 |

最终 39 个产物全部通过实际 HTTP 200、MIME、字节数、SHA-256、来源文件和真实已完成 REPL 的 `producerRunId` 核验。GSEA 分析返回 595 行，两种绘图均使用同一实际分析记录及首行通路 `REACTOME_CELL_CYCLE_CHECKPOINTS`。云端场景采用实际返回的 TCGA-ESCC 数据及 `TP53[ENSG00000141510.18]`，搜索返回的当前已选值与 schema 默认值均作为真实选项证据。

首次通用上传实测暴露参数刷新覆盖上传校验 `duid` 的问题。修复后上传与记录输入沿原生准备流程保留该标识，并补充直接回归。原始“文件丢失-2”回显及其校验值已保留，旧运行依据该实际回显恢复拒绝原因，再通过适配器转为失败。修复版在新会话中完整重跑上传并交付成功。最终五个场景均使用同一修复版适配器，早期尝试独立保存在验收历史中。

实际会话、产物及恢复证据见 [acceptance.json](../.sandbox/full-catalog-validation/acceptance.json)、[agent-verification.json](../.sandbox/full-catalog-validation/agent-verification.json) 和 [upload-rejection-migration.json](../.sandbox/full-catalog-validation/upload-rejection-migration.json)。产物可打开性检查见 [artifact-open-check.json](../.sandbox/full-catalog-validation/artifact-open-check.json)。

### 最终包与升级复查

2026-11-16 的标准 Skill 包为 453,712 字节、32 个文件，SHA-256 为 `f3d1de519b1cd857ada18e1087f6ea0c4e37ca01072e7799f120fc3e4a56587e`。当轮包内目录含 7 个已真实验证工具。5 个 PDF 已解析、渲染并查看，5 个 TIFF、9 个 XLSX、4 个 DOCX、2 个 PPTX、7 个 ZIP 和 7 个运行记录 JSON 均可打开。

当轮七次最终计算统一使用资源清单 `23447e655923a7f63d78d249cf8440d74e4e30e641a51fa1572e81e900c3455f`，分析适配器 SHA-256 为 `aeae9a793a03bdeeae14154332a9007de96cdfe672199a284762a08566aa87e8`。当轮最终交付包资源清单为 `1906dccbef755f9e9f34cfe0254ea0e8f5345cc111c3fc8b69dfa370059ecd52`，新增目录验证标记及运行加载时的派生目录缓存更新逻辑。

当轮五个原会话随后均完成只读升级复查，实际更新资源为 `scripts/runtime.cjs` 和 `references/adapted-tools.json`，适配器、分类器及固定依赖与计算版本字节一致。复查时账号状态正常，目录显示 7 个已真实验证工具，39 个原产物及运行记录再次通过独立校验。当轮无未决计算、待批准操作或待交付文件。[2026-11-16 全局验收摘要](../.sandbox/full-catalog-validation/agent-acceptance-summary.json)

## 2026-11-13 标准市场 Skill 验收

本地测试 92 项全部通过，包含既有 70 项和新增的 22 项市场包、资源准备及更新回归。构建使用已安装 Open-Science 的官方 `@aipoch/skills` 检查、导出和归档读取接口，并核对市场单 Skill 路径、大小限制、资源摘要和许可证据。

- 当时的标准 Skill 包共 386,407 字节，包含 30 个文件，SHA-256 为 `b9eab37efdf306a22db1a5dbe4da9349b68a6c05980f9e59e766b9f6d7b497c6`，对应源码提交 `1aceebf`。[历史源码版本](https://github.com/bobo-xxx/xiantao-open-science-skill/commit/1aceebfcafb6297923cf05fda1902832ad88c6cd)
- 当时的包校验记录包含文件清单、摘要、依赖许可和待填的投稿来源。
- 临时干净 Skill Store 的原生 ZIP 预览与导入通过，MIT 声明保留，导入后的 30 个文件与包内摘要逐一一致。
- Agent 通过实际 `host.skills.read` 准备运行目录，26 个文本资源均通过字节数和 SHA-256 校验。CLI 库和 XLSX 读取资源随 Skill 分发，实际运行从 Session 的 Notebook 目录加载。
- 重复准备、并发准备、保留已有状态及更新后的 CommonJS 模块缓存刷新均有本地回归覆盖。

真实验证使用现有已配置的 AIPOCH Open-Science 1.2.1 测试应用，在三个新 Session 中使用 Open-Science Agent 与 DeepSeek Flash 执行。原生导入测试使用上述临时干净 Skill Store，两个测试环境分别记录。账号测试复用既有授权，仅在各 Session 本地的原生 CLI 配置目录内准备授权数据。

| 场景 | 仙桃运行 ID | 已交付产物数 |
| --- | --- | --- |
| 公开示例 GSEA 分析 | `f58c210a-2e66-4437-a8c0-1a3c563ce9b0` | 4 |
| 上述实际记录重绘 | `f17f8ea6-ad8d-41c2-9708-da9ea17ca824` | 6 |
| 本地合成 XLSX 云雨图 | `c7b0afa0-7f2a-4d3c-80c3-b46f4c187822` | 5 |
| 基因集 CSV 与分子 XLSX 双文件 GSEA | `570247cc-110a-4eea-b388-16d01e17ebce` | 4 |

三个场景、四个仙桃运行全部为 `complete`，19 个产物均通过实际 HTTP 200、MIME、字节数、SHA-256、原始输出及已完成 REPL 的 `producerRunId` 核验。GSEA 分析返回 595 行结果，重绘选择实际首行通路 `REACTOME_CELL_CYCLE_CHECKPOINTS`，保存记录与绘图输入的关联一致。双文件分析返回 34 个基因集结果。

首次无人值守准备被应用的一次性代码批准要求拦截，随后通过正常 UI 批准该次 Notebook 资源准备并继续。后续用例沿应用既有权限机制完成。

真实计算时资源清单 SHA-256 为 `1c27592fcc2ad8a0d26ae83f7770616a09ea68e0918257c596cf6ceaad28b4a6`。最终修复资源更新后的模块缓存刷新问题，当前清单 SHA-256 为 `79330abb5eb370a5d4e2f3dc335ab478531890af0a5e696661c1b177593a19b6`。三个原 Session 随后均完成资源更新及 `doctor`、`catalog`、`status` 检查，资源源文件、物化回执和实际 REPL 标记一致。更新仅涉及运行加载脚本，计算使用的适配器和全部 vendor 字节一致，19 个既有产物与运行记录保持完整。

本机完整证据见 [.sandbox/marketplace-validation/verification.json](../.sandbox/marketplace-validation/verification.json) 和 [acceptance.json](../.sandbox/marketplace-validation/acceptance.json)。包生成和本地导入验收已完成，公开源码来源与官方市场审核发布的状态见[市场交付说明](MARKETPLACE.md)。

## 多工具扩展验收

- 本地测试 70 项全部通过，新增 27 项覆盖工具隔离、v1 摘要兼容、v2 输入、双文件断点、固定记录选择、保存响应丢失恢复及数据交付。
- 英文 Skill 格式校验通过。新版 Skill 已安装至当前沙盒的 `personal-xiantao`。
- 真实测试使用 AIPOCH Open-Science 1.2.1、Open-Science Agent 和 DeepSeek Flash，输入为服务公开示例或人工合成数据。

| 场景 | 仙桃运行 ID | 已交付结果 |
| --- | --- | --- |
| 服务示例 GSEA 分析 | `dff54fb5-8bc1-4394-9874-548939548d59` | Excel、Word、报告 ZIP 和运行记录 |
| 上述分析结果重绘 | `f605ae25-b738-44d9-98f2-8029582e21d5` | PDF、TIFF、可视化 ID 的 Excel/Word、报告 ZIP 和运行记录 |
| 本地单文件上传分析 | `9a96d537-6f8d-480a-95ed-b7da63060b5a` | 分析产物和运行记录 |
| 本地上传结果的追加重绘 | `e07dd445-87b5-4f42-8103-1e8491557466` | 图形、可视化 ID 表、报告包和运行记录 |
| 自定义基因集双文件分析 | `cba465f5-e81c-40e0-a98a-b4cdae818254` | Excel、Word、报告 ZIP 和运行记录 |
| 云雨图回归 | `e32f5fca-5d21-49e7-9c34-5b9026627e50` | PDF、TIFF、Excel、报告 ZIP 和运行记录 |

四个测试场景、六个仙桃运行均为 `complete`，29 个最新宿主产物全部通过字节数、SHA-256 和实际 REPL 来源核验，计算与交付均已完成。

服务示例的分析结果表有 595 行，重绘选择实际结果中的 `REACTOME_CELL_CYCLE_CHECKPOINTS`。自定义分析使用当前 schema 提供的 54,063 字节基因集 CSV 和 320,184 字节分子 XLSX，分别绑定 `gene_set`、`data`，结果表返回 34 个基因集。该场景按仅分析的请求完成交付。

当前服务在异步 GSEA 分析完成后已通过 `gsea_plot` schema 返回可选记录。适配器依据实际返回的记录 ID 和来源模块关联结果，继续使用各自的 `fuid`、`record_id` 字段。需要新保存时使用包含运行 ID 的名称，保存响应不明时先核对原尝试及候选记录。

初版单文件测试提示额外包含绘图要求，因此该测试又执行并交付了一次两通路重绘。后续测试提示已限定具体任务，双文件场景完成了仅分析交付。

各产物均经真实 `repl_execute` 复制至其 `process.cwd()` 返回的 Notebook 工作目录，再以实际复制运行的 `producerRunId` 发布。验证程序核对 API 文件大小及 SHA-256、宿主文件证据和实际 REPL 执行来源。Excel/Word/ZIP 已做归档及 XML 结构检查，GSEA PDF 已渲染检查，TIFF 可解码。

本机证据位于 `.sandbox/multitool-validation/verification.json`，会话与测试入口位于同目录的 `acceptance.json`、`probe.cjs` 和 `verify.cjs`。

## 云雨图原型验收

- 使用真实安装的 Open-Science 1.2.1 和其 Node.js 22.23.4 启动独立测试服务。
- 测试服务使用本项目的独立 profile、数据、安装状态和本地浏览器配置目录。
- 实际服务监听本机回环地址，启动时分配的 Web 端口为 51870。重新启动时以 `status` 的实际端口为准。
- 原生 `doctor` 已识别技能 `personal-xiantao`。
- 启动、安装技能、准备模型运行时后，抽查的生产配置和授权文件的大小、修改时间与操作前基线相同。核对过程仅取文件元数据。
- 早期本地行为测试共 43 项通过，覆盖执行确认、文件散列与独占输入快照、准备阶段断点恢复、prepared 复用、提交结果不明时恢复、异步状态识别与有界等待、历史歧义、收集失败记录及恢复、敏感信息脱敏、沙盒隔离、兼容 backend 选择和参数格式兼容。技能格式验证通过。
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

复查 `status` 和 `inspect`，展示本次计划并沿用户已有授权完成上传、提交、恢复查询、产物收集及宿主交付，核对实际参数与产物摘要。用户要求预览或等待确认时，在对应阶段暂停。

调用过程保存在项目 `.sandbox` 中。可分享的单次运行记录为 `record.json`，内部恢复状态为 `state.json`。分发包包含源代码和示例文件，运行中的授权及任务状态保存在各自本地沙盒。
