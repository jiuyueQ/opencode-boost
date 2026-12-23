import { formatCriticModelLabel } from "./config.ts";
import type { BoostEngine } from "./engine.ts";
import { sanitizeText } from "./sanitize.ts";
import type {
  BoostState,
  CriticModelRef,
  GateCheckResult,
  ReviewEntry,
  ReviewStatus,
} from "./types.ts";

export interface TextGenerateInput {
  readonly prompt: string;
  readonly model?: CriticModelRef;
}

export type TextGenerator = (input: TextGenerateInput) => Promise<{ readonly text: string }>;

export interface ParsedCriticOutput {
  ok: true;
  status: ReviewStatus;
  summary: string;
  recommendations: string[];
}

export interface ParsedCriticFailure {
  ok: false;
  error: string;
}

export interface CriticFailureItem {
  perspective: string;
  error: string;
}

export interface CriticBatchResult {
  ok: boolean;
  message: string;
  modelUsed: string;
  succeeded: ReviewEntry[];
  failed: CriticFailureItem[];
  gateCheck?: GateCheckResult;
  nextSteps: string[];
}

const PERSPECTIVE_GUIDANCE: Record<string, string> = {
  architecture:
    "Evaluate module boundaries, coupling, data contracts, state transitions, backward compatibility, and failure isolation.",
  "edge-cases":
    "Hunt for boundary inputs, concurrency/race conditions, partial failures, idempotency gaps, empty states, and retry/rollback hazards.",
  security:
    "Audit input validation, auth/authz, secret/PII leakage, injection risks, path traversal, and fail-closed defaults.",
  maintainability:
    "Check clarity, testability, operational debuggability, configuration hygiene, and unnecessary complexity.",
  performance:
    "Inspect latency bottlenecks, unbounded memory/disk growth, N+1 calls, timeout bounds, and resource cleanup.",
};

