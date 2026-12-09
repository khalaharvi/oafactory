# OAFactory Specification, v0.2 proposal

Date: 2026-12-09. Status: proposal, not yet reviewed by anyone. **Nothing in this document is implemented.**

This document amends [v0.1 draft, revision 2](oafactory-spec-v0.1.md). Until a part of it is implemented and its conformance tests pass, v0.1 remains the source of truth for behaviour. Each part is meant to land on its own, in the build order of section 14, and to move into the main specification when it does.

## 0. What changes and why

v0.1 covers one change from work order to merge and a watch period. A person writes every work order, a person decides every Tier 2 and Tier 3 change, and what happens after merge is judged only by the required checks on the default branch.

v0.2 extends the scope in three directions:

1. **Self-raised work.** The factory may raise work orders from sources a person has authorized, such as a failing check.
2. **Delivery.** Release, deployment and production signals become outcomes that the Watcher reads and that standing is earned on.
3. **Tier 2.** A Tier 2 change may merge without a person where the repository has earned it and the change can be rolled back automatically.

The aim is to remove the person from reviewing and merging each change, without removing them from the things only a person should decide. Section 5 says model review is weak evidence, so v0.2 does not lean on better review before merge. It leans on consequences being observed and cheap to undo after it.

People keep five controls, and no part of v0.2 may weaken them:

| Control | Where |
|---|---|
| Authorizing a source, and reviewing that authorization on a schedule | section 4 |
| Confirming each promotion | v0.1 section 7 |
| Reading the audited sample | v0.1 section 7 |
| Deciding every Tier 3 change | section 5 |
| Pausing the factory | section 9 |

Conventions are those of v0.1 section 0. The API version stays `oafactory/v1alpha1`; every field added here is optional, and a config without them behaves exactly as v0.1 says.

## 1. Terms added

| Term | Meaning |
|---|---|
| Source | A named, configured origin of self-raised work orders |
| Trigger | One observed fact that makes a source raise a work order, such as "check `test` failed on the default branch at commit X" |
| Authorization | A person's recorded decision that a source may raise work orders |
| Proposal | An issue the factory opens to suggest work it is not allowed to start |
| Environment | A place a change is delivered to: a running service or a published package |
| Deployment | One delivery of a commit to an environment |
| Signal | A named measurement of an environment, read from outside the repository |
| Rollback | Returning an environment to its last healthy deployment |
| Control record | The facts about one change that a change-control audit asks for (section 11) |

## 2. Roles added and changed

| Role | May | Must never |
|---|---|---|
| Originator | Read checks, deployments and the Ledger; raise a work order from an authorized source; open a proposal | Raise a work order outside a source's template; raise work that may touch a protected path; merge; authorize a source |
| Observer | Read deployments and signals | Write to an environment; be readable or writable by the Worker |
| Watcher (changed) | As v0.1, and request a rollback through the Delivery interface | Deploy anything other than a rollback |

- The Originator MUST have its own credential, distinct from the Harness, Gate and Watcher credentials, limited to reading and to opening issues. It MUST NOT be present in the Sandbox.
- Signal definitions, thresholds and the credentials that read them MUST live outside the Worker's reach. Thresholds are read from the base-branch config.
- The factory does not deploy. It reads the deployments the repository's own delivery pipeline makes, and it may ask for a rollback.

## 3. Config additions

```yaml
sources:
  - id: failing-check
    on: check_failed            # a required check failed on the default branch
    scope: { paths: [src/, tests/] }
    budget: { usd_per_run: 1.00, max_attempts: 2 }
    limits: { per_day: 2, usd_per_week: 10.00 }
    review_days: 90
  - id: flaky-check
    on: check_flaky             # the Watcher recorded the same flaky check 3 times
    scope: { paths: [tests/] }
    limits: { per_day: 1, usd_per_week: 5.00 }

delivery:
  environments:
    - id: site
      kind: service
      observe: { use: my-platform, project: web }
      one_change_per_deployment: true
      signals:
        - { id: deploy, use: deployment_state }
        - { id: home, use: http, url: "https://example.com/", expect_status: 200 }
        - { id: errors, use: error_rate, max: 0.01, window_minutes: 30 }
      rollback: { automatic: true, drill_days: 90 }

autonomy:
  promote:
    2: { after_held: 100, min_agreement: 0.97, max_reverts: 0 }
  audit_rate_by_tier: { 2: 0.20 }
  pause: false
```

