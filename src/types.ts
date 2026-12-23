export const BOOST_SCHEMA_VERSION = 1 as const;

export const BOOST_PHASES = [
  "explore",
  "plan",
  "review",
  "execute",
  "verify",
] as const;

export type BoostPhase = (typeof BOOST_PHASES)[number];

export type BoostStatus = "idle" | "active" | "completed" | "cancelled";

export type BoostProfile = "standard" | "strict";

export type EnforcementMode = "block" | "warn" | "off";

export type ReviewStatus = "pass" | "concern" | "blocker";

export type ReviewSource = "self" | "independent-critic";

export interface CriticModelRef {
  readonly providerID: string;
  readonly id: string;
  readonly variant?: string;
}

export type VerificationKind = "test" | "typecheck" | "lint" | "build" | "manual";

export type VerificationStatus = "passed" | "failed" | "skipped";

export type BoostErrorCode =
  | "INVALID_INPUT"
  | "ALREADY_ACTIVE"
  | "NO_ACTIVE_SESSION"
  | "WRONG_PHASE"
  | "GATE_BLOCKED"
  | "NOT_FOUND"
  | "INVALID_TRANSITION"
  | "STORAGE_CORRUPTED";

export interface BoostConfig {
  /** Default profile used when /boost is started without an explicit profile. */
  defaultProfile: BoostProfile;
  /** Gate enforcement behavior: block (throw), warn (log & allow), off (disabled). */
  enforcement: EnforcementMode;
  /** Block source file edits before reaching the `execute` phase. */
  blockWritesBeforeExecute: boolean;
  /** Minimum distinct review perspectives required before exiting `review`. */
  minReviewPerspectives: number;
  /** Suggested review perspectives shown to the model during `review`. */
  reviewPerspectives: string[];
  /** Glob-like path prefixes/patterns always allowed for writes (e.g. docs/, *.md). */
  allowedWritePatterns: string[];
  /** Require at least one automated (non-manual) passed verification in `strict` mode. */
  requireAutomatedVerification: boolean;
  /** Enable independent multi-perspective critic reviews via OpenCode generate.text. */
  criticEnabled: boolean;
  /** Optional dedicated model reference for independent critic reviews. */
  criticModel?: CriticModelRef;
  /** Per-perspective timeout in milliseconds for independent critic calls. */
  criticTimeoutMs: number;
  /** Maximum concurrent independent critic calls. */
  criticMaxConcurrency: number;
  /** Require at least one review entry produced by an independent critic before exiting `review`. */
  requireIndependentCritic: boolean;
  /** Maximum characters kept for stored note/summary/output fields. */
  maxSummaryLength: number;
  /** Storage key used inside OpenCode plugin storage. */
  storageKey: string;
  /** Instruction key used for OpenCode keyed session instructions. */
  instructionKey: string;
}

export interface BoostConfigInput {
  defaultProfile?: BoostProfile;
  enforcement?: EnforcementMode;
  blockWritesBeforeExecute?: boolean;
  minReviewPerspectives?: number;
  reviewPerspectives?: string[];
  allowedWritePatterns?: string[];
  requireAutomatedVerification?: boolean;
  criticEnabled?: boolean;
  /** Accepts either `{ providerID, id, variant? }` or `"providerID/modelID[:variant]"`. */
  criticModel?: CriticModelRef | string;
  criticTimeoutMs?: number;
  criticMaxConcurrency?: number;
  requireIndependentCritic?: boolean;
  maxSummaryLength?: number;
  storageKey?: string;
  instructionKey?: string;
}

export interface BoostArtifacts {
  exploreNotes: string[];
  planSummary: string;
  acceptanceCriteria: string[];
  executionSummary: string;
  touchedAreas: string[];
}

export interface ReviewEntry {
  id: string;
  perspective: string;
  status: ReviewStatus;
  summary: string;
  source?: ReviewSource;
  criticModel?: string;
  recommendations?: string[];
  resolved: boolean;
  resolution?: string;
  recordedAt: string;
}

export interface VerificationEntry {
  id: string;
  kind: VerificationKind;
  command: string;
  status: VerificationStatus;
  summary: string;
  superseded: boolean;
  recordedAt: string;
}

export interface AuditEvent {
  timestamp: string;
  type:
    | "started"
    | "artifact_recorded"
    | "review_recorded"
    | "review_resolved"
    | "verification_recorded"
    | "phase_advanced"
    | "phase_rolled_back"
    | "gate_blocked"
    | "gate_warned"
    | "completed"
    | "cancelled"
    | "reset"
    | "storage_recovered";
  phase: BoostPhase;
  detail: string;
}

export interface BoostState {
  schemaVersion: typeof BOOST_SCHEMA_VERSION;
  status: BoostStatus;
  sessionId: string;
  goal: string;
  profile: BoostProfile;
  phase: BoostPhase;
  startedAt: string;
  updatedAt: string;
  completedAt?: string;
  artifacts: BoostArtifacts;
  reviews: ReviewEntry[];
  verifications: VerificationEntry[];
  history: AuditEvent[];
}

export interface GateCheckResult {
  allowed: boolean;
  missing: string[];
}

export interface WriteGateDecision {
  allowed: boolean;
  action: "allow" | "warn" | "block";
  reason?: string;
}

export interface BoostActionResult<T = undefined> {
  ok: boolean;
  code?: BoostErrorCode;
  message: string;
  nextSteps: string[];
  state: BoostState | null;
  data?: T;
}

export interface StorageAdapter {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  delete?(key: string): Promise<void>;
}
