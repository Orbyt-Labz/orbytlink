// Starting points for new docs, one per common business doc. Each follows the crisp-docs skill
// (server/docs/skill.ts): bottom line first, descriptive sections, owners and dates on every
// action, risks and open questions in the open. Placeholders are in [brackets].

export type DocTemplate = { id: string; name: string; description: string; content: string };

const today = () => new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

export function docTemplates(): DocTemplate[] {
  const date = today();
  return [
    {
      id: "blank",
      name: "Blank",
      description: "An empty page.",
      content: "# Untitled\n\n",
    },
    {
      id: "one-pager",
      name: "One-pager",
      description: "Pitch an idea on one page: problem, proposal, cost and the ask.",
      content: `---
status: Draft
owner: [Name]
date: ${date}
---
# [Proposal in one line]

> [!SUMMARY]
> We should [do what] so that [outcome]. It costs [effort or money] and pays back by [when]. **Ask:** [decision needed] from [who] by [date].

## Problem
[Who has the problem, how often, and what it costs today. Use a number.]

## Proposal
[What we'd do, in three or four sentences.]

## Why now
[What changed, or what we lose by waiting.]

## Cost, impact and effort
| | Estimate |
|:--|:--|
| Effort | [people × weeks] |
| Cost | [amount] |
| Impact | [metric and expected change] |

## Risks
- [Risk]: [mitigation]

## Next step
- [ ] [Owner]: [action] by [date]
`,
    },
    {
      id: "prd",
      name: "Product requirements (PRD)",
      description: "Define what to build, for whom, and how you'll know it worked.",
      content: `---
status: Draft
owner: [Product manager]
reviewers: [Engineering lead], [Design lead]
target release: [Month year]
---
# [Feature name]

> [!SUMMARY]
> [One or two sentences: what we're building, for whom, and the result we expect.]

[[toc]]

## Problem and who has it
[The user, their job to be done, and the evidence: research, tickets, data.]

## Goals and non-goals
**Goals**
- [Measurable goal]

**Non-goals**
- [What this release won't do, and why]

## Success metrics
| Metric | Today | Target | Measured by |
|:--|--:|--:|:--|
| [Metric] | [value] | [value] | [dashboard or method] |

## Requirements
| Priority | Requirement | Notes |
|:--|:--|:--|
| Must | [The user can …] | |
| Should | [ … ] | |
| Could | [ … ] | |

## User flow
1. [The user starts from …]
2. [They …]
3. [They see …]

## Risks and open questions
> [!QUESTION] [Open question]
> Owner: [name], decide by [date].

- [Risk]: [mitigation]

## Timeline and owners
| Milestone | Owner | Date | Status |
|:--|:--|:--|:--|
| Spec approved | [name] | [date] | :badge[Not started]{gray} |
| Beta | [name] | [date] | :badge[Not started]{gray} |
| Launch | [name] | [date] | :badge[Not started]{gray} |

:::details Appendix
[Research notes, mockups, data.]
:::
`,
    },
    {
      id: "design-doc",
      name: "Design doc (RFC)",
      description: "Propose a technical design and get a decision on it.",
      content: `---
status: Proposed
author: [Name]
reviewers: [Names]
decision by: [Date]
---
# [Design: short name]

> [!SUMMARY]
> We propose [design] to [goal]. **Decision needed:** [approve / choose between options] by [date].

[[toc]]

## Context
[What exists today and why it no longer works. Keep it to what the reader needs to judge the proposal.]

## Goals and non-goals
- **Goal:** [ … ]
- **Non-goal:** [ … ]

## Proposed design
[How it works. Diagrams and tables beat paragraphs here.]

## Alternatives considered
| Option | Pros | Cons | Why not |
|:--|:--|:--|:--|
| [Option A] | | | |
| [Option B] | | | |

## Risks and trade-offs
- [Risk]: [mitigation]

## Rollout and migration
1. [Step, with how to roll back]

## Open questions
- [ ] [Question] (owner: [name])
`,
    },
    {
      id: "meeting-notes",
      name: "Meeting notes",
      description: "Record decisions and action items, not a transcript.",
      content: `---
date: ${date}
attendees: [Names]
facilitator: [Name]
---
# [Meeting name]: ${date}

**Purpose:** [Why we met, in one line.]

## Decisions
> [!DECISION] [Decision, in one sentence]
> Owner: [name]

## Action items
- [ ] [Owner]: [action] by [date]
- [ ] [Owner]: [action] by [date]

## Discussion
### [Topic]
- [Key point, who raised it]

## Open questions
- [Question] (owner: [name])

## Next meeting
[Date and what it will cover.]
`,
    },
    {
      id: "status-update",
      name: "Weekly status update",
      description: "Progress, plans and problems a reader can take in under a minute.",
      content: `---
status: On track
team: [Team]
week of: ${date}
---
# [Team] update: week of ${date}

:badge[On track]{green} [One-line summary of the week.]

## Done
- [Shipped or finished, with the result]

## Next
- [Top priority for next week]

## Risks and blockers
- [Blocker]: [what we need, from whom, by when]

## Metrics
| Metric | Last week | This week | Change |
|:--|--:|--:|--:|
| [Metric] | | | |

## Decisions needed
- [Decision] from [who] by [date]
`,
    },
    {
      id: "sop",
      name: "Standard operating procedure",
      description: "Step-by-step instructions anyone on the team can follow.",
      content: `---
status: Draft
owner: [Name]
last reviewed: ${date}
review every: 6 months
---
# How to [do the task]

**Purpose:** [What this procedure achieves.]
**Applies to:** [Who runs it and when.]

## Roles
| Role | Responsibility |
|:--|:--|
| [Role] | [What they do] |

## Before you start
- [Access, tools or information you need]

## Steps
1. [One action per step. If a condition applies, state it first.]
2. [ … ]
3. [ … ]

> [!WARNING]
> [What can go wrong at this point and how to avoid it.]

## Check it worked
- [What you should see]

## Troubleshooting
| Problem | Fix |
|:--|:--|
| [Symptom] | [What to do] |

## Change log
| Date | Change | By |
|:--|:--|:--|
| ${date} | Created | [Name] |
`,
    },
    {
      id: "policy",
      name: "Policy",
      description: "A company rule: what must happen, who it applies to, and exceptions.",
      content: `---
status: Draft
owner: [Name, role]
approved by: [Name]
effective: [Date]
next review: [Date]
---
# [Policy name]

## Purpose
[Why this policy exists, in two sentences.]

## Scope
[Who and what it covers. Who it doesn't.]

## Policy
1. [People] **must** [requirement].
2. [People] **must not** [prohibited action].
3. [People] **can** [allowed option].

## Definitions
| Term | Meaning |
|:--|:--|
| [Term] | [Definition] |

## Responsibilities
| Role | Responsible for |
|:--|:--|
| [Role] | [ … ] |

## Exceptions
[How to request one, who approves, and how it's recorded.]

## Enforcement
[What happens when the policy isn't followed.]

## Related documents
- [Link]
`,
    },
    {
      id: "postmortem",
      name: "Incident postmortem",
      description: "A blameless review: what happened, why, and what we'll change.",
      content: `---
status: Draft
severity: [SEV1–4]
incident date: [Date]
owner: [Name]
---
# Postmortem: [short description]

> [!SUMMARY]
> On [date], [what users experienced] for [duration]. The root cause was [cause]. We have [fixed / mitigated] it and are doing [N] follow-ups.

## Impact
| | |
|:--|:--|
| Users affected | [number or %] |
| Duration | [start – end, timezone] |
| Revenue or SLA impact | [ … ] |

## Timeline
| Time | Event |
|:--|:--|
| [hh:mm] | [What happened or was done] |

## Root cause and contributing factors
[Describe systems and conditions, not people.]

## What went well
- [ … ]

## What went poorly
- [ … ]

## Action items
| Action | Owner | Due | Status |
|:--|:--|:--|:--|
| [Action] | [Name] | [Date] | :badge[Open]{blue} |

## Lessons
- [ … ]
`,
    },
    {
      id: "decision-record",
      name: "Decision record",
      description: "Capture a decision, the context and the consequences.",
      content: `---
status: Proposed
deciders: [Names]
date: ${date}
---
# [Decision in a few words]

## Context
[The forces at play and why a decision is needed now.]

> [!DECISION]
> We will [decision].

## Consequences
- [What becomes easier]
- [What becomes harder, and what we'll do about it]

## Alternatives considered
| Option | Why not |
|:--|:--|
| [Option] | [Reason] |
`,
    },
    {
      id: "proposal",
      name: "Proposal",
      description: "A plan for a client or stakeholder: scope, timeline, cost and approval.",
      content: `---
status: Draft
prepared for: [Client or stakeholder]
prepared by: [Name]
date: ${date}
---
# [Proposal title]

> [!SUMMARY]
> We'll [deliver what] by [date] for [cost], so that [outcome]. **To proceed:** [approval needed] by [date].

## Background
[The situation and the problem, in the reader's terms.]

## Approach
[How we'll do it.]

## Scope and deliverables
| Deliverable | Description | Included |
|:--|:--|:--:|
| [Deliverable] | [ … ] | Yes |
| [Out of scope item] | [ … ] | No |

## Timeline
| Phase | Dates | Milestone |
|:--|:--|:--|
| [Phase] | [ … ] | [ … ] |

## Cost
| Item | Amount |
|:--|--:|
| [Item] | [ … ] |
| **Total** | **[ … ]** |

## Risks and mitigations
- [Risk]: [mitigation]

## Success criteria
- [How we'll both know it worked]

## Next steps
- [ ] [Who]: [action] by [date]
`,
    },
    {
      id: "report",
      name: "Report",
      description: "Findings and recommendations backed by data.",
      content: `---
status: Draft
author: [Name]
period: [Period covered]
---
# [Report title]

> [!SUMMARY]
> [The main finding and the recommendation, in two sentences.]

[[toc]]

## Key findings
1. [Finding, with the number that supports it]
2. [ … ]

## Data
\`\`\`chart
{"type":"bar","title":"[Metric]","x":["Q1","Q2","Q3"],"series":[{"name":"[Metric]","values":[10,14,19]}]}
\`\`\`

## Recommendations
| Recommendation | Owner | Effort | Impact |
|:--|:--|:--|:--|
| [ … ] | [ … ] | [Low / Medium / High] | [ … ] |

## Method
[Where the data came from and its limits.]
`,
    },
  ];
}

export const findTemplate = (id: unknown) => docTemplates().find((t) => t.id === id);
