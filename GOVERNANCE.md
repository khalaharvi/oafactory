# Governance

OAFactory is an open project under the Apache License 2.0. This document says who decides what, how decisions are made, and how people take on more responsibility. It is written for the project as it is today, one maintainer, and for how it intends to grow.

## Roles

| Role | Who | Can |
|---|---|---|
| **Contributor** | Anyone who opens an issue, a pull request or a discussion | Propose any change |
| **Committer** | Listed in [MAINTAINERS.md](MAINTAINERS.md) | Review and approve pull requests; merge changes outside the paths below that need a maintainer |
| **Maintainer** | Listed in [MAINTAINERS.md](MAINTAINERS.md) | Everything a committer can, plus: approve changes to the paths that need a person, cut releases, change this document, and handle security reports |

AI coding agents are contributors like any other, with the rules in [AGENTS.md](AGENTS.md): they never merge their own work, never edit existing tests, and say what they did not verify. The pull request says which agent wrote it, and a person is accountable for every change that merges.

## How decisions are made

- **Most changes** are decided in their pull request by lazy consensus: a change that passes the required checks and has a committer's or maintainer's approval merges unless someone with standing objects.
- **Changes to the paths that need a person** (the list in [AGENTS.md](AGENTS.md): the factory's own config, CI, the specification, package manifests, the decision core and existing tests) need a maintainer's approval. The repository's own Gate classifies these as Tier 3, so the factory can never accept them on its own.
- **Behaviour** is decided by the [specification](spec/oafactory-spec-v0.1.md). Where the code departs from it, the departure is recorded on [Status and limits](docs/reference/status.mdx) in the same pull request.
- **Disagreements** are settled by discussion in the pull request or issue. When that does not settle it, the maintainers decide by simple majority. With one maintainer, that maintainer decides and writes the reason in the thread.

## Becoming a committer

A contributor becomes a committer after a sustained record of good contributions, typically several merged pull requests over at least two months, including reviews of others' work. Any maintainer may nominate them in a pull request to [MAINTAINERS.md](MAINTAINERS.md); the nomination passes with the approval of a majority of maintainers and no objection within seven days.

## Becoming a maintainer

A committer becomes a maintainer the same way, after at least six months as a committer and a record of reviews on the paths that need a person. The project's aim is maintainers from more than one organization; while there is only one, the second maintainer will be nominated as soon as a committer meets this bar.

## Stepping down and inactivity

Anyone may step down at any time by opening a pull request against [MAINTAINERS.md](MAINTAINERS.md). A committer or maintainer with no activity for twelve months is moved to emeritus after a pull request that stays open for fourteen days.

## Releases

Maintainers cut releases by merging a pull request that sets the version and moves the changelog's entries under it; the release workflow tags it and publishes it. The cadence and support window are in [ROADMAP.md](ROADMAP.md).

## Security

Vulnerabilities are reported privately as described in [SECURITY.md](SECURITY.md) and handled by the maintainers.

## Code of conduct

Everyone in the project follows the [Code of Conduct](CODE_OF_CONDUCT.md). Maintainers enforce it.

## Maturity

What the project must show at each stage of maturity, and where it stands, is in [governance/maturity-spec.md](governance/maturity-spec.md).

## Changing this document

Changes to this document need a maintainer's approval in a pull request that stays open for at least seven days, so that contributors can comment.
