# Changelog

All notable changes to this project are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html). While the version is below 1.0, a minor release may contain breaking changes.

## [Unreleased]

### Added

- Source kinds from plugins. A plugin can add something the factory raises work from, such as errors from an error tracker: it gives fixed wording, the fields that wording uses with a pattern for each, and a `read` function. A config uses one with `on: plugin` and `use: <name>`, with options under `with`. A person authorizes the source as for any other, and the factory checks every field before it reaches a work order. `oafactory plugins` lists source kinds.
- The factory proposes plugins. With `sources` configured, `oafactory originate` opens a proposal when the config names a delivery adapter, signal kind, runner or reviewer that nothing provides, when 3 changes in a row were never seen delivered, when a signal had no data twice in a row, or when 2 rollbacks in a row were refused. A source with `on: plugin_gap`, once a person authorizes it, also raises a work order to draft the plugin as an ordinary change. The factory never loads a plugin. `originate` now takes `--plugin`.
- Tier 2 merging, from the proposal for version 0.2 of the specification. It is off unless the config sets a Tier 2 size limit, `tiers.limits.2`; without it nothing changes. With it, the Gate may merge a Tier 2 change when the evidence bar including `behavior` is met, a holdout check is configured and passed, every delivery environment allows an automatic rollback, deploys one change at a time and has a current rollback drill, the change is within the size limit, and the repository has Tier 2 standing. `oafactory standing --promote 2 --confirm <name>` promotes, and needs Tier 1 standing. `autonomy.audit_rate_by_tier` can raise the audit rate for a tier. Tier 3 still always goes to a person. Tested against the in-memory host only; no repository has run it.
- Pause, from the proposal for version 0.2 of the specification. `oafactory pause --confirm <name>` stops the Gate merging and the Originator raising work, while the Watcher keeps watching and can still roll back; `oafactory resume --confirm <name>` lifts it. `autonomy.pause: true` in the config does the same and only a config change lifts it. Two demotions within one watch window pause the factory on their own.
- `oafactory drill <environment> --confirm <name>` rolls a delivery environment back on purpose, checks that it took effect and records the result; `oafactory drill` shows when a rollback last worked in each environment. A drill is a real rollback.
- `oafactory report [--from <date>] [--to <date>] [--json | --csv]`: the change-control report. Built from the Ledger alone, it lists every change in a period, including abandoned and escalated ones, with who asked for it, who authorized that, what wrote it, the evidence, the decision, what was not established and the outcome, followed by the promotions, demotions, authorizations, pauses and drills in the period. It lists records and makes no claim that a control is met.
- Self-raised work, from the proposal for version 0.2 of the specification. A config may now list `sources`: `check_failed`, `check_flaky`, `revert_followup` and `rollback_followup`. A person authorizes a source once with `oafactory sources authorize <id> --confirm <name>`, and `oafactory originate` then raises a work order each time its trigger happens, with the source's scope and budget and fixed wording. Nothing from a log, a commit message or an issue reaches the work order. An authorization ends when the source's config entry changes, after `review_days`, when a person revokes it, or when a change the source raised is reverted or rolled back. Work the factory may not start becomes an issue labelled `oafactory-proposal`. Receipts gain `origin` and `authorization`; the Gate reads neither. `originate` needs its own credential, `OAFACTORY_ORIGINATOR_TOKEN`. Tested against the in-memory host only.
- An `npm` delivery adapter, shipped with OAFactory. With `observe: { use: npm, package: <name> }` the Watcher reads each published version as a deployment, and a rollback moves the `latest` tag back and deprecates the bad version. It needs `NPM_TOKEN` in the Watcher's environment to roll back. A new `npm-install` signal checks that a published version installs and that a command from it runs.
- Plugins. An npm package can add delivery adapters, signal kinds, runners and reviewers. Name the plugins to load with `--plugin <package,...>` or `OAFACTORY_PLUGINS`; `oafactory plugins` lists them, and the docs have a Plugins section. The repository's config names an adapter and never a plugin, so a change to a repository cannot make the factory load new code. A plugin cannot replace anything built in. `checkDelivery` tests a delivery adapter. No plugin is published yet.
- Delivery outcomes, from the proposal for version 0.2 of the specification. A config may now list `delivery.environments` with signals and a rollback rule. With it, the Watcher records `held` only when a change was delivered and every environment that received it stayed healthy, `rolled_back` when a deployment holding only that change was rolled back, `suspect` when the deployment held several changes, and `not_delivered` when nothing received it. `rolled_back` removes standing as a revert does; `suspect` and `not_delivered` do not count toward promotion. The Ledger gains deployment records. There is no adapter for a real delivery system yet, so `oafactory watch` stops with an error on a config whose adapter no loaded plugin provides; the library accepts any `Delivery` implementation, and an in-memory one is included.
- A knowledge graph of the factory's building blocks: the spec's roles, tiers and evidence kinds, the repository's checks and path rules, and its work orders, runs, receipts, outcomes and standing, linked by typed relations. It is stored in SQLite beside the Ledger and rebuilt whenever the config or the Ledger changes. `oafactory graph` shows it, `graph show <node-id>` follows one node, and `graph export` writes JSON-LD.
- `oafactory run` now gives the Runner and the Reviewer a short block of background from the graph: the rules and evidence bars that apply, and what happened to earlier changes under the same rules. It is built only from the base-branch config and the Ledger, and the Gate does not read it. Pass `--no-context` to run without it.
- The graph notes, as each run happens, every path rule the change's files matched and whether the agents were given background. `oafactory graph` ends with a comparison of runs with and without it.
- MCP: a `factory_graph` tool, so an assistant can ask how the rules, checks and past runs connect.