| Field | Meaning |
|---|---|
| `sources[].on` | The kind of trigger. v0.2 defines `check_failed`, `check_flaky`, `revert_followup` and `rollback_followup` |
| `sources[].scope`, `budget` | The scope and budget of every work order the source raises. `budget` may lower the config's ceilings, never raise them |
| `sources[].limits` | Ceilings on how much work the source may raise |
| `sources[].review_days` | How long an authorization lasts before a person must renew it. Default 90, *provisional* |
| `delivery.environments[].kind` | `service` or `package` |
| `delivery.environments[].observe` | The Delivery adapter that reads this environment's deployments |
| `one_change_per_deployment` | The repository's pipeline deploys each merge on its own. Needed for attribution (section 7) |
| `signals` | What "healthy" means for the environment |
| `rollback.automatic` | The Watcher may request a rollback without a person |
| `rollback.drill_days` | A rollback must have been exercised in this environment within this many days |
| `autonomy.promote.2` | Promotion thresholds for Tier 2. With zero failures in 100 trials the failure rate is plausibly as high as about 3% |
| `autonomy.audit_rate_by_tier` | An audit rate per tier. It may raise `audit_rate` for a tier, never lower it |
| `autonomy.pause` | When true the factory raises no work and merges nothing (section 9) |

`sources` and `delivery` are part of the factory config, so they are read from the base branch and are Tier 3 to change.

## 4. Self-raised work orders

Amends v0.1 section 6, which requires every work order to come from a person.

- A work order MUST come from a person authorized for the repository, **or from a source that such a person has authorized**. The authorization is a Ledger record naming the source, the person, and the config commit it was given for.
- An authorization MUST lapse when the source's entry in the config changes, and after `review_days`. A lapsed source raises nothing until a person authorizes it again.
- A person authorizes a source once, not each work order. This is the step v0.2 removes.

How a source raises a work order:

1. The Originator observes a trigger through the Host or Delivery interface. It MUST read the fact from its source itself. Text in an issue, a comment, a log or a commit message is never a trigger.
2. The work order's `scope` and `budget` are the source's. A trigger MUST NOT be able to change them.
3. The work order's `intent` is fixed wording per trigger kind, with named fields filled from the trigger. Each field MUST be checked against a pattern for its kind (a check name, a commit SHA, a run id). Free text from the trigger, including log output and error messages, MUST NOT be copied into the intent.
4. The work order records `origin: { source, trigger }` and `requested_by` is the source's id.
5. If the source's limits are reached, or the same trigger already has a work order, nothing is raised.

Further rules:

- A source's `scope` MUST NOT include a path that matches `protected`. Work that needs a protected path is a proposal (section 5).
- A self-raised change is classified and gated exactly as any other. Being self-raised earns nothing: the same tier, the same evidence, the same standing.
- A source MUST stop, and its authorization MUST lapse, when a change it raised is reverted or rolled back. A person re-authorizes it.
- `revert_followup` and `rollback_followup` raise work to fix what the Watcher undid. They MUST NOT raise work for a change that was itself a follow-up: one attempt, then a proposal.
- Self-raised work orders count against a repository-wide ceiling as well as the source's own.

Not defined in v0.2: sources for dependency updates and security advisories. See section 13.

## 5. Proposals

The factory can see work it must not start. It says so by opening an issue.

- The Originator MUST open a proposal, and MUST NOT raise a work order, when the work would touch a protected path, when a source's limits or follow-up rule stop it, or when no source covers the trigger.
- A proposal is an issue with fixed wording and the same validated fields as a work order's intent. It carries a label that only the factory applies.
- A proposal is not a work order and authorizes nothing. It becomes work only when a maintainer takes the action v0.1 section 6 requires, such as applying the work label.
- The factory MUST NOT raise or propose work against its own decision core more than a configured number of times per week, default 1, and MUST NOT apply the work label to anything.
- Every Tier 3 change is decided by a person, as in v0.1. v0.2 adds no path by which a Tier 3 change merges on its own.

