# Xiantao for AIPOCH Open-Science

English · [简体中文](README.zh-CN.md)

## Install on Windows

1. Extract this bundle to a folder you can keep. Leave [xiantao.zip](xiantao.zip) zipped.
2. Open the Skills manager in Open-Science and import `xiantao.zip`. Check that Xiantao appears in the list.
3. For sign-in across conversations, keep Open-Science running and double-click [xiantao-connector/setup.cmd](xiantao-connector/setup.cmd). It uses the Node.js runtime included with the desktop app.
4. Approve the first sign-in in your browser. The installer reports `authorized` for a new sign-in or `reused` for an existing one. Look for **Xiantao Academic** under **Connectors** and **Connector credentials**. Keep the connector folder in place.
5. In a new conversation, ask “Use Xiantao to check my authorization status.” Look for `authorized=true`.

For a custom installation, open PowerShell inside `xiantao-connector` and run `.\setup.cmd --app-dir "D:\Open-Science"` with your installation folder. To renew an expired sign-in, add `--reauthorize`. See the [connector guide](xiantao-connector/connector/README.md).

If you only need one session, skip steps 3–5. Start a new conversation and ask “Use the Xiantao Skill with local authorization in this Notebook. Guide me through browser sign-in, then check my authorization status.”

## Try the Skill

Attach the [sample workbook](xiantao-connector/skills/xiantao/assets/synthetic.xlsx) and ask “Use Xiantao to compare Control and Treatment in a horizontal raincloud plot. Show me the plan before uploading.”

Analyses run on Xiantao's online service. Upload-based tools send the selected files to Xiantao.