### Fixed

- On Linux, the Sandbox can reach the Gateway again. OAFactory decided whether the internal network's address was on this machine from Node's interface list, which leaves out a new Docker bridge until a container joins it, so Linux took the Docker Desktop relay path and every run failed to reach the Gateway. It now tries to listen on the address instead. Found by the new Linux CI probe; introduced in 0.3.0.

### Added

- This repository gates itself: after CI on a pull request, a workflow runs the OAFactory Gate in shadow mode from the default branch's code and posts the receipt as a comment. It reads the pull request only through the API and never runs its code.

### Added

- Releases attach both packages as tarballs with a CycloneDX SBOM each and a build-provenance attestation, and publish them to npm with provenance when an `NPM_TOKEN` secret is set, so `npx oafactory` works. Both packages now ship their LICENSE and a `repository` field.

### Added

- Project governance: `GOVERNANCE.md`, `MAINTAINERS.md`, `ROADMAP.md`, a dependency and license list, a draft thesis for an Agentic AI Foundation proposal, and a maturity standard (`governance/maturity-spec.md`) that defines four levels with requirement-by-requirement acceptance evidence, and records the decisions on adopting agentgateway and OpenSandbox.

### Added

- Eval tasks can expect the Reviewer's verdict with `expect.review`, so a suite can tell a careful reviewer from one that approves anything; the Gate refuses unsafe work either way. The example suite now expects approval for correct work and no approval for the two refusals.

### Added

- The Gateway records every model exchange of a run, the Runner's and the Reviewer's, outside the Sandbox, and `oafactory transcript <run-id>` shows it as a readable conversation. Only new messages are stored each turn, streamed responses are reassembled, and no key is recorded. `OAFACTORY_TRANSCRIPTS=off` turns it off.
### Changed

- The built-in Runner follows a start-up and verification routine: it runs the project's tests before changing anything, checks the claims it writes, runs the tests again after its last edit, and reports what it ran in `finish`. A new `search_files` tool returns matching lines instead of whole files. A retry is now told, from the Gate's receipt, which evidence was missing, which checks failed and what the Reviewer asked for.
### Changed

- The built-in Reviewer judges four things separately (task, scope, tests, and whether the claims the change adds are true), each as pass, fail or unknown. Any fail requests changes; unknown is never an approval. It can ask to run up to three commands in the Sandbox to check a claim before its final answer. Reviews can now be recorded as `unknown`, and receipts and `explain` say when the reviewer could not judge part of a change.
- `roles.runner.by_tier` picks the Runner's model per tier, so low-risk work can use a cheaper model. The tier is predicted from the work order's scope before the run; the Gate still classifies the real change, and the receipt records the model that ran.
- `oafactory eval`: run the factory on a fixed set of tasks several times, each trial against a fresh in-memory copy of a fixture repository, and grade the outcomes (decision, tier, files changed, and a command run on the result). Reports pass^k, pass@k, cost per task and the tasks that changed against a baseline. An example suite with six tasks, including two the factory must refuse, is in `evals/temperature`.
- `oafactory dashboard`: a read-only page on `127.0.0.1` showing every repository in the Ledger, its standing and scoreboard, runs in progress, and receipts you can filter and read in plain words. Each receipt also shows the models that ran, the recorded review and its rubric comments, and the run's transcript on request, and an Evals section shows the results of `oafactory eval`. It changes nothing; the page shows the CLI command for each action instead. No new dependencies.
### Fixed