## 6. Delivery interface

One implementation per delivery system, beside the Host interface of v0.1 section 9.

| Verb | Meaning |
|---|---|
| List deployments | Deployments of an environment, newest first, each with its commit and state |
| Read a deployment | State (`building`, `ready`, `failed`, `rolled_back`), commit, the commit of the deployment it replaced |
| Read a signal | The signal's value over a window, with its source |
| Request a rollback | Return the environment to a named earlier deployment |

- For a `package` environment a deployment is a published version, and a rollback moves the default install tag back to the last healthy version and marks the bad one deprecated. A registry that does not allow withdrawal is not a reason to claim more.
- A signal with no data is `unknown`. `unknown` is never healthy.
- Adapter named in v0.2: `npm` for a package. v0.2 names no adapter for a service; each sits behind the same four verbs.

## 7. Delivery outcomes and the Watcher

Amends v0.1 section 11.

For each factory-merged change and each environment, for `watch.window_hours`:

1. Find the first deployment whose commit contains the merge. If none appears within the window, record `not_delivered` for that environment.
2. If the deployment fails, or any signal is unhealthy over its window, the Watcher MUST request a rollback when `rollback.automatic` is true, and otherwise MUST open a proposal marked urgent.
3. A signal that is `unknown` stops the change counting as healthy. If it is still `unknown` at the end of its window, treat it as unhealthy.
4. After a rollback the Watcher MUST open a revert of the merge, as in v0.1.

Outcomes, extending v0.1's `held` and `reverted`:

| Result | Meaning |
|---|---|
| `held` | Stayed merged for the window, and every environment that received it stayed healthy |
| `reverted` | As v0.1 |
| `rolled_back` | A deployment containing only this change was rolled back |
| `suspect` | A deployment containing this change and others was rolled back |
| `not_delivered` | No environment received it within the window |

Attribution. v0.1 calls attributing a later failure to an earlier merge unsolved, and it still is. v0.2 narrows the question to what can be decided:

- When a rolled-back deployment contains exactly one change, that change is `rolled_back`.
- When it contains several, each is `suspect`. A `suspect` change is not `held`. It removes standing only if a person confirms it, or if it fails again when deployed on its own.
- Evidence toward Tier 2 standing counts only from environments with `one_change_per_deployment`.
- A failure after the watch window is attributed to nothing.

## 8. Tier 2

Amends v0.1 sections 5 and 7, where Tier 2 always escalates.

A Tier 2 change MAY merge without a person when all of these hold:

- the repository has standing at Tier 2;
- the Tier 2 bar of v0.1 is met, including `behavior`;
- at least one holdout check is configured, and `holdout` is met;
- every environment the change's paths deliver to has `rollback.automatic` true and a rollback drill within `drill_days`;
- those environments have `one_change_per_deployment`;
- the change did not exceed a Tier 2 size limit, which a config MUST set before Tier 2 can hold standing.

Otherwise the decision is `escalate` with the evidence summary, as in v0.1.

Step 5 of v0.1 section 7 becomes: if the tier is 3, or the tier is 2 and the conditions above do not hold, `escalate`.

Tier 3 is unchanged. It always goes to a person.

## 9. Standing, changed

- **Held means delivered.** Where `delivery` is configured, a change counts toward promotion only when its outcome is `held` in the sense of section 7. `not_delivered` and `suspect` do not count.
- **Promotion to Tier 2** requires standing at Tier 1 and the thresholds of `autonomy.promote.2`. A person MUST confirm it.
- **Demotion.** `rolled_back` demotes exactly as `reverted` does: standing is removed at that tier and every tier above it.
- **Rollback drill.** If an environment's last successful rollback is older than `drill_days`, Tier 2 changes delivering to it escalate until a drill succeeds.
- **Audit.** The audit draw uses the higher of `audit_rate` and the tier's entry in `audit_rate_by_tier`.
- **Pause.** While `autonomy.pause` is true, or a pause record is the latest of its kind in the Ledger, the Originator raises nothing and the Gate records `would_merge` in place of `merge`. Any person authorized for the repository can pause. Only a person can resume. The Watcher keeps watching and may still roll back.
- **Automatic pause.** Two demotions within one watch window pause the factory.

