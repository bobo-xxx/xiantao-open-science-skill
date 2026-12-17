# 仙桃学术与 AIPOCH Open-Science

[English](README.md) · 简体中文 · [下载 v0.4.0](https://github.com/bobo-xxx/xiantao-open-science-skill/releases/tag/v0.4.0)

在 Open-Science 对话中描述分析目标，附上表格或选择云端数据集，就能在同一会话中收到图表、数据文件和运行记录。这是一个独立开发的适配项目，通过你的仙桃账号调用仙桃学术的在线分析服务。

> 请用仙桃比较示例工作簿中的 Control 和 Treatment 两组。先帮我选择云雨图参数，上传前让我看看分析计划。

[下载示例工作簿](skills/xiantao/assets/synthetic.xlsx) · [查看云雨图原始预览](docs/images/open-science-raincloud.jpg)

![Open-Science 英文会话中的分析请求、参数选择、上传确认、执行过程和云雨图预览](docs/images/open-science-raincloud.gif)

动图取自同一次 Open-Science 真实会话，压缩了等待时间。首张图采用默认的 5 × 5 cm 画布，随后用同一批 24 条观测重绘为 9 × 6 cm，给散点和箱线图留出更多横向空间。

## 在 Windows 上安装

准备一个仙桃账号，确认 Open-Science 已经可以正常对话。安装包通过 [GitHub Releases](https://github.com/bobo-xxx/xiantao-open-science-skill/releases/tag/v0.4.0) 分发，目前需要仓库读取权限才能下载。

| 安装包 | 使用方式 |
| --- | --- |
| [xiantao.zip](https://github.com/bobo-xxx/xiantao-open-science-skill/releases/download/v0.4.0/xiantao.zip) | 在 Open-Science 的 Skill 管理页面直接导入 ZIP，确认列表中出现 **Xiantao**。 |
| [xiantao-connector.zip](https://github.com/bobo-xxx/xiantao-open-science-skill/releases/download/v0.4.0/xiantao-connector.zip) | 可选。配置一次本地连接器，后续新会话就能复用登录。 |

**只想先试一次？** 导入 Skill 后，新建会话并发送下面这句话。

> 使用仙桃 Skill，选择当前 Notebook 的本地登录方式。引导我在浏览器中授权，完成后检查登录状态。

**希望跨会话复用账号？** 安装 Node.js 22.13 或更高版本，把连接器解压到长期保留的目录。保持 Open-Science 运行，在解压后的 `xiantao-connector` 文件夹中打开终端并运行以下命令。

```powershell
node connector/setup.mjs
```

在浏览器中确认授权。首次设置成功会显示 `authorized`，复用已有绑定会显示 `reused`。新建会话并发送“用仙桃检查我的授权状态”，确认返回 `authorized=true`。每个会话独立保存文件和运行记录。[连接器设置与续期](connector/README.md)

## 用示例数据画第一张图

1. 把[示例工作簿](skills/xiantao/assets/synthetic.xlsx)作为附件添加到会话，发送页面开头的云雨图请求。表里有 24 条人工观测，`group` 是组别，`value` 是测量值。
2. 核对计划。可以采用默认值、调整主要参数，或要求查看全部参数。想直接得到示例中的宽版图，可以说“请绘制横向云雨图，宽 9 cm、高 6 cm，标签和图例使用 Arial 8 pt”。
3. 确认后发送“按这个计划上传并绘图”。在 **Generated** 区域打开 PDF，查看运行记录中的实际参数。

分析在仙桃云端执行。使用上传型工具时，所选文件会发送到仙桃。示例实测交付了 PDF、TIFF、统计汇总表、报告压缩包和运行记录。具体文件格式由工具决定。

打开 PDF 后可以继续问“图上的散点、箱体和阴影曲线分别表示什么？请用已有汇总表比较两组数据”。这份示例中，Control 组中位数为 4.55，Treatment 组为 5.70。

![Open-Science 完整界面，左侧为英文对话和两组统计量，右侧为仙桃云雨图](docs/images/open-science-session.jpg)

## 再试两个研究场景

### 比较 TCGA-LUAD 中的免疫富集评分

> 用仙桃比较 TCGA-LUAD 中 CXCL9 低表达组与高表达组的 CD8 T 细胞、细胞毒性细胞和 T 细胞 ssGSEA 评分。使用 STAR TPM 数据和 log2(value+1) 预处理，去除正常样本、缺少临床信息的样本和同一患者的重复样本。核对组别人数，报告各组中位数。用 15 × 10 cm 画布绘制箱线图，标签水平排列，使用 Arial 9 pt 和半透明小散点。

去重后共 516 名患者，两组各 258 人。CXCL9 高表达组的三项评分中位数均较高，其中 CD8 T 细胞的组间差异最小（高表达组 0.636，低表达组 0.626）。[查看大图](docs/images/xiantao-cxcl9.jpg) · [查看验证记录](docs/VALIDATION.md)

![Open-Science 英文会话中的 ssGSEA 评分中位数与仙桃生成的 TCGA-LUAD 分组箱线图](docs/images/open-science-cxcl9.jpg)

### 从已保存的 GSEA 结果中选择通路绘图

附上两列表格，第一列为基因标识，第二列为排序分值，例如 log₂ 倍数变化。

> 用仙桃做基因集富集分析（GSEA）。先和我确认物种和基因集。保存分析结果，列出排名靠前的通路、标准化富集分数和校正后的 P 值，等我选择一条通路再绘图。

我们从仙桃已保存的示例分析中选择了 Reactome 的**细胞周期检查点（Cell Cycle Checkpoints）**通路。该通路的基因集中在排序列表前端（NES = 3.044，校正后 *P* < 0.001）。

<img src="docs/images/xiantao-gsea.png" width="620" alt="细胞周期检查点通路的 GSEA 富集曲线在排名约 1900 处达到峰值，基因命中标记集中在左侧。">

想换一条通路时，可以让 Agent 复用已保存的分析记录。

## 验证范围与任务恢复

0.4.0 版现已开放试用。内置目录中有 **389 个已接入工具**，其中 **17 个已完成真实分析和交付验证**，其余 372 个待逐项实测。`gds_diff` 暂不可用。Skill 会在线获取所选工具的输入要求、默认值和可选参数。[工具目录](skills/xiantao/references/adapted-tools.json) · [验收记录](docs/VALIDATION.md)

如果提交后对话中断，请回到原会话，发送“检查上一次仙桃任务的状态，继续收集已有结果，避免重复提交”。如果有多条任务，可以附上运行记录中的 `run_id`。

## 项目资料

[工作流说明](skills/xiantao/references/workflow.md) · [开发指南](docs/DEVELOPMENT.md) · [开发路线图](docs/ROADMAP.md) · [Skill 的 MIT 许可证](skills/xiantao/LICENSE)

当前通过 GitHub Releases 分发，后续计划向 Open-Science 市场投稿。