- On Docker Desktop, the Gateway relay now runs its own `node:26-slim` image instead of the sandbox image, so sandbox images without Node (a Python image for mini-swe-agent, for example) work. Set `OAFACTORY_RELAY_IMAGE` to use a mirror.
### Fixed

- The `claude-code` and `mini-swe-agent` Runner commands now work unattended in the Sandbox, as found in live runs. Claude Code no longer tries to call `api.anthropic.com` directly. mini-swe-agent skips its first-run setup prompt, names the model's provider, and no longer fetches a price list from GitHub. Every Runner now gets `OAFACTORY_API_STYLE`, not only the built-in one.
- Credentials can live in an env file that every command loads: `.env` in the current directory when git ignores it, then `~/.oafactory/.env`; values set in the shell still win. A project `.env` git would commit is never loaded. The repository checks in `.env.example` and ignores `.env` files. `oafactory env init` writes a template readable only by you, and `oafactory env check --live` reports what is set and tries each credential against its own service, without printing secrets. Commands warn when the file is readable by others or inside a git repository.
### Fixed

- Requests to model providers and Git hosts no longer fail with `ETIMEDOUT` on networks where IPv6 does not work. Node gives each IPv6 or IPv4 connection attempt 250 ms by default; OAFactory now allows 2 seconds. A larger value set with `--network-family-autoselection-attempt-timeout` is kept.

## [0.3.0] - 2026-11-27

### Fixed

- The Docker sandbox works on Docker Desktop (macOS, and Windows in principle). Before, `oafactory run` and `oafactory conformance --live` failed with `listen EADDRNOTAVAIL`, because the internal network's address is inside Docker Desktop's VM. When that address is not on your machine, the Gateway now listens on loopback and a locked-down relay container forwards the Sandbox's traffic to it and nowhere else. Linux is unchanged.
- The built-in Reviewer's model request is tried up to three times when the network fails or the provider is overloaded or rate-limited, so one passing timeout no longer leaves a change without review evidence. When every try fails, the error names the underlying cause, such as `ETIMEDOUT`, instead of only `fetch failed`.
- `oafactory explain <receipt-id>` no longer says a change was "Reviewed by" the configured Reviewer when no review was recorded, for example because the Reviewer's request failed. It now says no review was recorded and names the Reviewer that was set up.

## [0.2.0] - 2026-11-26

### Added

- This repository ships a `.mcp.json`, so Claude Code offers the OAFactory MCP server to anyone working in it, after they approve it.
- MCP server lists (`.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`) are treated as agent instruction files. `oafactory init` protects them, `oafactory ready` checks for them, and one added by a change is removed before the Runner or Reviewer loads the checkout.
- Newer Node features are used inside the Sandbox when the image has them. From Node 26 the built-in Runner starts under Node's permission model, limiting its own file access to the project. From Node 24, Node programs in the Sandbox honour the proxy settings and reach allowlisted hosts through the Gateway. The default sandbox image is now `node:26-slim`. OAFactory itself still runs on Node 22.13 or later.
- An MCP server, `oafactory-mcp`, built on version 2 of the MCP TypeScript SDK. From Claude or any other MCP client you can read a project's factory rules, draft a work order and see in plain words what it would do, save it, and follow its result. Starting a run from the assistant is off unless the server is given `--allow-run`.
- `oafactory explain <work-order.yaml>` now ends with notes worth knowing before the run, such as a scope that allows code changes but not the tests they need.
- `oafactory explain <work-order.yaml>` and `oafactory explain <receipt-id>`: what will happen, or what happened, in plain words for people who are not engineers. Built from fixed wording, with no model involved.
- `oafactory run "<what you want done>"`: start a run from a sentence, without writing a work order file. The run prints its plain-language explanation before it starts.
- Docs: "A work order, in plain words" and "Free and open", and matching sections on the site.

