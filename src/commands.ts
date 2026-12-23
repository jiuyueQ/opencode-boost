import {
  formatCriticBatchReport,
  runIndependentCriticReview,
  type CriticBatchResult,
  type TextGenerator,
} from "./critic.ts";
import type { BoostEngine } from "./engine.ts";
import { formatStatusReport } from "./prompts.ts";
import type { BoostActionResult, BoostProfile } from "./types.ts";

export type ParsedBoostCommand =
  | { kind: "help" }
  | { kind: "status" }
  | { kind: "critique"; perspectives?: string[] }
  | { kind: "cancel"; reason?: string }
  | { kind: "reset" }
  | { kind: "advance" }
  | { kind: "complete"; summary?: string }
  | { kind: "rollback"; target: "plan" | "execute"; reason: string }
  | { kind: "start"; goal: string; profile?: BoostProfile }
  | { kind: "error"; message: string };

export function parseBoostCommandArgs(rawArgs: string): ParsedBoostCommand {
  const trimmed = rawArgs.trim();
  if (trimmed.length === 0) {
    return { kind: "help" };
  }

  const [firstRaw, ...restParts] = splitFirstToken(trimmed);
  const first = firstRaw.toLowerCase();
  const rest = restParts.join(" ").trim();

  if (first === "help" || first === "--help" || first === "-h") {
    return { kind: "help" };
  }
  if (first === "status") {
    return { kind: "status" };
  }
  if (first === "critique" || first === "review") {
    const perspectives = rest
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    return {
      kind: "critique",
      perspectives: perspectives.length > 0 ? perspectives : undefined,
    };
  }
  if (first === "cancel" || first === "stop") {
    return { kind: "cancel", reason: rest.length > 0 ? rest : undefined };
  }
  if (first === "reset") {
    return { kind: "reset" };
  }
  if (first === "advance" || first === "next") {
    return { kind: "advance" };
  }
  if (first === "complete" || first === "finish") {
    return { kind: "complete", summary: rest.length > 0 ? rest : undefined };
  }
  if (first === "rollback") {
    const [targetRaw, ...reasonParts] = splitFirstToken(rest);
    const target = targetRaw.toLowerCase();
    const reason = reasonParts.join(" ").trim();
    if (target !== "plan" && target !== "execute") {
      return {
        kind: "error",
        message: 'Usage: `/boost rollback <plan|execute> <reason>`',
      };
    }
    if (reason.length === 0) {
      return {
        kind: "error",
        message: "Rollback requires a reason, e.g. `/boost rollback plan Found missing edge case`.",
      };
    }
    return { kind: "rollback", target, reason };
  }

  if (first === "--strict" || first === "strict") {
    if (rest.length === 0) {
      return {
        kind: "error",
        message: "Provide a goal after `--strict`, e.g. `/boost --strict Harden auth middleware`.",
      };
    }
    return { kind: "start", goal: rest, profile: "strict" };
  }

  if (first === "--standard" || first === "standard") {
    if (rest.length === 0) {
      return {
        kind: "error",
        message: "Provide a goal after `--standard`, e.g. `/boost --standard Refactor billing API`.",
      };
    }
    return { kind: "start", goal: rest, profile: "standard" };
  }

  return { kind: "start", goal: trimmed };
}

export function formatBoostHelp(): string {
  return [
    "opencode-boost — Structured Deep Thinking, Multi-Perspective Review & Verification Gate",
    "",
    "Usage:",
    "  /boost <goal>                         Start a Boost session using the default profile",
    "  /boost --strict <goal>                Start in strict mode (>=3 review perspectives + automated verification)",
    "  /boost --standard <goal>              Start in standard mode (>=2 review perspectives)",
    "  /boost status                         Show active phase, artifacts, and remaining gate checks",
    "  /boost critique [lenses]              Run independent multi-perspective critic review in `review` phase",
    "  /boost advance                        Advance to the next phase if exit criteria are met",
    "  /boost rollback <plan|execute> <why>  Roll back to an earlier phase with an audit reason",
    "  /boost complete [summary]             Complete the session after passing verify gates",
    "  /boost cancel [reason]                Cancel the active Boost session",
    "  /boost reset                          Clear stored Boost state (recovery)",
  ].join("\n");
}

export async function executeBoostCommand(
  engine: BoostEngine,
  rawArgs: string,
  generator?: TextGenerator,
): Promise<{ text: string; result?: BoostActionResult; criticResult?: CriticBatchResult }> {
  const parsed = parseBoostCommandArgs(rawArgs);

  switch (parsed.kind) {
    case "help":
      return { text: formatBoostHelp() };
    case "error":
      return { text: `Error: ${parsed.message}` };
    case "status": {
      const { state, recoveredWarning } = await engine.getState();
      const gate = state && state.status === "active" ? engine.checkPhaseExit(state) : undefined;
      const report = formatStatusReport(state, engine.config, gate);
      return {
        text: recoveredWarning ? `Warning: ${recoveredWarning}\n\n${report}` : report,
      };
    }
    case "critique": {
      const criticResult = await runIndependentCriticReview(engine, generator, {
        perspectives: parsed.perspectives,
      });
      return {
        text: formatCriticBatchReport(criticResult),
        criticResult,
      };
    }
    case "start": {
      const result = await engine.start(parsed.goal, parsed.profile);
      return { text: formatActionResult(result), result };
    }
    case "advance": {
      const result = await engine.advance();
      return { text: formatActionResult(result), result };
    }
    case "rollback": {
      const result = await engine.rollback(parsed.target, parsed.reason);
      return { text: formatActionResult(result), result };
    }
    case "complete": {
      const result = await engine.complete(parsed.summary);
      return { text: formatActionResult(result), result };
    }
    case "cancel": {
      const result = await engine.cancel(parsed.reason);
      return { text: formatActionResult(result), result };
    }
    case "reset": {
      const result = await engine.reset();
      return { text: formatActionResult(result), result };
    }
  }
}

export function formatActionResult(result: BoostActionResult<unknown>): string {
  const prefix = result.ok ? "OK" : `BLOCKED${result.code ? ` (${result.code})` : ""}`;
  const lines = [`[${prefix}] ${result.message}`];
  if (result.nextSteps.length > 0) {
    lines.push("", "Next steps:");
    for (const step of result.nextSteps) {
      lines.push(`- ${step}`);
    }
  }
  return lines.join("\n");
}

function splitFirstToken(value: string): [string, ...string[]] {
  const parts = value.trim().split(/\s+/);
  const head = parts[0] ?? "";
  return [head, ...parts.slice(1)];
}
