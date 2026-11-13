---
name: xiantao
description: Analyze Excel data or create raincloud plots with Xiantao in AIPOCH Open-Science. Clarify the input and goal, guide parameter selection, run violin_flat with the user's Xiantao account, and deliver figure files and a run record. Use for the internal Xiantao integration prototype.
---

# Xiantao Raincloud Plots

Submit the user's local `.xlsx` file to Xiantao `violin_flat` and deliver the downloaded figures and skill-side run record. See [references/adapted-tools.json](references/adapted-tools.json) for the adapted tool inventory.

## Development scope

Build this client integration against the existing Xiantao CLI interfaces and observed responses. Focus on tool discovery, input handling, dynamic parameters, execution, recovery, and artifact delivery. Use the metadata available through those interfaces for task handling and records.

## Presentation language

Use English for skill-authored headings, questions, option labels and descriptions, parameter summaries, and delivery messages. Accept requests and answers in the user's language. Translate service-provided labels for display and map selections to the exact keys and enum values returned by the current schema. Preserve user-entered titles, labels, and other text.

## Starting from an analysis request

The user can start with "Use the Xiantao skill to analyze this data." Follow [Starting an analysis](references/workflow.md#starting-an-analysis) to locate the input, clarify the goal, and guide parameter selection. For an analysis or plotting request, continue with the selected file, goal, and parameters through artifact delivery. Honor a requested preview or confirmation stop.

## Execution entry point

Call this skill's `scripts/adapter.cjs` with Node.js `require` or `child_process` inside AIPOCH Open-Science's actual `repl_execute`. The adapter exports `runAction(action, options)`. Its CLI is `adapter.cjs <action> --json '<options-object>'`. The installer writes `runtime-root.json` in the skill root to identify the program directory. Check the host's authorized directories before execution. Scripts and dependencies require read access, and the project's `.sandbox` requires write access.

Read [references/workflow.md](references/workflow.md) on first use, task recovery, or artifact publication and use its actual host interfaces. Start with `doctor` and `status` to check the environment and account. When login is needed, return the authorization link from `login`, let the user authorize their own Xiantao account, and check `status` again.

## Planning and authorization

Identify whether the user wants main parameters, detailed parameters, or specific fields. Follow [Editing parameters](references/workflow.md#editing-parameters). Enter an explicit scope directly. When the scope is ambiguous, ask once, then expand the relevant groups as needed.

Locate current-session attachments using actual host Artifact Version information and obtain a readable local path with `host.artifactPath(versionId)`. Run `inspect` for the current module, then run `plan` against the selected local file. Show the returned file summary, module, parameters, upload destination, expected figures, and skill-side record. Apply [Execution authorization and previews](references/workflow.md#execution-authorization-and-previews) to associate the user's existing request and parameter selections with the plan, then call `approve` with its `run_id` and `approval_digest`.

Continue through `prepare`, `submit`, `resume`, and `collect`. Uploads and downloads follow Xiantao CLI 0.1.42's native behavior. Collect figures through the links returned by the service. `prepare` uploads the input and obtains actual dynamic parameters. If renewed confirmation is required, show the parameter changes and obtain confirmation before approving submission. Track the existing `run_id` with `resume` and `wait: true`. Run that REPL call in the background and query its actual result. If the submission outcome is uncertain, preserve the current state and report the remote task association.

## Completion criteria

Use the actual download result from `collect`. In a real `repl_execute`, copy the figures and shareable run record into the current Session working directory and verify their checksums. Publish those copies through the host's `write_artifact_file`. Set `source.kind` to `localPath` and use the actual copy path. Set `producerRunId` to the real REPL runId of that copy operation. Report the delivered artifacts, module, confirmed parameters, remote task IDs from `remote_task_ids`, and any incomplete execution or delivery steps.

The run record captures local file checksums, selected parameters, observed task identifiers, and downloaded artifacts. Use it to describe the actual client execution and delivery.
