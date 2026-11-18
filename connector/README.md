# Xiantao connector setup

Use this local connector with AIPOCH Open-Science 1.2.1 and the separate Xiantao Skill ZIP. Keep the extracted connector files in a stable directory. Open-Science starts the connector from that directory when a new Notebook requests it.

1. Open the Open-Science profile that should use the Xiantao account.
2. Import or update `xiantao.zip` using the normal Skill installation flow.
3. Open a terminal in the extracted `xiantao-connector` folder and run `node connector/setup.mjs`. The connector bundle includes its runtime JavaScript dependencies. The command uses Node.js 22.13 or later and discovers the installed Open-Science SDK. Set `--config-root` explicitly for a non-default app profile and `--sdk-path` if the app is installed in a custom location.
4. Complete Xiantao authorization in the browser. The setup command confirms the authorization, stores the token in Open-Science, configures the local connector and checks tool discovery. Start a new Open-Science conversation and ask for Xiantao authorization status before running an analysis.

Run `node connector/setup.mjs --reauthorize` if the connector reports that the credential expired or was rejected. A cancelled or failed browser authorization leaves the old credential binding intact. Repeat setup without `--reauthorize` to repair connector registration or to use a moved bundle with the existing saved credential.

Open-Science injects the credential into the connector process when it starts. Keep the default Open-Science system credential protection. Connector-managed run files stay in the selected profile's `xiantao-connector/data` directory by default. Add `--state-dir <absolute-directory>` at first setup to select another private location. Each Notebook has its own workspace. Keep the data directory when moving the connector so existing runs can still be resumed.

Use a new conversation to start connector-backed work. To resume work originally done with Notebook-local Xiantao authorization, reopen its original conversation and keep using the original run. The connector setup does not move its state or credential.
