import { randomUUID } from "node:crypto";
import { resolveProfileRules } from "./config.ts";
import { matchesAllowedWritePath, sanitizeText } from "./sanitize.ts";
import { loadBoostState, saveBoostState } from "./storage.ts";
import {
  BOOST_PHASES,
  BOOST_SCHEMA_VERSION,
  type AuditEvent,
  type BoostActionResult,
  type BoostConfig,
  type BoostPhase,
  type BoostProfile,
  type BoostState,
  type GateCheckResult,
  type ReviewEntry,
  type ReviewSource,
  type ReviewStatus,
  type StorageAdapter,
  type VerificationEntry,
  type VerificationKind,
  type VerificationStatus,
  type WriteGateDecision,
} from "./types.ts";

const AUTOMATED_VERIFICATION_KINDS = new Set<VerificationKind>([
  "test",
  "typecheck",
  "lint",
  "build",
]);

const WRITE_TOOLS = new Set<string>([
  "write",
  "edit",
  "multiedit",
  "patch",
  "apply_patch",
  "write_file",
  "edit_file",
  "create_file",
]);

const PRE_EXECUTE_PHASES = new Set<BoostPhase>(["explore", "plan", "review"]);

export interface BoostEngineOptions {
  config: BoostConfig;
  storage: StorageAdapter;
  workspaceRoot?: string;
  now?: () => Date;
  onStateChange?: (state: BoostState | null) => Promise<void> | void;
}

export class BoostEngine {
  readonly config: BoostConfig;
  private readonly storage: StorageAdapter;
  private readonly workspaceRoot?: string;
  private readonly now: () => Date;
  private readonly onStateChange?: (state: BoostState | null) => Promise<void> | void;

  constructor(options: BoostEngineOptions) {
    this.config = options.config;
    this.storage = options.storage;
    this.workspaceRoot = options.workspaceRoot;
    this.now = options.now ?? (() => new Date());
    this.onStateChange = options.onStateChange;
  }

  async getState(): Promise<{ state: BoostState | null; recoveredWarning?: string }> {
    const loaded = await loadBoostState(this.storage, this.config.storageKey);
    if (loaded.corrupted) {
      return {
        state: null,
        recoveredWarning: `${loaded.reason ?? "Corrupted state detected."} Run \`/boost reset\` or start a new \`/boost <goal>\` session to recover cleanly.`,
      };
    }
    return { state: loaded.state };
  }

  async start(goal: string, profile?: BoostProfile): Promise<BoostActionResult> {
    const cleanGoal = sanitizeText(goal, this.config.maxSummaryLength);
    if (cleanGoal.length === 0) {
      return {
        ok: false,
        code: "INVALID_INPUT",
        message: "Cannot start Boost mode without a non-empty goal.",
        nextSteps: ["Provide a clear task goal, e.g. `/boost Redesign auth token refresh`."],
        state: (await this.getState()).state,
      };
    }

    const { state: existing, recoveredWarning } = await this.getState();
    if (existing && existing.status === "active") {
      return {
        ok: false,
        code: "ALREADY_ACTIVE",
        message: `A Boost session is already active (${existing.sessionId}, phase: ${existing.phase}, goal: "${existing.goal}").`,
        nextSteps: [
          "Continue the current session, or run `/boost cancel` / `/boost reset` before starting a new one.",
        ],
        state: existing,
      };
    }

    const chosenProfile = profile ?? this.config.defaultProfile;
    const timestamp = this.isoNow();
    const history: AuditEvent[] = [];
    if (recoveredWarning) {
      history.push({
        timestamp,
        type: "storage_recovered",
        phase: "explore",
        detail: recoveredWarning,
      });
    }
    history.push({
      timestamp,
      type: "started",
      phase: "explore",
      detail: `Started ${chosenProfile} Boost session: ${cleanGoal}`,
    });

    const nextState: BoostState = {
      schemaVersion: BOOST_SCHEMA_VERSION,
      status: "active",
      sessionId: `boost-${randomUUID().slice(0, 8)}`,
      goal: cleanGoal,
      profile: chosenProfile,
      phase: "explore",
      startedAt: timestamp,
      updatedAt: timestamp,
      artifacts: {
        exploreNotes: [],
        planSummary: "",
        acceptanceCriteria: [],
        executionSummary: "",
        touchedAreas: [],
      },
      reviews: [],
      verifications: [],
      history,
    };

    await this.persist(nextState);
    return {
      ok: true,
      message: `Boost session ${nextState.sessionId} started in phase "explore" (profile: ${chosenProfile}).`,
      nextSteps: [
        "Investigate the codebase and constraints.",
        "Call `boost_record_explore` with your findings, then `boost_advance` to move to `plan`.",
      ],
      state: nextState,
    };
  }

