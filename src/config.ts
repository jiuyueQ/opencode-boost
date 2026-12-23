import type {
  BoostConfig,
  BoostConfigInput,
  BoostProfile,
  CriticModelRef,
  EnforcementMode,
} from "./types.ts";

export const DEFAULT_REVIEW_PERSPECTIVES: readonly string[] = [
  "architecture",
  "edge-cases",
  "security",
  "maintainability",
];

export const DEFAULT_ALLOWED_WRITE_PATTERNS: readonly string[] = [
  "docs/**",
  "*.md",
  ".opencode/**",
];

export const PROFILE_PRESETS: Record<
  BoostProfile,
  Pick<
    BoostConfig,
    "minReviewPerspectives" | "requireAutomatedVerification" | "blockWritesBeforeExecute"
  >
> = {
  standard: {
    minReviewPerspectives: 2,
    requireAutomatedVerification: false,
    blockWritesBeforeExecute: true,
  },
  strict: {
    minReviewPerspectives: 3,
    requireAutomatedVerification: true,
    blockWritesBeforeExecute: true,
  },
};

export const DEFAULT_BOOST_CONFIG: BoostConfig = {
  defaultProfile: "standard",
  enforcement: "block",
  blockWritesBeforeExecute: true,
  minReviewPerspectives: 2,
  reviewPerspectives: [...DEFAULT_REVIEW_PERSPECTIVES],
  allowedWritePatterns: [...DEFAULT_ALLOWED_WRITE_PATTERNS],
  requireAutomatedVerification: false,
  criticEnabled: true,
  criticTimeoutMs: 45_000,
  criticMaxConcurrency: 3,
  requireIndependentCritic: false,
  maxSummaryLength: 2000,
  storageKey: "opencode-boost.state.v1",
  instructionKey: "opencode-boost.active-phase",
};

const VALID_PROFILES = new Set<BoostProfile>(["standard", "strict"]);
const VALID_ENFORCEMENTS = new Set<EnforcementMode>(["block", "warn", "off"]);

export class ConfigValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigValidationError";
  }
}

export function normalizeBoostConfig(raw?: unknown): BoostConfig {
  if (raw === undefined || raw === null) {
    return cloneDefaultConfig();
  }

  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new ConfigValidationError("Plugin options must be a plain object.");
  }

  const input = raw as BoostConfigInput;

  const defaultProfile = input.defaultProfile ?? DEFAULT_BOOST_CONFIG.defaultProfile;
  if (!VALID_PROFILES.has(defaultProfile)) {
    throw new ConfigValidationError(
      `Invalid defaultProfile "${String(defaultProfile)}". Expected "standard" or "strict".`,
    );
  }

  const enforcement = input.enforcement ?? DEFAULT_BOOST_CONFIG.enforcement;
  if (!VALID_ENFORCEMENTS.has(enforcement)) {
    throw new ConfigValidationError(
      `Invalid enforcement "${String(enforcement)}". Expected "block", "warn", or "off".`,
    );
  }

  const preset = PROFILE_PRESETS[defaultProfile];

  const blockWritesBeforeExecute =
    input.blockWritesBeforeExecute ?? preset.blockWritesBeforeExecute;
  if (typeof blockWritesBeforeExecute !== "boolean") {
    throw new ConfigValidationError("blockWritesBeforeExecute must be a boolean.");
  }

  const minReviewPerspectives =
    input.minReviewPerspectives ?? preset.minReviewPerspectives;
  if (
    typeof minReviewPerspectives !== "number" ||
    !Number.isInteger(minReviewPerspectives) ||
    minReviewPerspectives < 1 ||
    minReviewPerspectives > 10
  ) {
    throw new ConfigValidationError(
      "minReviewPerspectives must be an integer between 1 and 10.",
    );
  }

  const reviewPerspectives = normalizeStringList(
    input.reviewPerspectives,
    DEFAULT_BOOST_CONFIG.reviewPerspectives,
    "reviewPerspectives",
  );
  if (reviewPerspectives.length === 0) {
    throw new ConfigValidationError("reviewPerspectives must contain at least one entry.");
  }

  const allowedWritePatterns = normalizeStringList(
    input.allowedWritePatterns,
    DEFAULT_BOOST_CONFIG.allowedWritePatterns,
    "allowedWritePatterns",
  );

  const requireAutomatedVerification =
    input.requireAutomatedVerification ?? preset.requireAutomatedVerification;
  if (typeof requireAutomatedVerification !== "boolean") {
    throw new ConfigValidationError("requireAutomatedVerification must be a boolean.");
  }

  const criticEnabled = input.criticEnabled ?? DEFAULT_BOOST_CONFIG.criticEnabled;
  if (typeof criticEnabled !== "boolean") {
    throw new ConfigValidationError("criticEnabled must be a boolean.");
  }

  const criticModel = normalizeCriticModel(input.criticModel);

  const criticTimeoutMs = input.criticTimeoutMs ?? DEFAULT_BOOST_CONFIG.criticTimeoutMs;
  if (
    typeof criticTimeoutMs !== "number" ||
    !Number.isInteger(criticTimeoutMs) ||
    criticTimeoutMs < 1000 ||
    criticTimeoutMs > 300_000
  ) {
    throw new ConfigValidationError(
      "criticTimeoutMs must be an integer between 1000 and 300000.",
    );
  }

  const criticMaxConcurrency =
    input.criticMaxConcurrency ?? DEFAULT_BOOST_CONFIG.criticMaxConcurrency;
  if (
    typeof criticMaxConcurrency !== "number" ||
    !Number.isInteger(criticMaxConcurrency) ||
    criticMaxConcurrency < 1 ||
    criticMaxConcurrency > 6
  ) {
    throw new ConfigValidationError(
      "criticMaxConcurrency must be an integer between 1 and 6.",
    );
  }

  const requireIndependentCritic =
    input.requireIndependentCritic ?? DEFAULT_BOOST_CONFIG.requireIndependentCritic;
  if (typeof requireIndependentCritic !== "boolean") {
    throw new ConfigValidationError("requireIndependentCritic must be a boolean.");
  }

  const maxSummaryLength = input.maxSummaryLength ?? DEFAULT_BOOST_CONFIG.maxSummaryLength;
  if (
    typeof maxSummaryLength !== "number" ||
    !Number.isInteger(maxSummaryLength) ||
    maxSummaryLength < 100 ||
    maxSummaryLength > 20000
  ) {
    throw new ConfigValidationError(
      "maxSummaryLength must be an integer between 100 and 20000.",
    );
  }

  const storageKey = normalizeNonEmptyKey(
    input.storageKey,
    DEFAULT_BOOST_CONFIG.storageKey,
    "storageKey",
  );
  const instructionKey = normalizeNonEmptyKey(
    input.instructionKey,
    DEFAULT_BOOST_CONFIG.instructionKey,
    "instructionKey",
  );

  return {
    defaultProfile,
    enforcement,
    blockWritesBeforeExecute,
    minReviewPerspectives,
    reviewPerspectives,
    allowedWritePatterns,
    requireAutomatedVerification,
    criticEnabled,
    ...(criticModel ? { criticModel } : {}),
    criticTimeoutMs,
    criticMaxConcurrency,
    requireIndependentCritic,
    maxSummaryLength,
    storageKey,
    instructionKey,
  };
}

