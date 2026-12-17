# Developing the Xiantao Skill

Use Node.js 22.13 or later. Run the following from the repository root with the Open-Science `@aipoch/skills` validator available.

```powershell
npm ci
npm test
node scripts/package-connector.cjs
```

The packaging command builds both archives under `dist/` and writes `xiantao-validation.json`. For the Skill alone, run `node scripts/package-skill.cjs`. If the desktop installation does not expose the validator in the default location, pass `--skills-module` with the path to the installed `@aipoch/skills` package. Check the test summary for skipped native integration tests when the validator is unavailable.

See the [connector guide](../connector/README.md), [marketplace submission notes](MARKETPLACE.md) and [validation log](VALIDATION.md). Links into `.sandbox/` in historical notes refer to local test evidence.

## 工具目录与动态参数

`catalog` 使用随 Skill 分发的工具索引，可按 `query`、`category`、`input_mode`、`integration_status` 和 `verification` 筛选，并支持 `offset`、`limit` 分页。选择工具后，通过 `inspect` 在线取得当前字段、默认值及输入要求。`cloud` 查询实际云端数据候选，`specific_search` 根据已准备运行的输入查询基因或临床变量等动态选项。

`catalog({ refresh: true })` 刷新当前账号的菜单，新发现条目在取得有效参数后更新接入状态。工具 UUID 或路由变化后重新核查能力，原有验证保存在历史记录中。完整目录和参数核查由开发构建命令执行，结果缓存于本地 `.sandbox/catalog-inventory/`。

```powershell
node scripts/refresh-tool-catalog.cjs
node scripts/refresh-tool-catalog.cjs --refresh
```

首次命令复用已核对的参数缓存，`--refresh` 重新查询。两者均仅采集菜单和参数元数据。新工具使用 v3 运行状态，已有 v1/v2 运行继续按原版本恢复。

## 开发沙盒的安装与启动

在 PowerShell 中进入仓库根目录。以下为开发机的沙盒配置。运行前核对 `scripts/sandbox.cjs` 中的安装路径和代理设置。需要 Node.js 22.13 或更新版本，以及本机已安装的 Open-Science 1.2.1。启动器的 `doctor` 输出实际程序位置和版本，网络代理使用 `127.0.0.1:7890`。

```powershell
npm ci --cache .sandbox/npm-cache --no-audit --no-fund
node scripts/sandbox.cjs doctor
node scripts/sandbox.cjs init
node scripts/sandbox.cjs install-skill
node scripts/sandbox.cjs start
```

启动结果包含分配到的端口、profile 和数据目录。当前项目的运行状态位于 `.sandbox/open-science/`。启动器复用已安装的 Node 运行时，后端位置以输出中的 `cliPath` 为准。个人授权与运行状态写入该项目的 sandbox，多位试用者分别使用自己的项目目录和账号。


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

## 本地适配器与测试数据

从本地 PowerShell 检查同一适配器可使用以下命令。

```powershell
node skills/xiantao/scripts/adapter.cjs doctor --json '{}'
node skills/xiantao/scripts/adapter.cjs login --json '{}'
node skills/xiantao/scripts/adapter.cjs status --json '{}'
node skills/xiantao/scripts/adapter.cjs inspect --json '{"tool":"violin_flat"}'
```

运行 `node scripts/create-fixture.cjs` 可重新生成并检查两组人工数据。通过 Open-Science 实测时，按[工作流](../skills/xiantao/references/workflow.md)核对上传文件摘要、实际参数、任务恢复和产物来源。
