import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  BOOST_PHASES,
  BOOST_SCHEMA_VERSION,
  type BoostPhase,
  type BoostState,
  type StorageAdapter,
} from "./types.ts";

export interface LoadStateResult {
  state: BoostState | null;
  corrupted: boolean;
  reason?: string;
}

export class MemoryStorageAdapter implements StorageAdapter {
  private readonly store = new Map<string, unknown>();

  async get(key: string): Promise<unknown> {
    return this.store.get(key);
  }

  async set(key: string, value: unknown): Promise<void> {
    this.store.set(key, structuredClone(value));
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }
}

export class JsonFileStorageAdapter implements StorageAdapter {
  private readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  async get(key: string): Promise<unknown> {
    const data = await this.readRecord();
    return data[key];
  }

  async set(key: string, value: unknown): Promise<void> {
    const data = await this.readRecord(true);
    data[key] = value;
    await this.writeRecord(data);
  }

  async delete(key: string): Promise<void> {
    const data = await this.readRecord(true);
    delete data[key];
    await this.writeRecord(data);
  }

  private async readRecord(recoverOnParseError = false): Promise<Record<string, unknown>> {
    try {
      const content = await readFile(this.filePath, "utf8");
      const parsed: unknown = JSON.parse(content);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
      return {};
    } catch (error) {
      if (isNotFoundError(error)) {
        return {};
      }
      if (recoverOnParseError && error instanceof SyntaxError) {
        return {};
      }
      throw error;
    }
  }

  private async writeRecord(record: Record<string, unknown>): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tempPath, `${JSON.stringify(record, null, 2)}\n`, "utf8");
    try {
      await rename(tempPath, this.filePath);
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}

export async function loadBoostState(
  storage: StorageAdapter,
  storageKey: string,
): Promise<LoadStateResult> {
  let raw: unknown;
  try {
    raw = await storage.get(storageKey);
  } catch (error) {
    return {
      state: null,
      corrupted: true,
      reason: `Storage read failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  if (raw === undefined || raw === null) {
    return { state: null, corrupted: false };
  }

  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return {
        state: null,
        corrupted: true,
        reason: "Stored Boost state is malformed JSON.",
      };
    }
  }

  if (!isValidBoostState(raw)) {
    return {
      state: null,
      corrupted: true,
      reason: "Stored Boost state failed schema validation.",
    };
  }

  return { state: structuredClone(raw), corrupted: false };
}

export async function saveBoostState(
  storage: StorageAdapter,
  storageKey: string,
  state: BoostState | null,
): Promise<void> {
  if (state === null) {
    if (storage.delete) {
      await storage.delete(storageKey);
    } else {
      await storage.set(storageKey, null);
    }
    return;
  }
  await storage.set(storageKey, structuredClone(state));
}

const VALID_PHASE_SET = new Set<string>(BOOST_PHASES);
const VALID_STATUS_SET = new Set<string>(["idle", "active", "completed", "cancelled"]);
const VALID_PROFILE_SET = new Set<string>(["standard", "strict"]);

export function isValidBoostState(value: unknown): value is BoostState {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  if (obj.schemaVersion !== BOOST_SCHEMA_VERSION) {
    return false;
  }
  if (typeof obj.status !== "string" || !VALID_STATUS_SET.has(obj.status)) {
    return false;
  }
  if (typeof obj.sessionId !== "string" || obj.sessionId.length === 0) {
    return false;
  }
  if (typeof obj.goal !== "string" || obj.goal.length === 0) {
    return false;
  }
  if (typeof obj.profile !== "string" || !VALID_PROFILE_SET.has(obj.profile)) {
    return false;
  }
  if (typeof obj.phase !== "string" || !VALID_PHASE_SET.has(obj.phase as BoostPhase)) {
    return false;
  }
  if (typeof obj.startedAt !== "string" || typeof obj.updatedAt !== "string") {
    return false;
  }
  if (!isValidArtifacts(obj.artifacts)) {
    return false;
  }
  if (!Array.isArray(obj.reviews) || !Array.isArray(obj.verifications) || !Array.isArray(obj.history)) {
    return false;
  }
  return true;
}

function isValidArtifacts(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const a = value as Record<string, unknown>;
  return (
    Array.isArray(a.exploreNotes) &&
    typeof a.planSummary === "string" &&
    Array.isArray(a.acceptanceCriteria) &&
    typeof a.executionSummary === "string" &&
    Array.isArray(a.touchedAreas)
  );
}

function isNotFoundError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}
