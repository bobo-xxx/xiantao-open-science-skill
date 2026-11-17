# 仙桃 AIPOCH Open-Science Skill

该项目开发面向 AIPOCH Open-Science Skill 市场的仙桃分析 Skill，采用内置工具目录与在线动态参数。2026-11-16 的菜单扫描包含 402 项，经复核应分为 12 个导航节点和 390 个分析模块。其中 389 个模块可由现有 CLI 输入接口表达，覆盖基础绘图、表达差异、功能富集、交互网络和临床分析等场景。输入支持命名本地文件、服务示例、已保存分析记录及云端数据，输出为服务实际返回的图形、数据文件、文本结果和技能侧运行记录。Agent 从分析请求开始明确目标、选择工具、询问参数并持续完成交付。

## 当前状态

- 已完成 389 个工具的输入与调用路径接入，其中上传型 302 个、云端数据型 42 个、历史记录型 45 个。目录分别记录接入和实际执行验证状态，依赖固定为 `@helixlife-ai/xiantao@0.1.42`。
- 12 个 `category_*` 项属于导航节点，旧版客户端将其误识别为分析模块并查询参数，产生了历史错误记录。当前模块范围为 390 个，包含 389 个已接入模块和 1 个使用 `XTData` 的 `gds_diff`，后者超出现有 CLI 的输入表达能力。
- 2026-11-17 已重新获取线上菜单并核对分类，结果为 390 个分析模块、389 个已接入、1 个输入不支持、0 个接口阻塞，原有 7 个真实验证标记均保留。
- [仙桃 skill](skills/xiantao/SKILL.md) 和 [工作流说明](skills/xiantao/references/workflow.md) 规定计划、确认、上传、执行、恢复和产物交付。
- 仙桃 `status` 已返回 `authorized=true`，`inspect` 已成功。[合成测试文件](skills/xiantao/assets/synthetic.xlsx) 含两组共 24 行人工数据，`group`／`value` 符合当前 schema 的首列分类、第二列数值布局。
- 开发沙盒使用 `personal-xiantao`。2026-11-17 已通过原生替换接口更新常用 Open-Science 的 `imported-xiantao`，32 个包文件与源码逐项一致，启用状态和 Agent 访问设置核对通过，重复导入同包返回 `unchanged`。
- 本轮本地回归 149 项全部通过，最终 ZIP 为 454,301 字节、32 个文件。旧 Session 缓存升级、新 Session 资源准备，以及上传、云端、历史记录三类真实任务均通过复查，20 个新产物全部交付并完成可打开性核验。常用 App 的 Resource center → Skills → Imported 下已实际确认 `xiantao` 条目和详情可见。包摘要和会话证据见[验收记录](docs/VALIDATION.md)。
- 2026-11-16 已有 7 个工具完成真实运行与交付验证，五个最终场景共交付 39 个产物，当轮标准包升级后复查通过。其余已接入工具的逐项实测状态在目录中独立维护。
- 后续开发顺序、阶段状态和完成条件见 [开发路线图](docs/ROADMAP.md)。
- Open-Science Agent 与 DeepSeek 的沙盒配置及 onboarding 已完成，`doctor.ready=true`，Main model 已设为 `deepseek-flash`。真实 Flash Agent 已通过账号、工具参数检查及宿主记录交付测试。
- 合成数据任务已完成，PDF、TIFF 和脱敏运行记录已发布到 AIPOCH Open-Science，宿主文件摘要及产物来源核验通过。

开发与验收围绕现有仙桃 CLI 接口，覆盖工具发现、输入处理、参数交互、执行、恢复和结果交付。上传与下载沿用仙桃 CLI 0.1.42 的原有行为，使用服务返回的下载链接。运行记录保存实际取得的元数据，以及技能侧生成的输入摘要、参数、任务关联和产物信息。

## 标准 Skill 交付

发布内容位于 `skills/xiantao/`，包含 `SKILL.md`、脚本、参考资料、示例资源、MIT 许可证和所需的精简 CLI/XLSX 运行资源。市场安装后，Agent 通过 `host.skills.read` 读取随包文件，在 Notebook 工作目录中准备运行资源，再调用适配器。用户通过仙桃原生登录流程授权账号。

```powershell
node scripts/package-skill.cjs
```

构建产物为 `dist/xiantao.zip`，校验结果为 `dist/xiantao-validation.json`。市场投稿的源仓库、固定提交、许可证证据与审核流程见[市场交付说明](docs/MARKETPLACE.md)。

## 工具目录与动态参数

`catalog` 使用随 Skill 分发的工具索引，可按 `query`、`category`、`input_mode`、`integration_status` 和 `verification` 筛选，并支持 `offset`、`limit` 分页。选择工具后，通过 `inspect` 在线取得当前字段、默认值及输入要求。`cloud` 查询实际云端数据候选，`specific_search` 根据已准备运行的输入查询基因或临床变量等动态选项。