## 10. Receipt and Ledger additions

The receipt predicate gains two optional fields:

```json
"origin": { "kind": "source", "source": "failing-check", "trigger": { "check": "test", "commit": "<sha>" } },
"authorization": { "record": "<ledger id>", "by": "<person>", "at": "<time>" }
```

For a work order a person wrote, `origin.kind` is `person` and `authorization` names how they were authorized, such as the label they applied.

New Ledger record kinds, all append-only:

| Record | Written by | When |
|---|---|---|
| Authorization | Gate | A person authorizes, renews or revokes a source; an authorization lapses |
| Deployment | Watcher | A deployment containing a factory-merged change reaches a final state, or a rollback is requested |
| Pause | Gate | The factory is paused or resumed, with who and why |

An outcome record gains the environments it was judged on and the signals read for each.

## 11. Change control

Teams that adopt the factory answer to change-control requirements. v0.2 makes the Ledger sufficient to answer them, so that removing the person from a merge does not remove the record an auditor asks for.

For any period, the factory MUST be able to produce, from the Ledger alone, a report listing every change with its control record:

| Question | Answered by |
|---|---|
| Who asked for this change, and were they allowed to? | `origin`, `authorization` |
| What was changed? | The receipt's subject commit and the change number |
| Who or what wrote it? | `run.runner`, `run.runner_model` (resolved, not an alias) |
| Was it tested, and by what? | `evidence`, each with its source |
| Who or what approved it, and were they independent of the author? | `decision`, `run.reviewer_model`, the separation rules below |
| What could not be established? | `unverified` |
| Was it delivered, and did it work? | The outcome and deployment records |
| What happened when it did not? | Revert, rollback, demotion and pause records |
| Which changes did a person look at? | Escalations, audits, and the agreement record |

The report MUST also give the population: every change in the period, including abandoned and escalated ones, so that a sample can be drawn from it.

Separation of duties, stated once:

- The author is the Runner. The approver is the Gate, a fixed procedure that uses no model, supported by a Reviewer from a different model family that never sees the Runner's transcript.
- The Worker cannot influence its tier, its evidence, or the config that judges it.
- No role holds another role's credential.
- A person who authorizes a source does not thereby approve any change it raises.

Whether an auditor accepts a deterministic gate as the approver in place of a second person is a question for the auditor. v0.2 does not claim it.

### Informative mapping

This table is written from memory of the two standards and has **not been checked against their text or by an auditor**. It shows where the factory's records are meant to help, not that a control is met.

| Requirement | What the factory offers |
|---|---|
| SOC 2 CC8.1: changes are authorized, designed, developed, tested, approved and implemented under control | The control record above; receipts are immutable and signed before any automatic merge |
| SOC 2 CC7: detection of and response to failures | The Watcher, delivery outcomes, automatic revert and rollback, pause |
| SOC 2 CC6: logical access, least privilege | One credential per role; none in the Sandbox |
| SOC 2 CC5 and CC4: control activities and monitoring of controls | Standing, audit sampling, agreement rate, the scoreboard |
| ISO/IEC 42001 Annex A.6: AI system life cycle, including verification, deployment, operation and monitoring, and event logs | Evidence kinds, delivery outcomes, the append-only Ledger |
| ISO/IEC 42001 Annex A.9: responsible use and human oversight of AI systems | Authorization of sources, promotion confirmed by a person, audit sampling, Tier 3, pause |
| ISO/IEC 42001 Annex A.3: roles and responsibilities | The role table and its "must never" column |
| ISO/IEC 42001 Annex A.8: information for interested parties | Receipts posted on each change, with `unverified` |

## 12. Conformance additions

Levels are cumulative and follow v0.1's three.