  async recordExplore(note: string): Promise<BoostActionResult> {
    const active = await this.requireActive();
    if (!active.ok) return active.result;
    const state = active.state;

    if (state.phase !== "explore") {
      return this.wrongPhase(state, ["explore"]);
    }

    const cleanNote = sanitizeText(note, this.config.maxSummaryLength);
    if (cleanNote.length === 0) {
      return this.invalidInput(state, "Explore note must be non-empty.");
    }

    state.artifacts.exploreNotes.push(cleanNote);
    this.touch(state, "artifact_recorded", `Recorded exploration note #${state.artifacts.exploreNotes.length}.`);
    await this.persist(state);

    return {
      ok: true,
      message: `Recorded exploration note #${state.artifacts.exploreNotes.length}.`,
      nextSteps: ["Record additional findings if needed, or call `boost_advance` to move to `plan`."],
      state,
    };
  }

  async recordPlan(
    planSummary: string,
    acceptanceCriteria: string[],
  ): Promise<BoostActionResult> {
    const active = await this.requireActive();
    if (!active.ok) return active.result;
    const state = active.state;

    if (state.phase !== "plan") {
      return this.wrongPhase(state, ["plan"]);
    }

    const cleanPlan = sanitizeText(planSummary, this.config.maxSummaryLength);
    if (cleanPlan.length === 0) {
      return this.invalidInput(state, "Plan summary must be non-empty.");
    }

    const cleanCriteria = acceptanceCriteria
      .map((item) => sanitizeText(item, 400))
      .filter((item) => item.length > 0);
    if (cleanCriteria.length === 0) {
      return this.invalidInput(state, "At least one non-empty acceptance criterion is required.");
    }

    state.artifacts.planSummary = cleanPlan;
    state.artifacts.acceptanceCriteria = cleanCriteria;
    this.touch(
      state,
      "artifact_recorded",
      `Recorded plan with ${cleanCriteria.length} acceptance criteria.`,
    );
    await this.persist(state);

    return {
      ok: true,
      message: `Plan saved with ${cleanCriteria.length} acceptance criteria.`,
      nextSteps: ["Call `boost_advance` to enter `review` for multi-perspective critique."],
      state,
    };
  }

  async recordReview(
    perspective: string,
    status: ReviewStatus,
    summary: string,
    meta?: {
      source?: ReviewSource;
      criticModel?: string;
      recommendations?: string[];
    },
  ): Promise<BoostActionResult<ReviewEntry>> {
    const active = await this.requireActive();
    if (!active.ok) return active.result;
    const state = active.state;

    if (state.phase !== "review") {
      return this.wrongPhase(state, ["review"]);
    }

    const cleanPerspective = sanitizeText(perspective, 80).toLowerCase();
    const cleanSummary = sanitizeText(summary, this.config.maxSummaryLength);
    if (cleanPerspective.length === 0 || cleanSummary.length === 0) {
      return this.invalidInput(state, "Review perspective and summary must be non-empty.");
    }

    const source: ReviewSource = meta?.source ?? "self";
    const recommendations = meta?.recommendations
      ?.map((item) => sanitizeText(item, 300))
      .filter((item) => item.length > 0);

    const entry: ReviewEntry = {
      id: `rev-${state.reviews.length + 1}`,
      perspective: cleanPerspective,
      status,
      summary: cleanSummary,
      source,
      ...(meta?.criticModel ? { criticModel: sanitizeText(meta.criticModel, 120) } : {}),
      ...(recommendations && recommendations.length > 0 ? { recommendations } : {}),
      resolved: status !== "blocker",
      recordedAt: this.isoNow(),
    };

    state.reviews.push(entry);
    this.touch(
      state,
      "review_recorded",
      `Review ${entry.id} (${cleanPerspective}, ${source}): ${status}.`,
    );
    await this.persist(state);

    const gate = this.checkPhaseExit(state);
    return {
      ok: true,
      message: `Recorded ${cleanPerspective} review (${entry.id}, ${source}) with status "${status}".`,
      nextSteps: gate.allowed
        ? ["Review gate satisfied. Call `boost_advance` to enter `execute`."]
        : gate.missing,
      state,
      data: entry,
    };
  }