export function normalizeCriticModel(value: unknown): CriticModelRef | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (typeof value === "string") {
    const trimmed = value.trim();
    const slashIndex = trimmed.indexOf("/");
    if (slashIndex <= 0 || slashIndex === trimmed.length - 1) {
      throw new ConfigValidationError(
        `Invalid criticModel "${value}". Expected "providerID/modelID" or "providerID/modelID:variant".`,
      );
    }
    const providerID = trimmed.slice(0, slashIndex).trim();
    const rest = trimmed.slice(slashIndex + 1).trim();
    const colonIndex = rest.lastIndexOf(":");
    if (colonIndex === 0 || colonIndex === rest.length - 1) {
      throw new ConfigValidationError(
        `Invalid criticModel "${value}". Expected non-empty modelID and variant.`,
      );
    }
    if (colonIndex > 0) {
      return {
        providerID,
        id: rest.slice(0, colonIndex).trim(),
        variant: rest.slice(colonIndex + 1).trim(),
      };
    }
    return { providerID, id: rest };
  }

  if (typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const providerID = typeof obj.providerID === "string" ? obj.providerID.trim() : "";
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    const variant =
      obj.variant === undefined
        ? undefined
        : typeof obj.variant === "string" && obj.variant.trim().length > 0
          ? obj.variant.trim()
          : null;
    if (!providerID || !id || variant === null) {
      throw new ConfigValidationError(
        "criticModel object must provide non-empty string fields `providerID` and `id` (and optional non-empty `variant`).",
      );
    }
    return variant ? { providerID, id, variant } : { providerID, id };
  }

  throw new ConfigValidationError(
    'criticModel must be a string ("providerID/modelID[:variant]") or { providerID, id, variant? }.',
  );
}

export function formatCriticModelLabel(model?: CriticModelRef): string {
  if (!model) {
    return "host-default";
  }
  return model.variant
    ? `${model.providerID}/${model.id}:${model.variant}`
    : `${model.providerID}/${model.id}`;
}

export function resolveProfileRules(
  config: BoostConfig,
  profile: BoostProfile,
): Pick<BoostConfig, "minReviewPerspectives" | "requireAutomatedVerification"> {
  const preset = PROFILE_PRESETS[profile];
  if (profile === config.defaultProfile) {
    return {
      minReviewPerspectives: config.minReviewPerspectives,
      requireAutomatedVerification: config.requireAutomatedVerification,
    };
  }
  return {
    minReviewPerspectives: preset.minReviewPerspectives,
    requireAutomatedVerification: preset.requireAutomatedVerification,
  };
}

function cloneDefaultConfig(): BoostConfig {
  return {
    ...DEFAULT_BOOST_CONFIG,
    reviewPerspectives: [...DEFAULT_BOOST_CONFIG.reviewPerspectives],
    allowedWritePatterns: [...DEFAULT_BOOST_CONFIG.allowedWritePatterns],
  };
}

function normalizeStringList(
  value: unknown,
  fallback: readonly string[],
  fieldName: string,
): string[] {
  if (value === undefined) {
    return [...fallback];
  }
  if (!Array.isArray(value)) {
    throw new ConfigValidationError(`${fieldName} must be an array of strings.`);
  }
  const normalized: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.trim().length === 0) {
      throw new ConfigValidationError(`${fieldName} must contain only non-empty strings.`);
    }
    normalized.push(item.trim());
  }
  return normalized;
}

const VALID_INSTRUCTION_KEY = /^[a-z0-9][a-z0-9._-]*$/;

function normalizeNonEmptyKey(
  value: unknown,
  fallback: string,
  fieldName: string,
): string {
  if (value === undefined) {
    return fallback;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ConfigValidationError(`${fieldName} must be a non-empty string.`);
  }
  const trimmed = value.trim();
  if (fieldName === "instructionKey" && !VALID_INSTRUCTION_KEY.test(trimmed)) {
    throw new ConfigValidationError(
      `Invalid instructionKey "${trimmed}". Must match ^[a-z0-9][a-z0-9._-]*$.`,
    );
  }
  return trimmed;
}
