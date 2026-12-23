import type { Plugin } from "@opencode/plugin";
import { formatActionResult } from "./commands.ts";
import {
  formatCriticBatchReport,
  runIndependentCriticReview,
  type TextGenerator,
} from "./critic.ts";
import type { BoostEngine } from "./engine.ts";
import { formatStatusReport } from "./prompts.ts";
import type {
  BoostProfile,
  ReviewStatus,
  VerificationKind,
  VerificationStatus,
} from "./types.ts";

type ToolAddArg = Parameters<Parameters<Plugin.Context["tool"]["transform"]>[0]>[0] extends {
  add: (tool: infer T) => void;
}
  ? T
  : never;

type ToolContext = Parameters<ToolAddArg["execute"]>[1];
type ToolResult = Awaited<ReturnType<ToolAddArg["execute"]>>;

export interface BoostToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly input: Record<string, unknown>;
  readonly execute: (input: unknown, context: ToolContext) => Promise<ToolResult>;
}

export interface BoostToolsOptions {
  getGenerator?: (sessionID: string) => TextGenerator | undefined;
}

export function createBoostTools(
  getEngine: (sessionID: string) => BoostEngine,
  options?: BoostToolsOptions,
): BoostToolDefinition[] {
  return [
    {
      name: "boost_start",
      description:
        "Start a structured Boost session (explore -> plan -> review -> execute -> verify) for a complex task.",
      input: {
        type: "object",
        properties: {
          goal: {
            type: "string",
            description: "Clear objective for the Boost session.",
          },
          profile: {
            type: "string",
            enum: ["standard", "strict"],
            description: "Optional profile override (standard or strict).",
          },
        },
        required: ["goal"],
        additionalProperties: false,
      },
      async execute(raw, context) {
        const args = asRecord(raw);
        const goal = asString(args.goal);
        const profile = asProfile(args.profile);
        const engine = getEngine(context.sessionID);
        const result = await engine.start(goal, profile);
        return {
          content: formatActionResult(result),
          metadata: { ok: result.ok, phase: result.state?.phase ?? null },
        };
      },
    },
    {
      name: "boost_status",
      description:
        "Inspect the active Boost session phase, recorded artifacts, review blockers, verification results, and remaining gate requirements.",
      input: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      async execute(_raw, context) {
        const engine = getEngine(context.sessionID);
        const { state, recoveredWarning } = await engine.getState();
        const gate = state && state.status === "active" ? engine.checkPhaseExit(state) : undefined;
        const report = formatStatusReport(state, engine.config, gate);
        return {
          content: recoveredWarning ? `Warning: ${recoveredWarning}\n\n${report}` : report,
          metadata: { status: state?.status ?? "idle", phase: state?.phase ?? null },
        };
      },
    },
    {
      name: "boost_record_explore",
      description:
        "Record an exploration finding (relevant files, constraints, architecture, risks) during the `explore` phase.",
      input: {
        type: "object",
        properties: {
          note: {
            type: "string",
            description: "Concrete codebase or problem-space finding.",
          },
        },
        required: ["note"],
        additionalProperties: false,
      },
      async execute(raw, context) {
        const args = asRecord(raw);
        const engine = getEngine(context.sessionID);
        const result = await engine.recordExplore(asString(args.note));
        return {
          content: formatActionResult(result),
          metadata: { ok: result.ok },
        };
      },
    },
    {
      name: "boost_record_plan",
      description:
        "Record the implementation plan summary and explicit verifiable acceptance criteria during the `plan` phase.",
      input: {
        type: "object",
        properties: {
          planSummary: {
            type: "string",
            description: "Concrete technical plan and module boundaries.",
          },
          acceptanceCriteria: {
            type: "array",
            items: { type: "string" },
            minItems: 1,
            description: "Verifiable acceptance criteria for the task.",
          },
        },
        required: ["planSummary", "acceptanceCriteria"],
        additionalProperties: false,
      },
      async execute(raw, context) {
        const args = asRecord(raw);
        const engine = getEngine(context.sessionID);
        const result = await engine.recordPlan(
          asString(args.planSummary),
          asStringArray(args.acceptanceCriteria),
        );
        return {
          content: formatActionResult(result),
          metadata: { ok: result.ok },
        };
      },
    },
    {
      name: "boost_run_critic_review",
      description:
        "Run independent, stateless adversarial critic reviews in parallel across multiple perspectives (using configured criticModel or host default) during the `review` phase and automatically record findings.",
      input: {
        type: "object",
        properties: {
          perspectives: {
            type: "array",
            items: { type: "string" },
            description:
              "Optional list of review lenses (defaults to configured perspectives not yet independently reviewed).",
          },
          focus: {
            type: "string",
            description: "Optional extra concern or high-risk area to emphasize during critique.",
          },
        },
        additionalProperties: false,
      },
      async execute(raw, context) {
        const args = asRecord(raw);
        const perspectives = asStringArray(args.perspectives);
        const focus = typeof args.focus === "string" ? args.focus : undefined;
        const engine = getEngine(context.sessionID);
        const result = await runIndependentCriticReview(
          engine,
          options?.getGenerator?.(context.sessionID),
          {
            perspectives: perspectives.length > 0 ? perspectives : undefined,
            focus,
          },
        );
        return {
          content: formatCriticBatchReport(result),
          metadata: {
            ok: result.ok,
            modelUsed: result.modelUsed,
            succeededCount: result.succeeded.length,
            failedCount: result.failed.length,
          },
        };
      },
    },
    {
      name: "boost_record_review",
      description:
        "Record a critical review perspective (e.g. architecture, edge-cases, security, maintainability) during the `review` phase.",
      input: {
        type: "object",
        properties: {
          perspective: {
            type: "string",
            description: "Review lens name (e.g. architecture, edge-cases, security, performance).",
          },
          status: {
            type: "string",
            enum: ["pass", "concern", "blocker"],
            description: "Review outcome. Any `blocker` must be resolved before advancing to execute.",
          },
          summary: {
            type: "string",
            description: "Specific risks, findings, or verification of the design from this lens.",
          },
        },
        required: ["perspective", "status", "summary"],
        additionalProperties: false,
      },
      async execute(raw, context) {
        const args = asRecord(raw);
        const engine = getEngine(context.sessionID);
        const result = await engine.recordReview(
          asString(args.perspective),
          asReviewStatus(args.status),
          asString(args.summary),
        );
        return {
          content: formatActionResult(result),
          metadata: { ok: result.ok, reviewId: result.data?.id ?? null },
        };
      },
    },
    {
      name: "boost_resolve_review",
      description: "Resolve a previously recorded review blocker by ID with an explanation of how it was addressed.",
      input: {
        type: "object",
        properties: {
          reviewId: {
            type: "string",
            description: "Review ID (e.g. rev-1).",
          },
          resolution: {
            type: "string",
            description: "Concrete design or plan change that resolved the blocker.",
          },
        },
        required: ["reviewId", "resolution"],
        additionalProperties: false,
      },
      async execute(raw, context) {
        const args = asRecord(raw);
        const engine = getEngine(context.sessionID);
        const result = await engine.resolveReview(
          asString(args.reviewId),
          asString(args.resolution),
        );
        return {
          content: formatActionResult(result),
          metadata: { ok: result.ok },
        };
      },
    },
    {
      name: "boost_record_execution",
      description: "Record the summary of implemented changes and touched areas during the `execute` phase.",
      input: {
        type: "object",
        properties: {
          summary: {
            type: "string",
            description: "Summary of what was implemented.",
          },
          touchedAreas: {
            type: "array",
            items: { type: "string" },
            description: "Key files or modules modified.",
          },
        },
        required: ["summary"],
        additionalProperties: false,
      },
      async execute(raw, context) {
        const args = asRecord(raw);
        const engine = getEngine(context.sessionID);
        const result = await engine.recordExecution(
          asString(args.summary),
          asStringArray(args.touchedAreas),
        );
        return {
          content: formatActionResult(result),
          metadata: { ok: result.ok },
        };
      },
    },
    {
      name: "boost_record_verification",
      description:
        "Record an actual verification run (test, typecheck, lint, build, manual) with command and sanitized output summary during `verify`.",
      input: {
        type: "object",
        properties: {
          kind: {
            type: "string",
            enum: ["test", "typecheck", "lint", "build", "manual"],
            description: "Verification category.",
          },
          command: {
            type: "string",
            description: "Exact command executed (or manual check description).",
          },
          status: {
            type: "string",
            enum: ["passed", "failed", "skipped"],
            description: "Actual outcome of the check.",
          },
          summary: {
            type: "string",
            description: "Key evidence / pass counts / error excerpt (secrets are automatically redacted).",
          },
        },
        required: ["kind", "command", "status", "summary"],
        additionalProperties: false,
      },
      async execute(raw, context) {
        const args = asRecord(raw);
        const engine = getEngine(context.sessionID);
        const result = await engine.recordVerification(
          asVerificationKind(args.kind),
          asString(args.command),
          asVerificationStatus(args.status),
          asString(args.summary),
        );
        return {
          content: formatActionResult(result),
          metadata: { ok: result.ok, verificationId: result.data?.id ?? null },
        };
      },
    },
    {
      name: "boost_advance",
      description:
        "Advance the active Boost session to the next phase once all exit criteria for the current phase are satisfied.",
      input: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      async execute(_raw, context) {
        const engine = getEngine(context.sessionID);
        const result = await engine.advance();
        return {
          content: formatActionResult(result),
          metadata: { ok: result.ok, phase: result.state?.phase ?? null },
        };
      },
    },
    {
      name: "boost_rollback",
      description:
        "Roll back an active Boost session to an earlier phase (`plan` or `execute`) when review or verification reveals a flaw.",
      input: {
        type: "object",
        properties: {
          targetPhase: {
            type: "string",
            enum: ["plan", "execute"],
            description: "Earlier phase to return to.",
          },
          reason: {
            type: "string",
            description: "Why the rollback is needed.",
          },
        },
        required: ["targetPhase", "reason"],
        additionalProperties: false,
      },
      async execute(raw, context) {
        const args = asRecord(raw);
        const target = args.targetPhase === "execute" ? "execute" : "plan";
        const engine = getEngine(context.sessionID);
        const result = await engine.rollback(target, asString(args.reason));
        return {
          content: formatActionResult(result),
          metadata: { ok: result.ok, phase: result.state?.phase ?? null },
        };
      },
    },
    {
      name: "boost_complete",
      description:
        "Complete the active Boost session once in `verify` phase with all verification gates satisfied.",
      input: {
        type: "object",
        properties: {
          finalSummary: {
            type: "string",
            description: "Optional final delivery summary.",
          },
        },
        additionalProperties: false,
      },
      async execute(raw, context) {
        const args = asRecord(raw);
        const summary = typeof args.finalSummary === "string" ? args.finalSummary : undefined;
        const engine = getEngine(context.sessionID);
        const result = await engine.complete(summary);
        return {
          content: formatActionResult(result),
          metadata: { ok: result.ok, status: result.state?.status ?? null },
        };
      },
    },
    {
      name: "boost_cancel",
      description: "Cancel the active Boost session and lift all phase gates.",
      input: {
        type: "object",
        properties: {
          reason: {
            type: "string",
            description: "Optional reason for cancelling.",
          },
        },
        additionalProperties: false,
      },
      async execute(raw, context) {
        const args = asRecord(raw);
        const reason = typeof args.reason === "string" ? args.reason : undefined;
        const engine = getEngine(context.sessionID);
        const result = await engine.cancel(reason);
        return {
          content: formatActionResult(result),
          metadata: { ok: result.ok, status: result.state?.status ?? null },
        };
      },
    },
  ];
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string");
}

function asProfile(value: unknown): BoostProfile | undefined {
  if (value === "standard" || value === "strict") {
    return value;
  }
  return undefined;
}

function asReviewStatus(value: unknown): ReviewStatus {
  if (value === "pass" || value === "concern" || value === "blocker") {
    return value;
  }
  return "concern";
}

function asVerificationKind(value: unknown): VerificationKind {
  if (
    value === "test" ||
    value === "typecheck" ||
    value === "lint" ||
    value === "build" ||
    value === "manual"
  ) {
    return value;
  }
  return "manual";
}

function asVerificationStatus(value: unknown): VerificationStatus {
  if (value === "passed" || value === "failed" || value === "skipped") {
    return value;
  }
  return "failed";
}