  async resolveReview(reviewId: string, resolution: string): Promise<BoostActionResult<ReviewEntry>> {
    const active = await this.requireActive();
    if (!active.ok) return active.result;
    const state = active.state;

    const cleanResolution = sanitizeText(resolution, this.config.maxSummaryLength);
    if (cleanResolution.length === 0) {
      return this.invalidInput(state, "Resolution note must be non-empty.");
    }

    const target = state.reviews.find((entry) => entry.id === reviewId.trim());
    if (!target) {
      return {
        ok: false,
        code: "NOT_FOUND",
        message: `Review entry "${reviewId}" was not found.`,
        nextSteps: ["Check active review IDs with `boost_status`."],
        state,
      };
    }

    target.resolved = true;
    target.resolution = cleanResolution;
    this.touch(state, "review_resolved", `Resolved review ${target.id} (${target.perspective}).`);
    await this.persist(state);

    const gate = this.checkPhaseExit(state);
    return {
      ok: true,
      message: `Marked review ${target.id} as resolved.`,
      nextSteps: gate.allowed
        ? ["Review gate satisfied. Call `boost_advance` to enter `execute`."]
        : gate.missing,
      state,
      data: target,
    };
  }

  async recordExecution(
    summary: string,
    touchedAreas: string[] = [],
  ): Promise<BoostActionResult> {
    const active = await this.requireActive();
    if (!active.ok) return active.result;
    const state = active.state;

    if (state.phase !== "execute") {
      return this.wrongPhase(state, ["execute"]);
    }

    const cleanSummary = sanitizeText(summary, this.config.maxSummaryLength);
    if (cleanSummary.length === 0) {
      return this.invalidInput(state, "Execution summary must be non-empty.");
    }

    state.artifacts.executionSummary = cleanSummary;
    state.artifacts.touchedAreas = touchedAreas
      .map((item) => sanitizeText(item, 200))
      .filter((item) => item.length > 0);
    this.touch(state, "artifact_recorded", "Recorded execution summary.");
    await this.persist(state);

    return {
      ok: true,
      message: "Execution summary recorded.",
      nextSteps: ["Call `boost_advance` to enter `verify` and run verification checks."],
      state,
    };
  }

  async recordVerification(
    kind: VerificationKind,
    command: string,
    status: VerificationStatus,
    summary: string,
  ): Promise<BoostActionResult<VerificationEntry>> {
    const active = await this.requireActive();
    if (!active.ok) return active.result;
    const state = active.state;

    if (state.phase !== "verify") {
      return this.wrongPhase(state, ["verify"]);
    }

    const cleanCommand = sanitizeText(command, 400);
    const cleanSummary = sanitizeText(summary, this.config.maxSummaryLength);
    if (cleanCommand.length === 0 || cleanSummary.length === 0) {
      return this.invalidInput(state, "Verification command and output summary must be non-empty.");
    }

    // If a new passing check matches an earlier failed check of the same kind+command, mark older failure superseded.
    if (status === "passed") {
      for (const prev of state.verifications) {
        if (
          !prev.superseded &&
          prev.status === "failed" &&
          prev.kind === kind &&
          prev.command.toLowerCase() === cleanCommand.toLowerCase()
        ) {
          prev.superseded = true;
        }
      }
    }

    const entry: VerificationEntry = {
      id: `ver-${state.verifications.length + 1}`,
      kind,
      command: cleanCommand,
      status,
      summary: cleanSummary,
      superseded: false,
      recordedAt: this.isoNow(),
    };

    state.verifications.push(entry);
    this.touch(
      state,
      "verification_recorded",
      `Verification ${entry.id} (${kind}): ${status}.`,
    );
    await this.persist(state);

    const gate = this.checkPhaseExit(state);
    return {
      ok: true,
      message: `Recorded ${kind} verification (${entry.id}): ${status}.`,
      nextSteps: gate.allowed
        ? ["Verification gate satisfied. Call `boost_complete` to finish the Boost session."]
        : gate.missing,
      state,
      data: entry,
    };
  }

