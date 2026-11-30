# OAFactory maturity standard

**Status:** draft 1, 2026-11-30. **Owner:** the maintainers ([MAINTAINERS.md](../MAINTAINERS.md)).

OAFactory decides whether code may merge without a person reading it. A tool with that job has to be held to a higher bar than the code it judges. This document defines that bar: what "mature" means for OAFactory, measured in evidence rather than claims, and the work between today and each level.

It is written against the [AAIF Project Lifecycle Policy](https://github.com/aaif/technical-committee/blob/main/governance/project-lifecycle-policy.md) (Sandbox, Growth, Impact), and adds the engineering bar that a merge-deciding tool needs on top of it.

## 1. Rules of this standard

1. **Evidence or it is not met.** A requirement is met only when the evidence column names something a reader can check: a merged pull request, a CI run, a file, a published artifact, a live run recorded on [Status and limits](../docs/reference/status.mdx).
2. **One place of truth.** Each requirement's status lives in this file. A change that meets one updates its row in the same pull request.
3. **No level by assertion.** The README, the website and a release may name a level only when every requirement at that level and below is met.
4. **Regressions count.** A requirement that stops holding (a CI job removed, a platform that breaks) goes back to open, and the level drops until it is fixed.
5. **Reviewed quarterly.** The maintainers review this file every quarter, as AAIF reviews its projects, and record the date below.

## 2. Levels

| Level | Meaning | Maps to |
|---|---|---|
| **M0 Sandbox-ready** | Everything AAIF asks of a Sandbox proposal is in place | AAIF Sandbox |
| **M1 Reliable** | Safe to run in shadow mode on real repositories, and to start earning standing: stable interfaces, verified on every supported platform, a trustworthy supply chain | The bar for a 1.0 release |
| **M2 Growth-ready** | Used by others and built by more than one organization | AAIF Growth |
| **M3 Impact-ready** | Industry adoption and durable, multi-organization governance | AAIF Impact |

Today: **M0 is close** (see G-* below); M1 is the main body of work; M2 and M3 depend on adoption that no code change can produce.

## 3. Requirements

Status: **met** (with evidence), **open**, or **in review** (a pull request exists).

### Governance and community (G)

| ID | Level | Requirement | Acceptance evidence | Status |
|---|---|---|---|---|
| G-1 | M0 | OSI-approved permissive license | `LICENSE` (Apache-2.0), shipped in both packages | met: LICENSE; packages in review (#30) |
| G-2 | M0 | Code of conduct, security policy, contributing guide | `CODE_OF_CONDUCT.md`, `SECURITY.md`, `CONTRIBUTING.md`; GitHub community profile 100% | met |
| G-3 | M0 | Governance: roles, decisions, how to become a committer and a maintainer | `GOVERNANCE.md` | in review (this change) |
| G-4 | M0 | Named maintainers | `MAINTAINERS.md` | in review (this change) |
| G-5 | M0 | A 1–2 page thesis aligned with AAIF's mission | `governance/aaif-thesis.md` | in review (this change) |
| G-6 | M0 | Dependencies and their licenses | `governance/dependencies.md`, and an SBOM per release (R-2) | in review (this change, #30) |
| G-7 | M0 | Public roadmap | `ROADMAP.md`, derived from this file | in review (this change) |
| G-8 | M0 | Communication channel besides issues | GitHub Discussions enabled and linked from the README | open: a maintainer must enable Discussions |
| G-9 | M0 | Website on the project's own domain | `oafactory.org` registered and serving the docs; receipts' predicate type resolves there | open: the domain is not registered |
| G-10 | M2 | At least two named committers from two organizations, with commits from both over six months | `MAINTAINERS.md`, git history | open |
| G-11 | M2 | Production use by at least two unaffiliated organizations | `ADOPTERS.md`, each entry confirmed by the adopter in a pull request | open |
| G-12 | M3 | Multi-organization maintainer group and a governance change process used at least once | `GOVERNANCE.md` history | open |

### Releases and supply chain (R)

| ID | Level | Requirement | Acceptance evidence | Status |
|---|---|---|---|---|
| R-1 | M0 | Automated validation and release | CI on every pull request; release workflow tags from the changelog | met |
| R-2 | M1 | Installable packages with provenance and SBOMs | `npm install oafactory` works; npm shows provenance; each GitHub release carries tarballs, CycloneDX SBOMs and a build attestation | in review (#30); needs an `NPM_TOKEN` secret |
| R-3 | M1 | Dependency updates | Dependabot for npm and Actions | in review (#31) |
| R-4 | M1 | OpenSSF Scorecard published, score 7 or higher | Scorecard badge and results | in review (#31); score unknown until the first run |
| R-5 | M1 | Actions pinned by commit SHA, least-privilege workflow tokens | Scorecard "Pinned-Dependencies" and "Token-Permissions" checks pass | open |
| R-6 | M1 | Branch protection on `main`: required checks, no force pushes, linear history | Repository ruleset requiring `typecheck`, `test`, `web`, `conformance-live` | open: one ruleset exists; required checks to be confirmed and extended |
| R-7 | M1 | Signed release tags | `git tag -v` verifies; Scorecard "Signed-Releases" | open |
| R-8 | M1 | OpenSSF Best Practices "passing" badge | bestpractices.dev entry linked from the README | open: needs a maintainer to register |

### Verification (V)

Every path the factory can take must have run for real, on every platform it claims, and the runs that can be automated must run in CI.

| ID | Level | Requirement | Acceptance evidence | Status |
|---|---|---|---|---|
| V-1 | M0 | Containment probes on Linux in CI on every pull request | Live workflow `conformance-live` green | in review (#32, after the fix in #33) |
| V-2 | M1 | Containment probes on macOS (Docker Desktop) in CI | A macOS job running `conformance --live`, or a documented, dated manual run per release | open: manual runs only |
| V-3 | M1 | Windows (Docker Desktop with WSL 2) supported or explicitly unsupported | A run recorded on Status and limits, or a documented "not supported" | open |
| V-4 | M1 | Earned mode run live: the Gate merges on its own, signed with Sigstore | A playground run: promotion confirmed by a person, then a Gate merge whose receipt verifies (C3.8) | open: needs the Gate and Watcher tokens |
| V-5 | M1 | The Watcher's revert run live | A merged change failing at the merge commit twice, a revert opened and merged as an exact inverse | open: needs the Watcher token |
| V-6 | M1 | GitLab adapter run live end to end | A work order on a gitlab.com project: merge request, pipeline, receipt | open: needs a GitLab project and token |
| V-7 | M1 | OpenAI-style models run live, and an independent reviewer from another model family | A playground run with an OpenAI model as Runner or Reviewer; Tier 1 review evidence met | open: needs an OpenAI key |
| V-8 | M1 | A full work order on Linux in CI | The Live `eval` job run at least once per release, results kept | in review (#32); needs an `ANTHROPIC_API_KEY` secret |
| V-9 | M1 | Every agent command line the docs offer has run, or is marked unverified | `pi` and `codex` run, or removed from the table | open |

### Security (S)

| ID | Level | Requirement | Acceptance evidence | Status |
|---|---|---|---|---|
| S-1 | M0 | Private vulnerability reporting | `SECURITY.md`; GitHub private reporting enabled | met |
| S-2 | M1 | A written threat model covering the Worker, the Gateway, the Gate, prompt injection and the supply chain, with each mitigation linked to a test | `docs/concepts/threat-model.mdx` | open |
| S-3 | M1 | Fuzzing of every parser that reads untrusted input: work orders, factory config, JUnit reports, diffs, model replies | A fuzz job in CI; no crash in 1 hour per target | open |
| S-4 | M1 | Security response target met on a test report | A dry-run report handled within the `SECURITY.md` window | open |
| S-5 | M3 | An independent security review of the Sandbox, Gateway and Gate | Published report and fixes | open |

### Stability (A)

| ID | Level | Requirement | Acceptance evidence | Status |
|---|---|---|---|---|
| A-1 | M1 | A compatibility policy for the factory config, work orders, receipts, the CLI and the MCP tools: what may change in a minor release, how long a deprecation lasts | `docs/reference/compatibility.mdx` | open |
| A-2 | M1 | API version `v1beta1`, with a migration note from `v1alpha1` | Schema and docs | open |
| A-3 | M1 | The specification leaves draft for the scope it covers | `spec/` revision marked final; every departure on Status and limits resolved or accepted | open |
| A-4 | M1 | Receipts from every earlier version still read and verify | A test over stored receipts from each release | open |
| A-5 | M2 | A Postgres Ledger for teams | Backend implemented behind the existing interface, with the same conformance tests | open |

### Evals (E)

| ID | Level | Requirement | Acceptance evidence | Status |
|---|---|---|---|---|
| E-1 | M0 | An eval suite for the factory, graded on outcomes and on the review | `oafactory eval`, `evals/temperature` | met (#27, #28) |
| E-2 | M1 | At least 20 tasks, at least a quarter of them work the factory must refuse, drawn from real failures | Suite files; each task's origin noted | open: 6 tasks |
| E-3 | M1 | A release gate: no release while any task's pass^3 drops against the previous release | Release workflow step comparing to the stored baseline | open |
| E-4 | M1 | Grader checks: every grader run against a correct and a wrong solution | Tests like `test/eval.test.ts` for every suite | met for the example suite |

### Integrations (I)

| ID | Level | Requirement | Acceptance evidence | Status |
|---|---|---|---|---|
| I-1 | M1 | agentgateway as an optional upstream for model traffic | See section 4. A playground run through agentgateway with budgets, egress and run keys still enforced by OAFactory's Gateway | open |
| I-2 | M2 | OpenSandbox as an optional Sandbox backend on Linux | See section 4. `conformance --live --sandbox opensandbox` passes C1.1 to C1.3 | open: wait for OpenSandbox 1.3 |
| I-3 | M0 | MCP server and AGENTS.md support | `oafactory-mcp`; instruction-file protection | met |

### Operations (O)

| ID | Level | Requirement | Acceptance evidence | Status |
|---|---|---|---|---|
| O-1 | M1 | The repository gates itself in shadow mode | The OAFactory Gate workflow posts receipts on pull requests | in review (#29) |
| O-2 | M1 | A release cadence and a support window | `ROADMAP.md` states both | in review (this change) |
| O-3 | M2 | Agreement data from real use: at least 50 shadow-mode receipts on this repository, with agreement measured | Scoreboard from the self-gate Ledger | open |

## 4. Integration decisions

The question was whether adopting two AAIF projects, agentgateway and OpenSandbox, would make OAFactory more mature. Both were evaluated against what OAFactory's own components must guarantee, from their documentation as of 2026-11-30.

### agentgateway: adopt as an optional upstream, not as a replacement

agentgateway (Linux Foundation, v1.7.0, Rust, Apache-2.0) is a mature gateway for model, MCP and A2A traffic: native `/v1/messages` and `/v1/chat/completions`, many providers, model aliases, virtual keys, token metering, OpenTelemetry and Prometheus.

As a **replacement** for OAFactory's Gateway it would weaken guarantees the spec depends on:

- Its per-key USD budget is charged after each response, so the request that crosses the limit completes, and the refusal is HTTP 429, which agent clients treat as a retryable rate limit. OAFactory refuses with 402 before the request is sent.
- A model without a price in its catalog is never charged, so a budget silently fails open.
- Its CONNECT egress allowlist is configured per route or per credential, which fits OAFactory's per-run keys poorly; a refused tunnel shows up as a TLS error rather than a clear refusal.
- Per-run transcripts are not a documented feature.

As an **upstream** it adds what OAFactory lacks: more providers, fallback and routing between providers, rate limiting across runs, and production-grade observability. OAFactory's Gateway keeps run keys, budgets, egress and transcripts, and sends model traffic to agentgateway through each model's `base_url`.

**Decision:** I-1. Acceptance: a documented configuration, a test that budgets and the egress allowlist still hold with agentgateway as the upstream, and a live run on the playground. Open question to settle in that work: how agentgateway authenticates a client sending Anthropic's `x-api-key` header.

### OpenSandbox: not now for the local CLI; pilot as an optional backend on Linux

OpenSandbox (AAIF, about 18,000 stars, Apache-2.0) offers stronger isolation runtimes (gVisor, Kata, Firecracker), per-sandbox egress policies, a credential vault and lifecycle management, with a TypeScript SDK.

For OAFactory today it would add more than it removes:

- It runs a server (Python) in front of Docker, which OAFactory already drives directly: a new daemon, API key and trust boundary on every developer's machine.
- The stronger runtimes are Linux-only, and macOS with Docker Desktop is not documented.
- Version 1.3, whose forward-proxy egress mode matches OAFactory's design, was still a release candidate on 2026-11-30, and forward mode cannot be combined with its egress policies or credential vault.
- Defaults that OAFactory's sandbox sets explicitly (dropped capabilities, no new privileges, a process limit, a read-only tools mount) were not confirmed in its documentation.

**Decision:** I-2, at level M2. Acceptance: after OpenSandbox 1.3 is stable, a `Sandbox` implementation behind the existing interface, used only when chosen, that passes the same live containment probes (C1.1 to C1.3) on Linux with gVisor, plus a hardening test for the defaults above. The Docker sandbox stays the default.

## 5. Review log

| Date | Reviewed by | Level held | Notes |
|---|---|---|---|
| 2026-11-30 | Initial draft, written with Claude Code | none yet (M0 close) | Gaps from the AAIF assessment; integration decisions recorded |