export function buildCriticPrompt(
  state: BoostState,
  perspective: string,
  extraFocus?: string,
): string {
  const normalizedLens = perspective.trim().toLowerCase();
  const guidance =
    PERSPECTIVE_GUIDANCE[normalizedLens] ??
    `Critically inspect the proposed plan from the "${normalizedLens}" engineering perspective.`;

  const exploreBlock =
    state.artifacts.exploreNotes.length > 0
      ? state.artifacts.exploreNotes.map((n, i) => `${i + 1}. ${n}`).join("\n")
      : "(none)";

  const criteriaBlock =
    state.artifacts.acceptanceCriteria.length > 0
      ? state.artifacts.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`).join("\n")
      : "(none)";

  const lines = [
    `You are an independent adversarial technical reviewer evaluating a software plan from ONE lens: "${normalizedLens}".`,
    `Focus rubric: ${guidance}`,
    "",
    "Task Context:",
    `- Goal: ${state.goal}`,
    `- Profile: ${state.profile}`,
    "",
    "Exploration Findings:",
    exploreBlock,
    "",
    "Proposed Plan:",
    state.artifacts.planSummary || "(none)",
    "",
    "Acceptance Criteria:",
    criteriaBlock,
  ];

  if (extraFocus && extraFocus.trim().length > 0) {
    lines.push("", `Additional Review Focus: ${sanitizeText(extraFocus, 500)}`);
  }

  lines.push(
    "",
    "Decision Rules:",
    '- Return "blocker" ONLY for concrete, high-impact flaws (security vulnerability, data corruption/loss, broken invariant, unaddressed critical requirement).',
    '- Return "concern" for real non-blocking risks or trade-offs worth addressing.',
    '- Return "pass" if the plan is sound from this perspective.',
    "",
    "Respond with STRICT JSON ONLY (no prose outside the JSON object):",
    '{"status":"pass"|"concern"|"blocker","summary":"concise concrete assessment","recommendations":["actionable item 1"]}',
  );

  return lines.join("\n");
}

export function parseCriticResponse(
  rawText: string,
  maxSummaryLength = 2000,
): ParsedCriticOutput | ParsedCriticFailure {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "Critic model returned an empty response." };
  }

  const jsonCandidate = extractJsonObject(trimmed);
  if (!jsonCandidate) {
    return { ok: false, error: "Critic response did not contain a valid JSON object." };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonCandidate);
  } catch {
    return { ok: false, error: "Critic response contained malformed JSON." };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Critic JSON payload must be an object." };
  }

  const obj = parsed as Record<string, unknown>;
  const rawStatus = typeof obj.status === "string" ? obj.status.trim().toLowerCase() : "";
  if (rawStatus !== "pass" && rawStatus !== "concern" && rawStatus !== "blocker") {
    return {
      ok: false,
      error: `Invalid critic status "${String(obj.status)}". Expected pass, concern, or blocker.`,
    };
  }

  const rawSummary = typeof obj.summary === "string" ? obj.summary : "";
  const summary = sanitizeText(rawSummary, maxSummaryLength);
  if (summary.length === 0) {
    return { ok: false, error: "Critic response is missing a non-empty `summary`." };
  }

  const recommendations = Array.isArray(obj.recommendations)
    ? obj.recommendations
        .filter((item): item is string => typeof item === "string")
        .map((item) => sanitizeText(item, 300))
        .filter((item) => item.length > 0)
        .slice(0, 5)
    : [];

  return {
    ok: true,
    status: rawStatus,
    summary,
    recommendations,
  };
}

export async function runIndependentCriticReview(
  engine: BoostEngine,
  generator: TextGenerator | undefined,
  options?: {
    perspectives?: string[];
    focus?: string;
  },
): Promise<CriticBatchResult> {
  const modelUsed = formatCriticModelLabel(engine.config.criticModel);

  if (!engine.config.criticEnabled) {
    return {
      ok: false,
      message: "Independent critic review is disabled in configuration (`criticEnabled: false`).",
      modelUsed,
      succeeded: [],
      failed: [],
      nextSteps: ["Use `boost_record_review` manually, or enable `criticEnabled: true`."],
    };
  }

  if (!generator) {
    return {
      ok: false,
      message:
        "Host runtime does not expose `experimental.generate.text`; independent critic review is unavailable.",
      modelUsed,
      succeeded: [],
      failed: [],
      nextSteps: ["Fall back to recording multi-perspective reviews manually via `boost_record_review`."],
    };
  }

  const { state, recoveredWarning } = await engine.getState();
  if (!state || state.status !== "active") {
    return {
      ok: false,
      message:
        recoveredWarning ??
        "No active Boost session. Start one with `/boost <goal>` and reach the `review` phase first.",
      modelUsed,
      succeeded: [],
      failed: [],
      nextSteps: ["Run `/boost <goal>`, explore, record plan, then advance to `review`."],
    };
  }

  if (state.phase !== "review") {
    return {
      ok: false,
      message: `Independent critic review can only run in phase "review" (current phase: "${state.phase}").`,
      modelUsed,
      succeeded: [],
      failed: [],
      nextSteps: ["Advance to the `review` phase before running independent critic reviews."],
    };
  }

  const targetPerspectives = selectTargetPerspectives(state, engine.config.reviewPerspectives, options?.perspectives);
  if (targetPerspectives.length === 0) {
    return {
      ok: false,
      message: "No valid review perspectives specified.",
      modelUsed,
      succeeded: [],
      failed: [],
      nextSteps: ["Pass one or more perspective names, e.g. `[\"architecture\", \"security\"]`."],
    };
  }

  type PerspectiveOutcome =
    | { ok: true; perspective: string; parsed: ParsedCriticOutput }
    | { ok: false; perspective: string; error: string };

  const outcomes = await runWithConcurrency(
    targetPerspectives,
    engine.config.criticMaxConcurrency,
    async (perspective): Promise<PerspectiveOutcome> => {
      const prompt = buildCriticPrompt(state, perspective, options?.focus);
      try {
        const response = await withTimeout(
          generator({
            prompt,
            ...(engine.config.criticModel ? { model: engine.config.criticModel } : {}),
          }),
          engine.config.criticTimeoutMs,
          `Critic "${perspective}" timed out after ${engine.config.criticTimeoutMs}ms.`,
        );
        const parsed = parseCriticResponse(response?.text ?? "", engine.config.maxSummaryLength);
        if (!parsed.ok) {
          return { ok: false, perspective, error: parsed.error };
        }
        return { ok: true, perspective, parsed };
      } catch (error) {
        return {
          ok: false,
          perspective,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  );

  const succeeded: ReviewEntry[] = [];
  const failed: CriticFailureItem[] = [];

  // Record sequentially into BoostEngine to keep storage updates deterministic and race-free.
  for (const outcome of outcomes) {
    if (!outcome.ok) {
      failed.push({ perspective: outcome.perspective, error: outcome.error });
      continue;
    }
    const recorded = await engine.recordReview(
      outcome.perspective,
      outcome.parsed.status,
      outcome.parsed.summary,
      {
        source: "independent-critic",
        criticModel: modelUsed,
        recommendations: outcome.parsed.recommendations,
      },
    );
    if (recorded.ok && recorded.data) {
      succeeded.push(recorded.data);
    } else {
      failed.push({ perspective: outcome.perspective, error: recorded.message });
    }
  }

  const latest = (await engine.getState()).state;
  const gateCheck = latest ? engine.checkPhaseExit(latest) : undefined;
  const ok = succeeded.length > 0;
  const nextSteps = gateCheck?.allowed
    ? ["Review gate satisfied. Call `boost_advance` to enter `execute`."]
    : [
        ...(gateCheck?.missing ?? []),
        ...(failed.length > 0
          ? [
              `Retry failed perspectives (${failed.map((f) => f.perspective).join(", ")}) or record them via \`boost_record_review\`.`,
            ]
          : []),
      ];

  const message =
    failed.length === 0
      ? `Completed ${succeeded.length} independent critic review(s) using ${modelUsed}.`
      : succeeded.length > 0
        ? `Completed ${succeeded.length}/${targetPerspectives.length} independent critic review(s) using ${modelUsed} (${failed.length} failed; degraded gracefully).`
        : `All ${failed.length} independent critic review call(s) failed using ${modelUsed}.`;

  return {
    ok,
    message,
    modelUsed,
    succeeded,
    failed,
    gateCheck,
    nextSteps,
  };
}

export function formatCriticBatchReport(result: CriticBatchResult): string {
  const prefix = result.ok ? "OK" : "FAILED";
  const lines = [`[${prefix}] ${result.message}`];

  if (result.succeeded.length > 0) {
    lines.push("", "Independent Critic Findings:");
    for (const entry of result.succeeded) {
      lines.push(
        `- [${entry.id}] ${entry.perspective} (${entry.status.toUpperCase()}): ${entry.summary}`,
      );
      if (entry.recommendations && entry.recommendations.length > 0) {
        for (const rec of entry.recommendations) {
          lines.push(`    -> ${rec}`);
        }
      }
    }
  }

  if (result.failed.length > 0) {
    lines.push("", "Failed Perspectives (fallback required):");
    for (const item of result.failed) {
      lines.push(`- ${item.perspective}: ${item.error}`);
    }
  }

  if (result.nextSteps.length > 0) {
    lines.push("", "Next steps:");
    for (const step of result.nextSteps) {
      lines.push(`- ${step}`);
    }
  }

  return lines.join("\n");
}

function selectTargetPerspectives(
  state: BoostState,
  configured: readonly string[],
  requested?: string[],
): string[] {
  if (requested && requested.length > 0) {
    return deduplicateStrings(requested);
  }

  const alreadyIndependentlyReviewed = new Set(
    state.reviews
      .filter((r) => r.source === "independent-critic")
      .map((r) => r.perspective.toLowerCase()),
  );
  const remaining = configured.filter(
    (p) => !alreadyIndependentlyReviewed.has(p.toLowerCase()),
  );
  return deduplicateStrings(remaining.length > 0 ? remaining : [...configured]);
}

function deduplicateStrings(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const clean = item.trim().toLowerCase();
    if (clean.length > 0 && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function extractJsonObject(text: string): string | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const source = fenced?.[1]?.trim() ?? text;
  const start = source.indexOf("{");
  const end = source.lastIndexOf("}");
  if (start < 0 || end <= start) {
    return null;
  }
  return source.slice(start, end + 1);
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(timeoutMessage));
    }, timeoutMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const runner = async () => {
    while (true) {
      const current = nextIndex;
      nextIndex += 1;
      if (current >= items.length) {
        return;
      }
      results[current] = await worker(items[current]!);
    }
  };

  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: workerCount }, () => runner()));
  return results;
}