  async advance(): Promise<BoostActionResult> {
    const active = await this.requireActive();
    if (!active.ok) return active.result;
    const state = active.state;

    const currentIndex = BOOST_PHASES.indexOf(state.phase);
    if (currentIndex < 0 || currentIndex >= BOOST_PHASES.length - 1) {
      return {
        ok: false,
        code: "INVALID_TRANSITION",
        message: `Already in final phase "${state.phase}". Use \`boost_complete\` after passing verification checks.`,
        nextSteps: ["Record passing verification evidence and call `boost_complete`."],
        state,
      };
    }

    const gate = this.checkPhaseExit(state);
    if (!gate.allowed) {
      this.touch(
        state,
        "gate_blocked",
        `Blocked advancing from ${state.phase}: ${gate.missing.join("; ")}`,
      );
      await this.persist(state);
      return {
        ok: false,
        code: "GATE_BLOCKED",
        message: `Cannot advance from "${state.phase}" because exit criteria are not met.`,
        nextSteps: gate.missing,
        state,
      };
    }

    const nextPhase = BOOST_PHASES[currentIndex + 1]!;
    state.phase = nextPhase;
    this.touch(state, "phase_advanced", `Advanced phase to ${nextPhase}.`);
    await this.persist(state);

    return {
      ok: true,
      message: `Advanced Boost phase to "${nextPhase}".`,
      nextSteps: this.nextStepsForPhase(nextPhase, state.profile),
      state,
    };
  }

  async rollback(targetPhase: "plan" | "execute", reason: string): Promise<BoostActionResult> {
    const active = await this.requireActive();
    if (!active.ok) return active.result;
    const state = active.state;

    const cleanReason = sanitizeText(reason, this.config.maxSummaryLength);
    if (cleanReason.length === 0) {
      return this.invalidInput(state, "Rollback reason must be non-empty.");
    }

    const currentIndex = BOOST_PHASES.indexOf(state.phase);
    const targetIndex = BOOST_PHASES.indexOf(targetPhase);
    if (targetIndex >= currentIndex) {
      return {
        ok: false,
        code: "INVALID_TRANSITION",
        message: `Cannot rollback from "${state.phase}" to "${targetPhase}". Target must be an earlier phase.`,
        nextSteps: ["Use `boost_advance` to move forward, or rollback to an earlier phase."],
        state,
      };
    }

    // Mark active verification failures as superseded when returning to fix code/plan.
    if (state.phase === "verify") {
      for (const v of state.verifications) {
        v.superseded = true;
      }
    }

    const previousPhase = state.phase;
    state.phase = targetPhase;
    this.touch(
      state,
      "phase_rolled_back",
      `Rolled back from ${previousPhase} to ${targetPhase}: ${cleanReason}`,
    );
    await this.persist(state);

    return {
      ok: true,
      message: `Rolled back from "${previousPhase}" to "${targetPhase}".`,
      nextSteps: this.nextStepsForPhase(targetPhase, state.profile),
      state,
    };
  }

  async complete(finalSummary?: string): Promise<BoostActionResult> {
    const active = await this.requireActive();
    if (!active.ok) return active.result;
    const state = active.state;

    if (state.phase !== "verify") {
      return {
        ok: false,
        code: "GATE_BLOCKED",
        message: `Cannot complete Boost session from phase "${state.phase}". Reach "verify" and pass verification gates first.`,
        nextSteps: this.checkPhaseExit(state).missing,
        state,
      };
    }

    const gate = this.checkPhaseExit(state);
    if (!gate.allowed) {
      this.touch(
        state,
        "gate_blocked",
        `Blocked completion: ${gate.missing.join("; ")}`,
      );
      await this.persist(state);
      return {
        ok: false,
        code: "GATE_BLOCKED",
        message: "Verification gate failed; cannot complete Boost session yet.",
        nextSteps: gate.missing,
        state,
      };
    }

    const timestamp = this.isoNow();
    state.status = "completed";
    state.completedAt = timestamp;
    const note = finalSummary
      ? `Completed Boost session: ${sanitizeText(finalSummary, this.config.maxSummaryLength)}`
      : "Completed Boost session after passing all gates.";
    this.touch(state, "completed", note);
    await this.persist(state);

    return {
      ok: true,
      message: `Boost session ${state.sessionId} completed successfully.`,
      nextSteps: ["Report verified results, residual risks, and rollout notes to the user."],
      state,
    };
  }

