---
description: Analyze data with Xiantao in AIPOCH Open-Science. Use for raincloud plots, GSEA analysis, custom gene-set analysis, or plotting saved GSEA results. Clarify missing inputs and goals, guide parameter selection, execute with the user's Xiantao account, and deliver results and a run record.
license: MIT
name: xiantao
---

# Xiantao Analysis

Use `catalog` to discover the adapted tools and their verification status. Select `violin_flat` for raincloud plots, `gsea_analysis` for GSEA, `gsea_customize` for custom gene sets, and `gsea_plot` for plotting saved GSEA results. Deliver the actual figure or data files and skill-side run record. See [references/adapted-tools.json](references/adapted-tools.json) for the tool inventory.

## Service interfaces

Use the bundled Xiantao CLI 0.1.42 libraries for tool discovery, input handling, dynamic parameters, execution, recovery, and artifact delivery. Use the metadata returned by those interfaces for task handling and records.

## Presentation language

Write the skill documentation and supporting instructions in English. Use the user's requested language for interactive questions, option labels, parameter summaries, and delivery messages. Follow the user's input language when no response language is specified. Translate service-provided labels for display and map selections to the exact keys and enum values returned by the current schema. Preserve user-entered titles, labels, and other text.

## Starting from an analysis request

The user can start with "Use the Xiantao skill to analyze this data." Follow [Starting an analysis](references/workflow.md#starting-an-analysis) to locate the input, clarify the goal, and guide parameter selection. For an analysis or plotting request, continue with the selected file, goal, and parameters through artifact delivery. Honor a requested preview or confirmation stop.

## Execution entry point

Use AIPOCH Open-Science's actual `repl_execute` to read `scripts/runtime.cjs` through `host.skills.read`, write a temporary loader in the Notebook-managed Session directory, and call its `materialize(host.skills, directory)` function. Follow [Environment and entry points](references/workflow.md#environment-and-entry-points) for the complete code. The packaged resources include the adapter, pinned Xiantao libraries, and the standalone spreadsheet parser. Materialize them into `path.join(process.cwd(), 'xiantao-runtime')`, load the returned `adapter_path`, and pass the returned `root` to every `runAction` call. Configuration, recovery state, and downloads are stored in that runtime's `.sandbox` directory.

Read [references/workflow.md](references/workflow.md) on first use, task recovery, or artifact publication and use its actual host interfaces. Start with `doctor` and `status` to check the environment and account. When login is needed, return the authorization link from `login`, let the user authorize their own Xiantao account, and check `status` again.

## Planning and authorization

Identify whether the user wants main parameters, detailed parameters, or specific fields. Follow [Editing parameters](references/workflow.md#editing-parameters). Enter an explicit scope directly. When the scope is ambiguous, ask once, then expand the relevant groups as needed.

Locate current-session attachments using actual host Artifact Version information and obtain readable local paths with `host.artifactPath(versionId)`. Run `inspect` with the selected `tool`, then run `plan` with named files, a service example, or a specific saved record. Follow [Inputs and tool selection](references/workflow.md#inputs-and-tool-selection). Show the input summary, module, parameters, cloud processing destination, expected outputs, and skill-side record. Apply [Execution authorization and previews](references/workflow.md#execution-authorization-and-previews) to associate the user's existing request and parameter selections with the plan, then call `approve` with its `run_id` and `approval_digest`.

Continue through `prepare`, `submit`, `resume`, and `collect`. Uploads and downloads follow Xiantao CLI 0.1.42's native behavior. `prepare` processes the selected input mode and obtains actual dynamic parameters. If renewed confirmation is required, show the parameter changes and obtain confirmation before approving submission. Track the existing `run_id` with `resume` and `wait: true`. Run that REPL call in the background and query its actual result. If the submission outcome is uncertain, preserve the current state and report the remote task association.

When the user requests GSEA analysis and a plot, continue with [Saving and plotting GSEA results](references/workflow.md#saving-and-plotting-gsea-results). Save the analysis with `save_result`, refresh `gsea_plot` records, select the actual `record_id`, and choose pathways from the analysis result or the user's response. An analysis-only request completes with its analysis outputs.

## Completion criteria

Use the actual download result from `collect`. In a real `repl_execute`, obtain the Notebook-managed Session directory with `process.cwd()`, copy the result files and shareable run record there, and verify their checksums. Publish those copies through the host's `write_artifact_file`. Set `source.kind` to `localPath` and use the actual copy path. Set `producerRunId` to the real REPL runId of that copy operation. For an analysis-and-plot request, deliver both runs' outputs and records. Report the delivered artifacts, modules, confirmed parameters, remote task IDs from `remote_task_ids`, and any incomplete execution or delivery steps.

The run record captures local file checksums, selected parameters, observed task identifiers, and downloaded artifacts. Use it to describe the actual client execution and delivery.
