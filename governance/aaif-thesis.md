# OAFactory: a thesis for the Agentic AI Foundation

*Draft for a future AAIF project proposal. 2026-11-30.*

## The problem

Coding agents now write a large share of changes, and the bottleneck has moved from writing code to deciding what may merge. Teams answer that question in one of two ways today: a person reads every agent-written change, which caps the benefit of the agent at the speed of review, or the agent's own account ("tests pass, looks good") is trusted, which is not evidence. Published studies find that roughly half of agent patches that pass their tests would still be rejected by maintainers. There is no open, vendor-neutral way to let agents merge some changes on their own while proving, change by change, why that was safe.

## The approach

OAFactory is an open specification and reference implementation of a software factory with a deterministic gate:

- **Work orders** say what to do, where changes may land, and what the work may cost.
- An agent of the user's choice works in a **sandbox** that has no credentials and no route out except a **gateway**, which holds the model keys, meters spending per run, and allows network access only to an allowlist.
- A second model from a different maker **reviews** the change from a fresh context.
- The **Gate**, a fixed set of rules and not a model, sorts the change into a risk tier by the files it touches and requires the evidence that tier needs: passing checks, every earlier test still running, a new test, an independent review, a budget kept. It decides from evidence it gathers itself, never from what the agent says.
- Every decision is a **signed receipt** in an append-only ledger, in the in-toto format with Sigstore signing.
- Autonomy is **earned**: a repository starts in shadow mode, where people merge everything and the factory records what it would have done, and gains the right to merge a tier only after its record of agreement with people is good enough. One revert takes the right away.

The result is that "may this agent-written change merge without a person?" has an answer that is checkable, repeatable and auditable.

## Why AAIF

AAIF's projects give agents standard ways to reach tools (MCP), to read project instructions (AGENTS.md), to talk to each other (A2A), to pass through gateways (agentgateway) and to run in sandboxes (OpenSandbox). What they do not yet have is a neutral standard for the last step: deciding whether an agent's work is safe to ship. OAFactory's specification is that missing step, and it is meant to be implemented by others, which is why it is written as a specification with a conformance suite rather than as a product.

## Relation to AAIF projects

| Project | Relation today | Planned |
|---|---|---|
| Model Context Protocol | OAFactory ships an MCP server for drafting and following work orders | Keep it on the current SDK |
| AGENTS.md | Agent instruction files are treated as protected: a change to them always goes to a person, and the agent and reviewer only ever read the base branch's copies | — |
| agentgateway | Not used | An optional upstream for model traffic behind OAFactory's gateway, which keeps per-run budgets and egress control ([maturity standard](maturity-spec.md), I-1) |
| OpenSandbox | Not used | An optional sandbox backend on Linux once its 1.3 release is stable (I-2) |
| Agent2Agent, goose | Not used | goose can be a Runner through `use: command`; untested |

## Status

Version 0.3, alpha, one maintainer, started November 2026. Verified live on GitHub with real models and three agents (OAFactory's built-in agent, Claude Code and mini-swe-agent) in a Docker sandbox on macOS, containment probed on Linux in CI, Sigstore signing exercised in GitHub Actions, and an eval suite that measures the factory itself. Not yet: earned-mode merges in production, GitLab, OpenAI-style models, or any outside adopter. The full list is on [Status and limits](../docs/reference/status.mdx), and the plan to close it is the [maturity standard](maturity-spec.md).

## Ask

Sandbox status, once the M0 requirements in the maturity standard are met: a neutral home for the specification, and a place to find the first organizations willing to run it in shadow mode.
