# 仙桃 Open-Science 内部原型

该项目在独立的 AIPOCH Open-Science sandbox profile 中试用仙桃 `violin_flat` 云雨图。输入为本地 `.xlsx`，输出为仙桃生成的图文件及技能侧运行记录。Agent 从分析请求开始主动明确目标、询问参数，展示计划后按用户的执行范围继续，实际参数变化时重新确认。

## 当前状态

- 适配范围为仙桃 `violin_flat`，依赖固定为 `@helixlife-ai/xiantao@0.1.42`。
- [仙桃 skill](skills/xiantao/SKILL.md) 和 [工作流说明](skills/xiantao/references/workflow.md) 规定计划、确认、上传、执行、恢复和产物交付。
- 仙桃 `status` 已返回 `authorized=true`，`inspect` 已成功。[合成测试文件](skills/xiantao/assets/synthetic.xlsx) 含两组共 24 行人工数据，`group`／`value` 符合当前 schema 的首列分类、第二列数值布局。
- 独立 Open-Science 1.2.1 测试服务已启动，并已发现 `personal-xiantao`。
- 本地测试共 43 项通过，详细结果和当前接入状态见 [验收记录](docs/VALIDATION.md)。
- Open-Science Agent 与 DeepSeek 的沙盒配置及 onboarding 已完成，`doctor.ready=true`，Main model 已设为 `deepseek-flash`。真实 Flash Agent 已通过账号、工具参数检查及宿主记录交付测试。
- 合成数据任务已完成，PDF、TIFF 和脱敏运行记录已发布到 AIPOCH Open-Science，宿主文件摘要及产物来源核验通过。

开发与验收围绕现有仙桃 CLI 接口，覆盖工具发现、输入处理、参数交互、执行、恢复和结果交付。上传与下载沿用仙桃 CLI 0.1.42 的原有行为，使用服务返回的下载链接。运行记录保存实际取得的元数据，以及技能侧生成的输入摘要、参数、任务关联和产物信息。

## 安装与启动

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

修改 skill 后再次运行 `install-skill`，将完整技能复制到该 sandbox 的 personal skills 目录。安装器在已安装技能根目录写入 `runtime-root.json`，供脚本定位本项目依赖。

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

## 验证

```powershell
npm test
node scripts/create-fixture.cjs
```

`npm test` 验证本地实现的行为。fixture 生成脚本写入固定的人工观测并回读检查行数与数值类型。实际远端试用继续检查以下结果。

- 上传后的输入校验通过，最终参数可回显并追溯到用户确认。
- 成功提交后可恢复原任务并下载实际图文件，宿主显示对应产物。

可共享运行记录使用脱敏版本。账号凭据保存在各自 sandbox，输入由对应用户选择并授权上传。