  async cancel(reason?: string): Promise<BoostActionResult> {
    const active = await this.requireActive();
    if (!active.ok) return active.result;
    const state = active.state;

    state.status = "cancelled";
    const detail = reason
      ? `Cancelled Boost session: ${sanitizeText(reason, this.config.maxSummaryLength)}`
      : "Cancelled Boost session by user request.";
    this.touch(state, "cancelled", detail);
    await this.persist(state);

    return {
      ok: true,
      message: `Boost session ${state.sessionId} has been cancelled.`,
      nextSteps: ["You may now proceed normally or start a new session with `/boost <goal>`."],
      state,
    };
  }

  async reset(): Promise<BoostActionResult> {
    await this.persist(null);
    return {
      ok: true,
      message: "Boost state cleared.",
      nextSteps: ["Run `/boost <goal>` to start a fresh Boost session."],
      state: null,
    };
  }

  checkPhaseExit(state: BoostState): GateCheckResult {
    const missing: string[] = [];
    const rules = resolveProfileRules(this.config, state.profile);

    switch (state.phase) {
      case "explore":
        if (state.artifacts.exploreNotes.length === 0) {
          missing.push("Record at least one exploration finding via `boost_record_explore`.");
        }
        break;
      case "plan":
        if (state.artifacts.planSummary.trim().length === 0) {
          missing.push("Record a concrete plan summary via `boost_record_plan`.");
        }
        if (state.artifacts.acceptanceCriteria.length === 0) {
          missing.push("Define at least one acceptance criterion in `boost_record_plan`.");
        }
        break;
      case "review": {
        const distinctPerspectives = new Set(
          state.reviews.map((entry) => entry.perspective.toLowerCase()),
        );
        if (distinctPerspectives.size < rules.minReviewPerspectives) {
          missing.push(
            `Record reviews from at least ${rules.minReviewPerspectives} distinct perspectives (current: ${distinctPerspectives.size}).`,
          );
        }
        if (
          this.config.requireIndependentCritic &&
          !state.reviews.some((entry) => entry.source === "independent-critic")
        ) {
          missing.push(
            "Run at least one independent model critic review via `boost_run_critic_review` (or `/boost critique`).",
          );
        }
        const openBlockers = state.reviews.filter(
          (entry) => entry.status === "blocker" && !entry.resolved,
        );
        if (openBlockers.length > 0) {
          missing.push(
            `Resolve all open review blockers (${openBlockers.map((b) => b.id).join(", ")}) via \`boost_resolve_review\`.`,
          );
        }
        break;
      }
      case "execute":
        if (state.artifacts.executionSummary.trim().length === 0) {
          missing.push("Record an execution summary via `boost_record_execution`.");
        }
        break;
      case "verify": {
        const active = state.verifications.filter((v) => !v.superseded);
        const passed = active.filter((v) => v.status === "passed");
        const failed = active.filter((v) => v.status === "failed");
        if (passed.length === 0) {
          missing.push("Record at least one PASSED verification check via `boost_record_verification`.");
        }
        if (
          rules.requireAutomatedVerification &&
          !passed.some((v) => AUTOMATED_VERIFICATION_KINDS.has(v.kind))
        ) {
          missing.push(
            "Strict mode requires at least one PASSED automated check (test, typecheck, lint, or build).",
          );
        }
        if (failed.length > 0) {
          missing.push(
            `Resolve failed verification checks (${failed.map((f) => `${f.id}:${f.kind}`).join(", ")}) or rollback to fix.`,
          );
        }
        break;
      }
    }

    return { allowed: missing.length === 0, missing };
  }

