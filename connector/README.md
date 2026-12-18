# Xiantao connector setup

Use the local connector to sign in once across Open-Science conversations on this device. Each Notebook keeps its own files and run history. The connector includes its JavaScript dependencies.

## Windows desktop setup

1. Open the Open-Science desktop profile that should use the account. Import `xiantao.zip` through the Skills manager.
2. Extract the connector to a permanent folder. If you extracted the combined package, open its `xiantao-connector` folder.
3. Double-click `setup.cmd`. Setup checks the per-user installation first, then Program Files. It uses Node.js 22.13 or later and the SDK bundled with the same desktop app. No separate Node.js installation is required.
4. Approve the first sign-in in your browser. Setup checks five tools and displays **Xiantao Academic** in both **Connectors** and **Connector credentials**. Look for `authorized` or `reused`. In a new conversation, ask “Use Xiantao to check my authorization status.”

Open-Science shows **Other…** for the absolute path to its bundled `node.exe`. This path keeps the connector independent of system Node versions. Keep the extracted folder in place.

For a custom installation, open PowerShell in the extracted connector folder. Specify the app folder containing `resources`. For a non-default profile, add `--config-root` with its directory.

```powershell
.\setup.cmd --app-dir "D:\Open-Science"
```

If the selected installation lacks its SDK or a compatible bundled Node, setup stops before registration. Select a compatible desktop installation and try again.

## Existing installations and renewal

- Run `.\setup.cmd` to update the old default names to **Xiantao Academic**. Setup keeps your credential and the internal `xiantao-runtime` tool route. Names you customized are preserved.
- To switch only the runtime while keeping the current server script and run directory, run `.\setup.cmd --migrate-runtime`. This requires an existing connector with a bound credential. It never opens a sign-in page. Open-Science may ask you to allow tool access again after a command change.
- Run `.\setup.cmd` from the new connector folder to register a moved or updated bundle. Setup reuses your saved credential and verifies discovery. If startup verification fails after a launch change, setup attempts to restore the previous command and arguments.
- Run `.\setup.cmd --reauthorize` if Xiantao reports an expired or rejected credential. Cancelling sign-in retains the previous binding.
- On other operating systems use `node connector/setup.mjs` with Node.js 22.13 or later. Pass `--sdk-path` for a custom SDK location.

Keep Open-Science’s system credential protection enabled. The connector's default data directory is `xiantao-connector/data` under the selected profile. Pass `--state-dir` with an absolute private directory during first setup to choose another location. Preserve that directory for recovery. To resume a previous Notebook-local run, reopen its original conversation.
