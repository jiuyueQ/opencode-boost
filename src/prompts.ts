import { formatCriticModelLabel, resolveProfileRules } from "./config.ts";
import type { BoostConfig, BoostState, GateCheckResult } from "./types.ts";

export function buildPhaseInstructions(state: BoostState, config: BoostConfig): string {
  const rules = resolveProfileRules(config, state.profile);
  const lines: string[] = [
    `[opencode-boost ACTIVE] session=${state.sessionId} profile=${state.profile} phase=${state.phase} enforcement=${config.enforcement}`,
    `Goal: ${state.goal}`,
    "",
  ];

  switch (state.phase) {
    case "explore":
      lines.push(
        "Current Phase: 1/5 EXPLORE (Deep Investigation)",
        "- Inspect the relevant codebase, constraints, risks, and existing patterns before designing.",
        "- Do NOT edit production source files yet; record findings with `boost_record_explore`.",
        "- When exploration is complete, call `boost_advance` to move to `plan`.",
      );
      break;
    case "plan":
      lines.push(
        "Current Phase: 2/5 PLAN (Strategic Planning)",
        "- Produce a concrete architecture/implementation plan and explicit verifiable acceptance criteria.",
        "- Save the plan with `boost_record_plan` before advancing.",
        "- When ready for adversarial review, call `boost_advance` to move to `review`.",
      );
      break;
    case "review":
      lines.push(
        "Current Phase: 3/5 REVIEW (Multi-Perspective Critical Review)",
        `- Critically challenge the plan from at least ${rules.minReviewPerspectives} distinct perspectives (suggested: ${config.reviewPerspectives.join(", ")}).`,
        config.criticEnabled
          ? `- Prefer calling \`boost_run_critic_review\` first to run independent adversarial critic reviews (model: ${formatCriticModelLabel(config.criticModel)}). Fall back to \`boost_record_review\` if independent review is unavailable.`
          : "- Record each perspective via `boost_record_review` (status: pass | concern | blocker).",
        "- Resolve every `blocker` with `boost_resolve_review` (or rollback to `plan` with `boost_rollback`) before advancing to `execute`.",
      );
      break;
    case "execute":
      lines.push(
        "Current Phase: 4/5 EXECUTE (Controlled Implementation)",
        "- Implement the approved plan cleanly in small, testable increments.",
        "- Summarize completed changes and touched areas via `boost_record_execution`.",
        "- Call `boost_advance` to enter `verify` once implementation is ready for verification.",
      );
      break;
    case "verify":
      lines.push(
        "Current Phase: 5/5 VERIFY (Rigorous Verification Gate)",
        "- Run real checks (tests, typecheck, lint, build) and record each result via `boost_record_verification`.",
        rules.requireAutomatedVerification
          ? "- Strict mode requires at least one PASSED automated check (test/typecheck/lint/build) and zero unresolved failures."
          : "- Requires at least one PASSED verification check and zero unresolved failures.",
        "- Only call `boost_complete` after all verification checks pass. Never claim verification you did not run.",
      );
      break;
  }

  return lines.join("\n");
}

export function formatStatusReport(
  state: BoostState | null,
  config: BoostConfig,
  gateCheck?: GateCheckResult,
): string {
  if (!state) {
    return [
      "Boost Mode: IDLE",
      `Default profile: ${config.defaultProfile} | Enforcement: ${config.enforcement}`,
      "Run `/boost <goal>` (or `/boost --strict <goal>`) to start a Boost session.",
    ].join("\n");
  }

  const rules = resolveProfileRules(config, state.profile);
  const openBlockers = state.reviews.filter((r) => r.status === "blocker" && !r.resolved);
  const independentCount = state.reviews.filter((r) => r.source === "independent-critic").length;
  const distinctPerspectives = new Set(state.reviews.map((r) => r.perspective.toLowerCase()));
  const activeVerifications = state.verifications.filter((v) => !v.superseded);
  const passedCount = activeVerifications.filter((v) => v.status === "passed").length;
  const failedCount = activeVerifications.filter((v) => v.status === "failed").length;

  const lines: string[] = [
    `Boost Mode: ${state.status.toUpperCase()} (${state.profile})`,
    `Session: ${state.sessionId}`,
    `Goal: ${state.goal}`,
    `Phase: ${state.phase} | Enforcement: ${config.enforcement} | Critic: ${config.criticEnabled ? formatCriticModelLabel(config.criticModel) : "disabled"}`,
    `Explore notes: ${state.artifacts.exploreNotes.length}`,
    `Plan recorded: ${state.artifacts.planSummary.length > 0 ? "yes" : "no"} (criteria: ${state.artifacts.acceptanceCriteria.length})`,
    `Reviews: ${distinctPerspectives.size}/${rules.minReviewPerspectives} perspectives (independent: ${independentCount}) | Open blockers: ${openBlockers.length}`,
    `Execution summary: ${state.artifacts.executionSummary.length > 0 ? "yes" : "no"}`,
    `Verifications (active): ${passedCount} passed, ${failedCount} failed`,
  ];

  if (gateCheck && !gateCheck.allowed && gateCheck.missing.length > 0) {
    lines.push("", "Pending gate requirements:");
    for (const item of gateCheck.missing) {
      lines.push(`- ${item}`);
    }
  }

  return lines.join("\n");
}
