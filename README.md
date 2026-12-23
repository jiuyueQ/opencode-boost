# opencode-boost

[![npm version](https://img.shields.io/npm/v/opencode-boost.svg)](https://www.npmjs.com/package/opencode-boost)
[![CI](https://github.com/jiuyueQ/opencode-boost/actions/workflows/ci.yml/badge.svg)](https://github.com/jiuyueQ/opencode-boost/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

Structured **deep thinking**, **strategic planning**, **multi-perspective critical review**, and **rigorous verification gates** (`/boost`) for [OpenCode](https://opencode.ai) V2 (`@opencode/plugin`).

[中文文档](./README.zh-CN.md) · [Specification & Architecture](./docs/SPEC.md) · [Publishing & Ecosystem PR Guide](./docs/ECOSYSTEM_PR_GUIDE.md)

---

## Why `opencode-boost`?

OpenCode already has community plugins for multi-agent swarms and DAG workflows, but complex engineering tasks often fail for a simpler reason: jumping straight into editing code without thorough investigation, adversarial design critique, or real verification.

`opencode-boost` adds a deterministic **5-phase state machine**, **write-gate lifecycle hooks**, and **compaction-safe session instructions** directly into OpenCode V2:

```text
explore ──▶ plan ──▶ review (multi-perspective) ──▶ execute ──▶ verify ──▶ completed
                        ▲                              │           │
                        └────────── controlled rollback ───────────┘
```

### Key Features

- **5-Phase State Machine (`explore → plan → review → execute → verify`)**: Enforces explicit exit criteria at every transition and supports audited rollbacks (`plan` or `execute`).
- **Pre-Execute Write Gate Hook**: Blocks source file modifications (`write` / `edit` / `patch`) before entering `execute`, while allowing reads and allowlisted documentation paths (`docs/**`, `*.md`, `.opencode/**`).
- **Multi-Perspective Independent Critic Review**: Runs parallel, stateless adversarial model critiques via OpenCode's `experimental.generate.text` across distinct lenses (`architecture`, `edge-cases`, `security`, `maintainability`), with optional dedicated `criticModel` routing (e.g. `"anthropic/claude-opus-4-6:high"`), bounded concurrency, per-call timeout, and graceful fallback if any call fails. Blocks advancing until all `blocker` findings are resolved.
- **Verification Gate & Secret Redaction**: Requires passing verification evidence before `boost_complete`, supersedes old failures once re-run passes, and automatically redacts API keys / Bearer tokens / private keys from stored summaries.
- **Per-Session Isolation & Compaction-Safe Instructions**: State is scoped per OpenCode `sessionID` via `ctx.storage` and synced into `ctx.session.instructions.entry`, surviving context compaction without colliding across concurrent sessions.
- **Emergency Kill-Switch**: Supports `enforcement: "block" | "warn" | "off"` via `opencode.jsonc`.

---

## Installation

Add `opencode-boost` to your `opencode.jsonc` (or install via `opencode plugin add opencode-boost` once published to npm):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "opencode-boost",
      "options": {
        "defaultProfile": "standard",
        "enforcement": "block",
        "blockWritesBeforeExecute": true,
        "minReviewPerspectives": 2,
        "criticEnabled": true,
        "criticModel": "anthropic/claude-opus-4-6:high",
        "requireIndependentCritic": false
      }
    }
  ]
}
```

### Local Development / Loading Directly

You can also point `opencode.jsonc` to a local checkout after building:

```bash
npm install
npm run build
```

```jsonc
{
  "plugins": [
    {
      "package": "/absolute/path/to/opencode-boost",
      "options": {
        "defaultProfile": "strict"
      }
    }
  ]
}
```

---

## Commands

| Command | Description |
| :--- | :--- |
| `/boost <goal>` | Start a Boost session using `defaultProfile` (`standard` by default) |
| `/boost --strict <goal>` | Start in `strict` mode (`>=3` review perspectives + automated verification required) |
| `/boost --standard <goal>` | Start in `standard` mode (`>=2` review perspectives) |
| `/boost status` | Display active phase, artifacts, blockers, and pending gate checks (does not wake the model) |
| `/boost critique [lenses]` | Run parallel independent critic reviews in `review` phase (e.g. `/boost critique security,edge-cases`) |
| `/boost advance` | Advance to the next phase when exit criteria are met |
| `/boost rollback <plan\|execute> <reason>` | Roll back to an earlier phase with an audit log entry |
| `/boost complete [summary]` | Complete the session after passing all verification gates |
| `/boost cancel [reason]` | Cancel the active Boost session and lift gates |
| `/boost reset` | Clear stored Boost state (recovery) |

---

## Registered Tools

When loaded, `opencode-boost` registers 13 structured tools for the agent:

- `boost_start`, `boost_status`, `boost_advance`, `boost_rollback`, `boost_complete`, `boost_cancel`
- `boost_record_explore`, `boost_record_plan`
- `boost_run_critic_review`, `boost_record_review`, `boost_resolve_review`
- `boost_record_execution`, `boost_record_verification`

---

## Configuration Options

| Option | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `defaultProfile` | `"standard" \| "strict"` | `"standard"` | Default strictness preset |
| `enforcement` | `"block" \| "warn" \| "off"` | `"block"` | Behavior of write-gate hooks (`"off"` acts as an instant kill-switch) |
| `blockWritesBeforeExecute` | `boolean` | `true` | Block source writes during `explore`, `plan`, and `review` |
| `minReviewPerspectives` | `number` (`1..10`) | `2` (`3` in `strict`) | Minimum distinct review lenses required |
| `reviewPerspectives` | `string[]` | `["architecture", "edge-cases", "security", "maintainability"]` | Suggested review lenses |
| `allowedWritePatterns` | `string[]` | `["docs/**", "*.md", ".opencode/**"]` | Paths exempt from pre-execute write blocking |
| `requireAutomatedVerification` | `boolean` | `false` (`true` in `strict`) | Require at least one passed `test`/`typecheck`/`lint`/`build` check |
| `criticEnabled` | `boolean` | `true` | Enable independent multi-perspective critic calls via `experimental.generate.text` |
| `criticModel` | `string \| { providerID, id, variant? }` | `undefined` (host default) | Optional dedicated model for critic review (e.g. `"anthropic/claude-opus-4-6:high"`) |
| `criticTimeoutMs` | `number` (`1000..300000`) | `45000` | Per-perspective timeout in milliseconds |
| `criticMaxConcurrency` | `number` (`1..6`) | `3` | Maximum concurrent critic calls |
| `requireIndependentCritic` | `boolean` | `false` | Require at least one independent critic review before leaving `review` |
| `maxSummaryLength` | `number` (`100..20000`) | `2000` | Truncation limit for stored notes and command output summaries |

---

## Development & Verification

```bash
npm install
npm run typecheck
npm test
npm run build
npm pack --dry-run
```

## License

[MIT](./LICENSE)