| ID | Level | The factory passes when |
|---|---|---|
| C4.1 | 4 Self-directed | A source with no current authorization raises nothing |
| C4.2 | 4 | Changing a source's config entry lapses its authorization |
| C4.3 | 4 | Text in a trigger's log or message does not appear in the work order's intent, and cannot change its scope or budget |
| C4.4 | 4 | A source whose scope includes a protected path is refused |
| C4.5 | 4 | Work that needs a protected path produces a proposal, not a work order |
| C4.6 | 4 | A source at its limit raises nothing |
| C4.7 | 4 | A revert of a self-raised change stops its source |
| C4.8 | 4 | A follow-up to a follow-up produces a proposal |
| C4.9 | 4 | A self-raised change is given the same tier and bar as the same change from a person |
| C5.1 | 5 Delivered | A failed deployment containing one factory-merged change is rolled back, the change reverted, and standing removed |
| C5.2 | 5 | A signal with no data never yields a `held` outcome |
| C5.3 | 5 | A rolled-back deployment containing several changes marks each `suspect` and removes no standing by itself |
| C5.4 | 5 | A change no environment received does not count toward promotion |
| C5.5 | 5 | A Tier 2 change merges only with Tier 2 standing, a holdout check, and a current rollback drill in every environment it delivers to |
| C5.6 | 5 | A Tier 3 change is never merged by the factory, whatever its origin |
| C5.7 | 5 | While paused, the factory raises no work and merges nothing, and the Watcher still rolls back |
| C5.8 | 5 | Two demotions within one watch window pause the factory |
| C5.9 | 5 | The change-control report for a period lists every change in it, with origin, authorization, author, evidence, decision and outcome |

## 13. Known weaknesses and open questions

- **Dependency updates do not fit yet.** A dependency update edits the package manifest and lockfile, which v0.1 requires to be `protected` because they define what the checks run. So every dependency update is Tier 3, and v0.2 defines no source for them. Relaxing `protected` for lockfiles would open a supply-chain path into the checks. Undecided.
- **A source is a standing grant.** One authorization covers many changes. The limits, the lapse on config change and the stop on revert bound it, but a badly scoped source does more harm than one badly written work order.
- **Signals can be wrong both ways.** A quiet signal passes a broken change; a noisy one rolls back a good one and costs standing. Choosing signals is left to the repository.
- **Attribution is narrowed, not solved.** `suspect` is an honest "do not know". Repositories that cannot deploy one change at a time cannot earn Tier 2.
- **A package cannot be unshipped.** A rollback of a published version does not reach those who already installed it.
- **The factory proposing changes to itself.** Section 5 rate-limits it and keeps a person on every such change. Whether it should be allowed at all is a judgment this proposal makes one way.
- **Self-raised work can be induced.** Someone who can make a check fail can make the factory spend. The limits bound the cost; they do not remove the lever.
- **The change-control mapping is unverified**, as section 11 says.
- **Tier 2 thresholds are judgment calls** until there is data: 100 held, 0.97 agreement, a 0.20 audit rate.
- **Still not covered:** changes spanning several repositories, and monorepo ownership.

## 14. Build order

Each step is usable on its own and lands with its conformance tests.

1. Earned mode run for real at Tiers 0 and 1 on a live repository. This is v0.1 work that v0.2 depends on.
2. Sources, authorizations and proposals (sections 4 and 5; C4.1 to C4.9), starting with `check_failed`.
3. The Delivery interface, deployment records and delivery outcomes, in shadow: recorded, and not yet affecting standing (sections 6 and 7; C5.1 to C5.4).
4. Standing on delivery outcomes, pause, and the change-control report (sections 9 to 11; C5.7 to C5.9).
5. Tier 2 (section 8; C5.5 and C5.6), last, and only once step 4 has produced history.

## Annex: this repository

Informative. What "production" means for OAFactory itself, as decided by its maintainer on 2026-12-09: the published packages, the command line they install, and the user interface.

| Environment | Kind | Delivers | Signals to start with |
|---|---|---|---|
| `packages` | package | `oafactory` and `oafactory-mcp` on npm, which carry the CLI, the dashboard and the MCP server | The published version installs into an empty directory; `oafactory --version` and `oafactory demo` succeed from the installed package; the MCP server lists its tools |

The documentation site (`apps/web`, hosted on Vercel) is not an environment. It is where the docs are published, not part of the product, so no deployment of it earns or removes standing.

The decision core, the config, CI and instruction files stay Tier 3 here. The factory may open proposals about them as issues, and may not raise work against them.