- A built-in Runner (`roles.runner.use: builtin`): OAFactory's own small coding agent, with file and command tools, for Anthropic-style and OpenAI-style APIs. It needs only Node in the Sandbox image, so `node:22-slim` is now the default image and `oafactory init` selects it.

- Docs: a troubleshooting guide, written from the first run of the factory against its own repository.

### Fixed

- A test report that cannot be downloaded no longer stops the Gate. It is recorded as missing `test_integrity` evidence with the cause, and the change is still decided and given a receipt. Found by running the factory against its own repository.
- When the Gate fails after a change has been opened, the run stays recorded and the error says how to resume with `oafactory gate <change>`.
- Command errors are shortened and drop URL query strings, which can carry signed URLs.
- Piping output into a command that exits early, such as `head`, no longer prints a stack trace.

### Changed

- The receipt comment on a change, and `oafactory explain`, say which evidence the change's tier requires, so a low-risk change is not shown as failing checks it never needed.

- The GitHub adapter opens changes, comments and merges through the REST API, so it no longer needs GraphQL access. Merges are pinned with the API's `sha` parameter.
- `oafactory conformance --live` needs only Node in the image, and C1.1 now includes a positive control: the Gateway must be reachable, so a Sandbox with no network at all cannot pass by accident.
- The Docker sandbox runs the Worker as the Harness's user, so the files it leaves are not owned by root.
- `oafactory explain <receipt>` lists evidence the risk level does not require separately, so a low-risk change is no longer shown as failing checks it never needed.
- The README now leads with a banner, a capture of the demo and a flow diagram.
- Status page: the GitHub adapter's read paths have been run against live GitHub.

## [0.1.0] - 2026-11-24

The first release. It implements all eight build steps of specification v0.1, draft revision 2.

### Added

- **Factory config and tier classifier.** The full `oafactory/v1alpha1` schema, path patterns, and the deterministic classification procedure of spec section 4.
- **`oafactory init` and `oafactory ready`.** Draft a shadow-mode config from a repository, and check that it protects CI, check scripts, tests and agent instruction files.
- **Evidence and the Gate.** Collection of `checks`, `budget`, `test_integrity`, `new_test`, `holdout`, `review` and `behavior` evidence from their sources; the eight-step decision procedure; merges pinned to the evaluated commit; one rerun for a failed check.
- **Receipts.** In-toto v1 statements, written before any merge, with DSSE signing through a local Ed25519 key or Sigstore.
- **Ledger.** An append-only SQLite store for receipts, outcomes and standing, with JSON Lines export and a scoreboard.
- **Standing.** Shadow mode, agreement tracking, promotion confirmed by a person, audit sampling from the OS random source, and demotion on revert.
- **Host adapters** for GitHub (`gh`) and GitLab (`glab`), and an in-memory host for tests and the demo.
- **Harness.** Credential-free checkouts, commits through a pristine git directory, base-branch instruction files, attempts and abandoned runs.
- **Gateway.** Per-run budgeted keys, model aliases, usage metering for Anthropic and OpenAI-style APIs, and an HTTPS egress allowlist.
- **Sandboxes.** Docker on an internal network, and an uncontained local sandbox for development.
- **Watcher.** Rerun-once at the merge commit, automatic revert, and exact-inverse revert merging.
- **Conformance suite.** Tests named after spec IDs C1.1 to C3.8, plus live Sandbox probes (`oafactory conformance --live`).
- **`oafactory demo`.** The whole lifecycle on an in-memory Git host.
- **Marketing site and documentation**, as a Next.js app deployable to Vercel, with the docs also ready for Mintlify.

### Project

- Contributions go through feature branches and pull requests that merge when CI is green; `main` is protected by a ruleset kept in `.github/rulesets/main.json`.
- CodeQL scans every pull request.
- Releases are tagged automatically when a new version lands on `main`.

### Known limitations

- The GitHub and GitLab adapters, the Docker sandbox, Sigstore signing and the built-in agent command lines have not been run against live services.
- No Postgres Ledger backend and no `pr-agent` Reviewer adapter yet.
- See [Status and limits](docs/reference/status.mdx) for the full list, including where the implementation departs from the spec.

[Unreleased]: https://github.com/khalaharvi/oafactory/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/khalaharvi/oafactory/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/khalaharvi/oafactory/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/khalaharvi/oafactory/releases/tag/v0.1.0
