# 仙桃学术与 AIPOCH Open-Science

[English](README.md) · 简体中文

## Windows 安装

1. 将完整包解压到长期保留的本地目录，里面的 [xiantao.zip](xiantao.zip) 保持压缩状态。
2. 在 Open-Science 的 Skill 管理页面导入 `xiantao.zip`，确认列表中出现 Xiantao。
3. 如需跨会话复用账号，保持 Open-Science 运行，双击 [xiantao-connector/setup.cmd](xiantao-connector/setup.cmd)。脚本使用桌面应用内置的 Node.js，无需另行安装。
4. 首次使用时在浏览器中确认授权。新授权成功会显示 `authorized`，复用已有授权会显示 `reused`。在「连接器」和「连接器凭据」中均可看到 **Xiantao Academic**。请保留连接器目录，避免移动。
5. 新建会话，发送“用仙桃检查我的授权状态”，确认返回 `authorized=true`。

如使用自定义安装目录，在 `xiantao-connector` 目录中打开 PowerShell，运行 `.\setup.cmd --app-dir "D:\Open-Science"`，将路径替换为实际安装目录。授权过期时，在命令末尾添加 `--reauthorize`。详见[连接器说明](xiantao-connector/connector/README.md)。

如只需在当前会话中使用，跳过第 3 至 5 步。新建会话，发送“请使用仙桃 Skill，选择当前 Notebook 的本地登录方式。引导我在浏览器中授权，完成后检查登录状态。”

## 试用示例

将[示例工作簿](xiantao-connector/skills/xiantao/assets/synthetic.xlsx)作为附件添加到会话，发送“请用仙桃绘制横向云雨图，比较 Control 和 Treatment 两组，上传前先展示分析计划。”

分析在仙桃云端执行。使用上传型工具时，所选文件会发送至仙桃。
