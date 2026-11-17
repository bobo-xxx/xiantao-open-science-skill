# 标准 Skill 市场交付

核对日期为 2026-11-17。

## 当前状态

`xiantao` 标准 Skill 采用完整内置目录与在线动态参数。2026-11-16 的 402 项菜单扫描经复核包含 12 个导航节点和 390 个分析模块，其中 389 个模块具备现有 CLI 的调用路径，1 个 `XTData` 模块超出现有输入表达能力。旧版客户端误将导航节点作为模块查询参数，2026-11-17 已完成分类修复与线上菜单复核。

本轮 149 项本地回归全部通过。454,301 字节、32 文件的最终 ZIP 已原生替换常用 App 的 `imported-xiantao`，文件摘要与源码逐项一致，启用状态和 Agent 访问设置核对通过，重复导入返回 `unchanged`。测试配置中的旧 Session 缓存升级、新 Session 资源准备，以及上传、云端、历史记录三类真实任务均通过，20 个新产物全部交付并完成可打开性核验。正式 App 的 Imported 列表与 `xiantao` 详情已实际确认可见。历史 7 个工具的真实执行及 39 个产物记录保留对应日期。包摘要和证据见[验收记录](VALIDATION.md)，阶段状态见[开发路线图](ROADMAP.md)。

