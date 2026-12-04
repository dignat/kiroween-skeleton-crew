# Changelog

All notable changes to `@skeleton-playground/core`. The format follows [Keep a Changelog](https://keepachangelog.com/),
and the project uses [Semantic Versioning](https://semver.org/). Versions before 1.0 may change between minor releases.

## 0.2.0 (unreleased)
### Added
- `@skeleton-playground/core/agents`: write one `AGENT.md` per agent (a plain system prompt plus a small front matter block) and generate agent files for other clients. Exports `parseAgentSpec`, `formatAgentSpec`, `generateAgentFiles` and the `AgentAdapter` interface. Built-in adapters: Kiro (`.kiro/agents/*.json`), Claude Code (`.claude/agents/*.md` and `.mcp.json`), Cursor (`.cursor/rules/*.mdc` and `.cursor/mcp.json`) and a bare system prompt.
- Agent specs can describe developer agents with no MCP server: `capabilities` (`read`, `search`, `write`, `shell`) plus `write_paths`, `shell_allow` and `shell_deny`. `write` needs `write_paths` and `shell` needs `shell_allow`; broad globs and shell metacharacters are rejected. Kiro gets the matching tools and permission rules. Claude Code gets `Read`, `Grep`, `Glob`, `Write`, `Edit` and `Bash`. Claude Code, Cursor and the bare prompt cannot enforce the limits, so they are added to the prompt as text.
- `skeleton-agents` command (`init`, `generate`, `check`) for the same job from the shell. `check` exits 1 when a generated file is out of date. It merges into an existing `.mcp.json` or `.cursor/mcp.json` and keeps servers you added.

### Changed
- `app-agent.template.md` tells the model that the detector can be wrong: report what it found, not what the image shows, say "not detected" for a missing object, and do not claim a class is unsupported unless a tool says so. Found in a local-model test, where the model said `laptop` was not a detector class when it is.
- `createNodeImageDecoder` gives one error for a path that is missing, unreadable or outside `allowedRoot`: `File not found, not readable, or outside the allowed folder: <path>`. Before, it said "outside the allowed folder" only for files that exist, so a caller could tell whether an image existed outside the folder, and the message included the real path of `allowedRoot`. The path text is now checked before the disk is read, and symlinks that lead out are still refused.
- `agent-template/app-agent.template.json` is now `agent-template/app-agent.template.md`, an `AGENT.md` spec. Fill it, then run `skeleton-agents generate`.
- `app-generator.template.json` is now `app-generator.template.md`, an `AGENT.md` spec, so the generator itself works in Kiro, Claude Code, Cursor and as a plain prompt. It writes `agents/<name>/AGENT.md` and runs `pnpm exec skeleton-agents generate`, instead of writing the Kiro agent JSON itself. It can no longer write under `.kiro/agents/`.

## 0.1.0


First release.

### Added
- Detection core: `createDetector`, `Detection`, `Detector`, `ModelAdapter`, `countByLabel`, `filterByConfidence`.
- Model adapters: `createCocoSsdAdapter` (boxes, 80 classes) and `createMobileNetFoodAdapter` (whole-image labels filtered to an allowlist). Both take a `modelUrl` option to load the model from a copy you host.
- `createNodeImageDecoder` for Node: JPEG and PNG only, restricted to a required `allowedRoot` folder, with size, megapixel and base64 limits.
- MCP server kit: `createAppServer`, `createSkeletonServer`, `defineTool`, `registerTool`, `serveApp`, `serveOverStdio`, with `detect_objects` and `count_objects` built in.
- `agent-template/`: a Kiro app agent template, MCP launcher templates (a cross-platform Node launcher, `mcp-launch.template.cjs`, and a POSIX shell fallback) and a read-only security reviewer agent, and an `app-generator` agent template that scaffolds an MCP server project.
- Two entry points: `@skeleton-playground/core` (browser-safe) and `@skeleton-playground/core/node`.

- Detection tuning options on `detect()` and on `detect_objects` / `count_objects`: `minConfidenceByLabel`, `boxLimitsByLabel` (pixel and image-fraction limits), `contextRules`, `iouThreshold` and `nmsAcrossLabels`, with the pure functions `filterByBoxLimits`, `filterByContext`, `nonMaxSuppression` and `iou`.
- `ModelAdapter.infer(image, meta?)`: adapters can report the decoded image size through `meta.imageSize`. `Detector.detectWithInfo()` returns the detections together with that size. COCO-SSD and MobileNet both report it.
- Review tools: `createReviewKit` and `createReviewTools` add `get_detections` and `submit_review`, which validate an agent's `confirmed` / `rejected` / `uncertain` verdicts per detection. `getAcceptedReview` lets an app tool require an accepted review.
### Notes
- TensorFlow.js (`@tensorflow/tfjs`) and the model packages are **optional peer dependencies**. Install the ones you use. An adapter's `load()` throws a clear error if one is missing.
- Model weights are downloaded the first time a model loads.
- ESM only. Needs Node 22.12 or newer.
- The default launcher template is `mcp-launch.template.cjs` (Node, macOS, Linux and Windows). The shell launcher `mcp-launch.template.sh` is a fallback for machines where Kiro has no `node` on its PATH (macOS, Linux, WSL). Both are tested on macOS only; nothing has been tested on Windows.