`catalog({ refresh: true })` 刷新当前账号的菜单，新发现条目在取得有效参数后更新接入状态。工具 UUID 或路由变化后重新核查能力，原有验证保存在历史记录中。完整目录和参数核查由开发构建命令执行，结果缓存于本地 `.sandbox/catalog-inventory/`。

```powershell
node scripts/refresh-tool-catalog.cjs
node scripts/refresh-tool-catalog.cjs --refresh
```

首次命令复用已核对的参数缓存，`--refresh` 重新查询。两者均仅采集菜单和参数元数据。新工具使用 v3 运行状态，已有 v1/v2 运行继续按原版本恢复。

## 开发沙盒的安装与启动

在 PowerShell 中进入项目。需要 Node.js 22.13 或更新版本，以及本机已安装的 Open-Science 1.2.1。启动器的 `doctor` 输出实际程序位置和版本，网络代理使用 `127.0.0.1:7890`。

```powershell
Set-Location 'E:/codex/xt/xiantao-open-science-sandbox'
npm ci --cache .sandbox/npm-cache --no-audit --no-fund
node scripts/sandbox.cjs doctor
node scripts/sandbox.cjs init
node scripts/sandbox.cjs install-skill
node scripts/sandbox.cjs start
```

启动结果包含分配到的端口、profile 和数据目录。当前项目的运行状态位于 `.sandbox/open-science/`。启动器复用已安装的 Node 运行时，后端位置以输出中的 `cliPath` 为准。个人授权与运行状态写入该项目的 sandbox，多位试用者分别使用自己的项目目录和账号。

本机测试实例已应用 Windows Reviewer 的 HTTP MCP 兼容修复，backend 副本位于 `.sandbox/reviewer-diagnosis/backend`。启动器读取 `.sandbox/open-science/backend-override.json`，核对原安装和副本摘要后使用该副本。审查复现与验收材料位于 `.sandbox/reviewer-diagnosis/`。

首次在此 profile 配置模型时打开沙盒设置入口。

```powershell
node scripts/sandbox.cjs model-setup
```

`model-setup` 输出沙盒 URL，在 UI 中选择 Open-Science Agent 与 DeepSeek，填写 API key 后点击 `Test & continue`。`url` 可再次取得带访问凭据的本地链接，供本人打开。状态查询与停止命令如下。

```powershell
node scripts/sandbox.cjs status
node scripts/sandbox.cjs stop
```

修改 skill 后再次运行 `install-skill`，将完整技能复制到该 sandbox 的 personal skills 目录。

## 仙桃账号登录

在此 sandbox 的 Open-Science 会话中使用 `$xiantao`，执行 `doctor` 与 `status`。尚未授权时执行 `login`，用自己的仙桃账号打开返回链接并完成授权，再执行 `status`。模型授权与仙桃授权分别完成。

从本地 PowerShell 检查同一适配器可使用以下命令。

```powershell
node skills/xiantao/scripts/adapter.cjs doctor --json '{}'
node skills/xiantao/scripts/adapter.cjs login --json '{}'
node skills/xiantao/scripts/adapter.cjs status --json '{}'
node skills/xiantao/scripts/adapter.cjs inspect --json '{"tool":"violin_flat"}'
```

## 一次绘图

可在 sandbox 会话中提出以下请求，并提供本地文件绝对路径。

> 使用仙桃 skill 分析 `E:/codex/xt/xiantao-open-science-sandbox/skills/xiantao/assets/synthetic.xlsx`。

Agent 主动确认分析目标并引导默认、主要或详细参数的选择。Skill 通过真实 `repl_execute` 调用适配器，执行计划返回 `run_id` 与 `approval_digest`，按用户已有执行请求记录授权并上传。用户要求仅预览或等待确认时，停在对应阶段。若上传后取得的实际参数与计划有需要重新确认的变化，skill 会先展示变化。提交使用已准备的同一快照，后续沿已有 `run_id` 查询并收集产物。

图与脱敏运行记录经 Open-Science 的真实 `write_artifact_file` 交付，来源指定 `localPath`，并关联实际生成文件的宿主 runId。完整动作参数见 [工作流说明](skills/xiantao/references/workflow.md)。

GSEA 可从“使用仙桃 skill 对附件的基因排序表做 GSEA 分析，并根据分析结果绘图”开始。Agent 会明确物种、基因集及参数策略，分析完成后关联实际分析记录并选择通路。自定义基因集分析分别提供基因集矩阵和分子排序列表。仅要求分析时交付分析产物。

## 验证

```powershell
npm test
node scripts/create-fixture.cjs
```

`npm test` 验证本地实现的行为。fixture 生成脚本写入固定的人工观测并回读检查行数与数值类型。实际远端试用继续检查以下结果。

- 上传后的输入校验通过，最终参数可回显并追溯到用户确认。
- 成功提交后可恢复原任务并下载实际图文件，宿主显示对应产物。

可共享运行记录使用脱敏版本。账号凭据保存在各自 sandbox，输入由对应用户选择并授权上传。
