# Roadmap

Where OAFactory is going, in the order the work is planned. Each item names the requirement it meets in the [maturity standard](governance/maturity-spec.md), where the acceptance evidence for it is defined. Dates are intentions, not promises.

## Releases and support

- **Cadence:** a minor release when a milestone below is done, and at least every two months while there is work in progress. Fixes for security issues are released as soon as they are ready.
- **Support:** the latest minor release gets fixes. Until 1.0, there are no backports.
- **Version 1.0** means maturity level M1 (Reliable): every M1 requirement met, with evidence.

## Now: 0.4, a project others can install and trust (M0)

- The repository gates itself in shadow mode (O-1)
- Packages on npm with provenance, SBOMs and build attestations (R-2)
- Dependabot and the OpenSSF Scorecard (R-3, R-4)
- Containment probed on Linux in CI on every pull request (V-1)
- Governance, maintainers, roadmap, thesis and dependency list (G-3 to G-7)
- GitHub Discussions and the `oafactory.org` domain (G-8, G-9)

## Next: 0.5, every path run for real (M1, verification)

- Earned mode live: promotion, a Gate merge signed with Sigstore, and the Watcher's revert (V-4, V-5)
- GitLab live end to end (V-6)
- OpenAI-style models, and a reviewer from another model family (V-7)
- A full work order on Linux in CI at every release (V-8)
- macOS in CI or per-release recorded runs, and a decision on Windows (V-2, V-3)
- agentgateway as an optional upstream for model traffic (I-1)

## Then: 0.6, safe to depend on (M1, security and stability)

- A written threat model, each mitigation linked to a test (S-2)
- Fuzzing of every parser that reads untrusted input (S-3)
- A compatibility policy and API version `v1beta1` (A-1, A-2)
- Receipts from every earlier version still verify (A-4)
- The eval suite grown to 20 or more tasks, and used as a release gate (E-2, E-3)
- Actions pinned by commit, branch protection and signed tags (R-5 to R-7), and the OpenSSF Best Practices badge (R-8)

## 1.0: Reliable (M1 complete)

The specification leaves draft for its scope (A-3), and every M1 requirement is met.

## After 1.0: growth (M2)

- Two unaffiliated organizations using it in production, and committers from two organizations (G-10, G-11)
- A Postgres Ledger for teams (A-5)
- OpenSandbox as an optional Sandbox backend on Linux (I-2)
- A proposal to the Agentic AI Foundation, using [governance/aaif-thesis.md](governance/aaif-thesis.md)

## Proposed: version 0.2 of the specification

[spec/oafactory-spec-v0.2-proposal.md](spec/oafactory-spec-v0.2-proposal.md) proposes work orders the factory raises itself from sources a person has authorized, deployment and production signals as outcomes, Tier 2 changes that may merge without a person, and the records a change-control audit asks for. It is a proposal: not reviewed, not implemented, and not yet placed in the milestones above. Its first step is the 0.5 milestone, earned mode live.

## Not planned for this version of the specification

Changes spanning several repositories and monorepo ownership. Deployment, production signals and work orders the factory generates for itself are not in version 0.1; they are the subject of the 0.2 proposal above.