  async evaluateWriteGate(toolName: string, filePath?: string): Promise<WriteGateDecision> {
    if (this.config.enforcement === "off" || !this.config.blockWritesBeforeExecute) {
      return { allowed: true, action: "allow" };
    }

    const normalizedTool = toolName.trim().toLowerCase();
    if (!WRITE_TOOLS.has(normalizedTool)) {
      return { allowed: true, action: "allow" };
    }

    const { state } = await this.getState();
    if (!state || state.status !== "active" || !PRE_EXECUTE_PHASES.has(state.phase)) {
      return { allowed: true, action: "allow" };
    }

    if (
      filePath &&
      matchesAllowedWritePath(filePath, this.config.allowedWritePatterns, this.workspaceRoot)
    ) {
      return { allowed: true, action: "allow" };
    }

    const targetLabel = filePath ? `"${filePath}"` : "workspace files";
    const reason =
      `[opencode-boost] Write tool "${toolName}" on ${targetLabel} is gated during phase "${state.phase}". ` +
      `Complete exploration, planning, and multi-perspective review (advance to "execute") before modifying source files, ` +
      `or run \`/boost cancel\` to leave Boost mode.`;

    if (this.config.enforcement === "warn") {
      this.touch(state, "gate_warned", reason);
      await this.persist(state);
      return { allowed: true, action: "warn", reason };
    }

    this.touch(state, "gate_blocked", reason);
    await this.persist(state);
    return { allowed: false, action: "block", reason };
  }

  private async requireActive(): Promise<
    { ok: true; state: BoostState } | { ok: false; result: BoostActionResult<never> }
  > {
    const { state, recoveredWarning } = await this.getState();
    if (!state || state.status !== "active") {
      return {
        ok: false,
        result: {
          ok: false,
          code: recoveredWarning ? "STORAGE_CORRUPTED" : "NO_ACTIVE_SESSION",
          message:
            recoveredWarning ??
            "No active Boost session. Start one with `/boost <goal>` or `boost_start`.",
          nextSteps: ["Run `/boost <goal>` to start a Boost session."],
          state: null,
        },
      };
    }
    return { ok: true, state };
  }

  private wrongPhase(state: BoostState, expected: BoostPhase[]): BoostActionResult<never> {
    return {
      ok: false,
      code: "WRONG_PHASE",
      message: `Action requires phase ${expected.map((p) => `"${p}"`).join(" or ")}, but current phase is "${state.phase}".`,
      nextSteps: this.nextStepsForPhase(state.phase, state.profile),
      state,
    };
  }

  private invalidInput(state: BoostState, message: string): BoostActionResult<never> {
    return {
      ok: false,
      code: "INVALID_INPUT",
      message,
      nextSteps: ["Provide valid non-empty arguments and retry."],
      state,
    };
  }

  private nextStepsForPhase(phase: BoostPhase, profile: BoostProfile): string[] {
    const rules = resolveProfileRules(this.config, profile);
    switch (phase) {
      case "explore":
        return ["Call `boost_record_explore` with codebase findings, then `boost_advance`."];
      case "plan":
        return ["Call `boost_record_plan` with plan summary and acceptance criteria, then `boost_advance`."];
      case "review":
        return [
          `Call \`boost_record_review\` for at least ${rules.minReviewPerspectives} perspectives, resolve blockers, then \`boost_advance\`.`,
        ];
      case "execute":
        return ["Implement the plan, call `boost_record_execution`, then `boost_advance`."];
      case "verify":
        return ["Run real checks, record each via `boost_record_verification`, then call `boost_complete`."];
    }
  }

  private touch(state: BoostState, type: AuditEvent["type"], detail: string): void {
    const timestamp = this.isoNow();
    state.updatedAt = timestamp;
    state.history.push({ timestamp, type, phase: state.phase, detail });
    // Keep audit log bounded to prevent unbounded growth in long sessions.
    if (state.history.length > 200) {
      state.history = state.history.slice(-200);
    }
  }

  private async persist(state: BoostState | null): Promise<void> {
    await saveBoostState(this.storage, this.config.storageKey, state);
    if (this.onStateChange) {
      await this.onStateChange(state);
    }
  }

  private isoNow(): string {
    return this.now().toISOString();
  }
}
