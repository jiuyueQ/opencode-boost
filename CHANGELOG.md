# Changelog

All notable changes to `opencode-boost` will be documented in this file.

## [0.2.0] - 2026-12-23

### Added
- Independent multi-perspective adversarial critic review engine (`src/critic.ts`) backed by OpenCode V2 `ctx.experimental.generate.text`.
- New tool `boost_run_critic_review` and slash command `/boost critique [lenses]` (alias `/boost review`) with bounded concurrency, per-perspective timeout protection, strict JSON extraction, secret redaction, and graceful partial-failure degradation.
- Dedicated critic model routing (`criticModel` supporting `"providerID/modelID[:variant]"` or `{ providerID, id, variant? }`), `criticEnabled`, `criticTimeoutMs`, `criticMaxConcurrency`, and `requireIndependentCritic` gate option.
- Review provenance tracking (`source: "self" | "independent-critic"`, `criticModel`, `recommendations`) in stored review entries and status reports.

## [0.1.0] - 2026-12-23

### Added
- OpenCode V2 (`@opencode/plugin`) plugin entry (`Plugin.define`) with clean `dispose()` lifecycle support.
- `/boost` command with `--strict` / `--standard`, `status`, `advance`, `rollback`, `complete`, `cancel`, and `reset`.
- 5-phase deterministic state machine (`explore -> plan -> review -> execute -> verify`) scoped per `sessionID`.
- 12 structured Boost tools (`boost_start`, `boost_status`, `boost_record_explore`, `boost_record_plan`, `boost_record_review`, `boost_resolve_review`, `boost_record_execution`, `boost_record_verification`, `boost_advance`, `boost_rollback`, `boost_complete`, `boost_cancel`).
- Pre-execute write-gate hook (`tool.hook("execute.before")`) with `"block" | "warn" | "off"` enforcement modes and configurable path allowlist.
- Compaction-safe session instruction synchronization via `ctx.session.instructions.entry`.
- Automatic secret redaction and output truncation for stored summaries and verification outputs.
- Unit and OpenCode V2 host-contract integration test suite.
