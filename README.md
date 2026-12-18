# Xiantao for AIPOCH Open-Science

English · [简体中文](README.zh-CN.md) · [GitHub Releases](https://github.com/bobo-xxx/xiantao-open-science-skill/releases)

Describe a bioinformatics analysis in Open-Science, attach a table or choose a cloud dataset, and get figures, data files and a run record back in the same conversation. This independently developed Skill connects Open-Science to Xiantao Academic using your Xiantao account.

> Use Xiantao to compare Control and Treatment in the sample workbook. Help me choose the raincloud plot settings, then show me the plan before uploading.

[Try the sample workbook](skills/xiantao/assets/synthetic.xlsx) · [View the full plot](docs/images/open-science-raincloud.jpg)

![English Open-Science session showing the request, parameter choices, upload approval, execution, and PDF preview](docs/images/open-science-raincloud.gif)

This GIF follows one live Open-Science session with waiting time shortened. The first plot uses the default 5 × 5 cm canvas. A follow-up request redraws the same 24 observations at 9 × 6 cm, leaving more room for the dots and box plots.

## Install on Windows

Open the Open-Science desktop app and have your Xiantao account ready. If you have the combined v0.4.1 bundle, extract it to a folder you can keep. Leave the inner `xiantao.zip` zipped. The [v0.4.0 release](https://github.com/bobo-xxx/xiantao-open-science-skill/releases/tag/v0.4.0) predates the Windows launcher and has its own instructions.

| Package | What to do |
| --- | --- |
| `xiantao.zip` | Import this ZIP in Open-Science’s Skills manager. Check that **Xiantao** appears. |
| `xiantao-connector` | Optional. If you received the separate connector ZIP, extract it first. Keep this folder in place to reuse your sign-in across conversations. |

**For a single session**, start a new conversation and ask the agent to use the session’s local sign-in.

> Use the Xiantao Skill with local authorization in this Notebook. Guide me through browser sign-in, then check my authorization status.

**For repeated use**, double-click `xiantao-connector\setup.cmd`. Setup uses the desktop app’s bundled Node.js and SDK. No separate Node.js installation is required. For a custom installation, open PowerShell in the connector folder and specify the folder containing `resources`.

```powershell
.\setup.cmd --app-dir "D:\Open-Science"
```

Approve the request in your browser. Setup reports `authorized` on first sign-in or `reused` for an existing binding. In a new conversation, ask **“Use Xiantao to check my authorization status.”** Look for `authorized=true`. Each conversation has its own files and run history. [Connector setup and renewal](connector/README.md)

## Make your first plot

1. Attach [synthetic.xlsx](skills/xiantao/assets/synthetic.xlsx) to a conversation and paste the request above. The workbook contains 24 synthetic observations in two columns, `group` and `value`.
2. Check the plan. You can keep the defaults, edit the main settings or ask for every available parameter. To get the wider plot on the first run, say “Use a horizontal raincloud plot, 9 cm wide and 6 cm high, with Arial 8 pt labels and legend.”
3. When ready, say “Upload the workbook and run this plan.” Open the PDF under **Generated** and check the final parameters in the run record.

Xiantao processes analyses online. Running an upload-based tool sends the selected file to Xiantao. The example run returned a PDF, a TIFF, a summary workbook, a report ZIP and a run record. File formats vary by tool.

With the PDF open, ask “What do the dots, boxes and shaded curves show? Use the existing summary table to compare the two groups.” In this sample, the median is 4.55 for Control and 5.70 for Treatment.

![Open-Science with the English explanation and group statistics on the left and the Xiantao raincloud plot on the right](docs/images/open-science-session.jpg)

## Try another analysis

### Compare immune scores in TCGA-LUAD

> Use Xiantao to compare ssGSEA scores for CD8 T cells, cytotoxic cells and T cells between low and high CXCL9 expression groups in TCGA-LUAD. Use STAR TPM with log2(value+1). Exclude normal samples, samples without clinical data and duplicate patients. Check the group sizes and report median scores. Plot the results on a 15 × 10 cm canvas with horizontal labels, Arial 9 pt and small translucent dots.

Each group included 258 of the 516 patients. Median scores were higher in the CXCL9-high group for all three cell types. The smallest difference was for CD8 T cells (0.636 vs. 0.626). [View the full plot](docs/images/xiantao-cxcl9.jpg) · [Validation details](docs/VALIDATION.md)

![Open-Science showing median ssGSEA scores alongside Xiantao box plots for the two CXCL9 groups in TCGA-LUAD](docs/images/open-science-cxcl9.jpg)

### Plot a pathway from a saved GSEA result

Attach a two-column table of gene identifiers and ranking scores, such as log₂ fold changes.

> Run gene set enrichment analysis (GSEA) with Xiantao. Confirm the organism and gene set collection with me first. Save the result and show the leading pathways with their normalized enrichment scores and adjusted p-values. Let me choose one to plot.

We selected **Cell Cycle Checkpoints** from a saved Xiantao example analysis. Genes in this Reactome pathway clustered near the top of the ranked list (NES = 3.044, adjusted *P* < 0.001).

<img src="docs/images/xiantao-gsea.png" width="620" alt="GSEA plot for Reactome Cell Cycle Checkpoints. The enrichment curve peaks near rank 1,900, with most gene hits toward the left.">

To plot a second pathway, ask the agent to reuse the saved analysis record.

## Coverage and recovery

Version 0.4.0 is available for testing. The bundled catalog includes **389 integrated tools**, of which **17 have completed a live analysis with verified file delivery**. The other 372 await individual live testing. `gds_diff` is currently unavailable. The Skill looks up current inputs, defaults and parameter choices online. [Tool catalog](skills/xiantao/references/adapted-tools.json) · [Validation log](docs/VALIDATION.md)

If a conversation stops after submission, reopen it and ask “Check my last Xiantao task and collect its results without resubmitting.” Include the `run_id` from the record if several tasks are in progress.

## Project resources

[Workflow](skills/xiantao/references/workflow.md) · [Development](docs/DEVELOPMENT.md) · [Roadmap](docs/ROADMAP.md) · [Skill license (MIT)](skills/xiantao/LICENSE)

Distribution starts with GitHub Releases. An Open-Science Marketplace submission is planned.