开发源码与提交记录保存在用户个人私有仓库。官方市场投稿时准备公开源码来源、固定提交与版本配置，按维护者流程审核和发布。[开发仓库](https://github.com/bobo-xxx/xiantao-open-science-skill)

官方 Provider 投稿入口采用 authoring v1。本文依据市场仓库固定提交 `a1d820df61b3c8a72992916178ae8e3836aabe66` 的指南、Schema 和示例整理。[官方投稿指南](https://github.com/aipoch/openscience-skill-marketplace/blob/a1d820df61b3c8a72992916178ae8e3836aabe66/authoring/README.md) [配置 Schema](https://github.com/aipoch/openscience-skill-marketplace/blob/a1d820df61b3c8a72992916178ae8e3836aabe66/authoring/release.config.schema.json) [官方示例](https://github.com/aipoch/openscience-skill-marketplace/blob/a1d820df61b3c8a72992916178ae8e3836aabe66/authoring/example/release.config.json)

## 包内容与运行入口

Skill 源码目录为 `skills/xiantao`。`SKILL.md` 提供能力描述和操作入口，`scripts/` 保存适配器与运行资源加载逻辑，`references/` 保存工作流、工具清单和资源摘要，`assets/` 保存合成示例工作簿，`vendor/` 保存固定版本的依赖资源和通知。`LICENSE` 保存 Skill 自有代码的 MIT 正文。运行所需的仙桃 CLI 0.1.42 库与 xlsx 0.18.5 standalone parser 随资源包分发，依赖文件的实际路径、字节数和 SHA-256 由 `references/runtime-files.json` 记录。

仓库的 `.gitattributes` 为 Skill 目录保留原始字节，使本地检出文件与市场读取的固定 Git blobs 使用同一资源摘要。

导入后的 Agent 在实际 `repl_execute` 中通过 `host.skills.read` 取得 `scripts/runtime.cjs`，写入 Notebook 临时目录后加载。`materialize(host.skills, path.join(process.cwd(), 'xiantao-runtime'))` 校验并物化已打包的文本资源，返回 `root` 和 `adapter_path`。每次 `runAction` 使用该 `root`，账号配置、恢复状态和下载文件位于其 `.sandbox`。完整调用代码见[工作流](../skills/xiantao/references/workflow.md#environment-and-entry-points)。

本地执行依赖的准备由资源包构建流程完成。实际分析通过用户的仙桃账号访问服务，授权、schema 查询、上传、任务执行和下载沿用仙桃 CLI 的接口。二进制工作簿作为 Session 附件上传，再通过 `host.artifactPath(versionId)` 取得可读路径。宿主产物交付沿用实际 REPL 复制、SHA-256 核验和 `producerRunId` 关联流程。

官方内容规范要求将所需脚本、引用、assets 和 notices 纳入选定 Skill 目录。当前限制为单文件 50 MiB、每 Skill 128 MiB、16,384 个文件、八层路径和 4 MiB 的 `SKILL.md` 预览。源码读取与包构建使用固定 Git blobs。dot-prefixed 路径段在发布时被过滤，运行资源使用普通路径。来源审核覆盖完整源码，发布摘要覆盖最终分发内容及附加许可文件。[官方内容规范](https://github.com/aipoch/openscience-skill-marketplace/blob/a1d820df61b3c8a72992916178ae8e3836aabe66/authoring/README.md#skill-content)

## 投稿元数据

Provider 使用一个 `release.config.json` 引用 upstream Git 中已提交的 Skill 子目录。市场保存投稿配置，payload 保留在 upstream 仓库。配置文件应与最终源码提交对应，并按官方 Schema 核对每个字段。[投稿来源要求](https://github.com/aipoch/openscience-skill-marketplace/blob/a1d820df61b3c8a72992916178ae8e3836aabe66/authoring/README.md#submit-a-skill)

| 字段 | 本项目填写依据 |
| --- | --- |
| `schema_version` | `1` |
| `id` | `xiantao`，与 `SKILL.md` 的 `name` 相同 |
| `version` | 在源码固化与包验收后确定的市场 SemVer |
| `category` | `Data Analysis` |
| `display_name` | 可选的展示名称，缺省使用 `xiantao` |
| `source.repository` | 待提供的真实公开 HTTPS GitHub 仓库 URL |
| `source.commit` | 待提供的完整小写 40 位 Git 提交 SHA |
| `source.path` | `skills/xiantao`，以最终公开仓库中的实际目录为准 |
| `license_files` | 同一固定提交中下列四个证据文件的仓库相对路径，发布前逐项核对 |

当前选定的 `license_files` 路径为以下四项。

- `skills/xiantao/SKILL.md`
- `skills/xiantao/LICENSE`
- `skills/xiantao/vendor/xiantao/package.json`
- `skills/xiantao/vendor/xlsx/LICENSE`

`license_files` 接受 1–20 个不同的实际证据路径，证据可以位于 Skill 目录内或外。Provider input 采用严格字段校验。publisher 身份、摘要、签名、shard 路径及下载地址由市场审核和构建流程生成。固定版本发布后，内容或发布元数据更新使用新的包版本。[字段与审核要求](https://github.com/aipoch/openscience-skill-marketplace/blob/a1d820df61b3c8a72992916178ae8e3836aabe66/authoring/README.md#maintainer-review-and-local-build)

## 许可证据

用户已确认 Skill 自有代码采用 MIT，正文保存在 `skills/xiantao/LICENSE`，`SKILL.md` 保留 `license: MIT` 声明。版权通知使用 `Copyright (c) 2026 Xiantao Skill contributors`。发布前将 `SKILL.md` 和 `LICENSE` 的实际仓库相对路径加入 `license_files`。

仙桃 CLI 官方 npm `0.1.42` 元数据及发布包 `package.json` 声明 MIT，作者字段为 `helixlife-ai`。当前可核验的上游许可证据为该声明，完整原始版权通知和许可证正文待上游补齐。`skills/xiantao/vendor/xiantao/package.json` 保留原声明、版本和作者信息，资源清单的 `warnings` 记录这一证据范围。[官方版本元数据](https://registry.npmjs.org/@helixlife-ai%2fxiantao/0.1.42) [官方发布归档](https://registry.npmjs.org/@helixlife-ai/xiantao/-/xiantao-0.1.42.tgz)

xlsx 0.18.5 声明 Apache-2.0，standalone parser 随同原始 `LICENSE` 分发，正文位于 `skills/xiantao/vendor/xlsx/LICENSE`。市场逐项审核各组件的许可范围和通知，Skill 的 MIT 声明适用于本项目自有代码。最终展示的包许可表达及证据由维护者结合实际分发内容审核。[市场第三方通知要求](https://github.com/aipoch/openscience-skill-marketplace/blob/a1d820df61b3c8a72992916178ae8e3836aabe66/authoring/README.md#independent-providers)

## 导入与发布验收

常用 App 的更新通过 `settings:import-skill-zip` 传入最终 ZIP 和 `replaceId: 'imported-xiantao'`，沿用该 Skill ID。更新前后核对启用状态、Agent 访问设置、包内文件摘要，以及已有 Session 重新读取和物化后的资源摘要。原生替换接口通过 App 发布目录刷新通知，旧 Session 在后续调用中重新加载工作流入口与适配器。正式替换结果在[验收记录](VALIDATION.md)中记录。

1. 固化公开源码版本，记录真实仓库、40 位提交和 Skill 目录。
2. 生成资源清单和标准 Skill 归档，核对包内脚本、依赖、引用、assets 与许可文件，记录包摘要。
3. 使用临时干净 Skill Store 核对原生 ZIP 预览和导入，再通过真实应用的新 Session 完成 `host.skills.read`、物化、`doctor` 和 `catalog` 检查，记录两个测试环境的范围。
4. 使用用户授权账号执行约定用例，核对四工具、恢复流程和实际宿主产物交付，记录执行与导入验收证据。
5. 用最终固定来源填写 `release.config.json`，按官方 intake 流程生成 review input，提交维护者进行来源、包内容和许可审核。
6. 按官方流程登记生产选择并发布，记录实际市场版本与公开发布链接。

市场 Provider intake 支持 `SKILL.md` 的 `license` 声明。App v1.2.1 的 Marketplace、GitHub 和 ZIP 导入入口适用于当前包。该版本 Agent draft composer 的 `validate/publish` 路径限制 frontmatter 为 `name`、`description` 和可选 `displayName`，其校验结果应按该具体入口记录。后续导入验收使用实际分发入口。[市场内容要求](https://github.com/aipoch/openscience-skill-marketplace/blob/a1d820df61b3c8a72992916178ae8e3836aabe66/authoring/README.md#skill-content) [App draft 校验实现](https://github.com/aipoch/open-science/blob/v1.2.1/packages/skills/src/skill-package-inspection.ts#L301-L312)

`intake:skill` 生成审核输入或未签名本地 catalog。经审核的 submission 可登记在市场仓库的 `authoring/submissions/<id>/release.config.json`，生产选择由 `authoring/production.json` 显式维护，最终签名和发布按官方维护者流程执行。当前项目的公开源码来源、审核登记和市场发布结果仍待完成。[生产登记与发布流程](https://github.com/aipoch/openscience-skill-marketplace/blob/a1d820df61b3c8a72992916178ae8e3836aabe66/authoring/README.md#production-and-batch-publication)

## 开发原型记录

早期本地原型使用项目 launcher、独立开发 profile 和 `runtime-root.json` 指向开发目录。这些记录用于解释[既有验收](VALIDATION.md)的执行环境。标准资源包的用户入口为本文和英文工作流描述的宿主读取与物化流程。
