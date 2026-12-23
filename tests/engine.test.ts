import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { ConfigValidationError, normalizeBoostConfig } from "../src/config.ts";
import { BoostEngine } from "../src/engine.ts";
import { JsonFileStorageAdapter, MemoryStorageAdapter } from "../src/storage.ts";

function createTestEngine(overrides?: Parameters<typeof normalizeBoostConfig>[0]) {
  const storage = new MemoryStorageAdapter();
  const config = normalizeBoostConfig(overrides);
  const engine = new BoostEngine({
    config,
    storage,
    workspaceRoot: "D:/work/demo",
  });
  return { engine, storage, config };
}

describe("Config normalization (FR-006)", () => {
  it("applies sensible defaults and profile presets", () => {
    const standard = normalizeBoostConfig();
    assert.equal(standard.defaultProfile, "standard");
    assert.equal(standard.enforcement, "block");
    assert.equal(standard.minReviewPerspectives, 2);
    assert.equal(standard.requireAutomatedVerification, false);

    const strict = normalizeBoostConfig({ defaultProfile: "strict" });
    assert.equal(strict.minReviewPerspectives, 3);
    assert.equal(strict.requireAutomatedVerification, true);
  });

  it("rejects invalid config values explicitly", () => {
    assert.throws(
      () => normalizeBoostConfig({ enforcement: "invalid" as never }),
      ConfigValidationError,
    );
    assert.throws(
      () => normalizeBoostConfig({ minReviewPerspectives: 0 }),
      ConfigValidationError,
    );
    assert.throws(
      () => normalizeBoostConfig({ maxSummaryLength: 50 }),
      ConfigValidationError,
    );
    assert.throws(
      () => normalizeBoostConfig({ instructionKey: "bad:colon:key" }),
      ConfigValidationError,
    );
  });
});

describe("BoostEngine lifecycle & gates (AC-001 ~ AC-004)", () => {
  it("runs a complete 5-phase lifecycle and enforces every exit gate", async () => {
    const { engine } = createTestEngine();

    // AC-001-2: Reject empty goal
    const emptyStart = await engine.start("   ");
    assert.equal(emptyStart.ok, false);
    assert.equal(emptyStart.code, "INVALID_INPUT");

    // AC-001-1: Start cleanly
    const started = await engine.start("Harden OAuth token refresh flow");
    assert.equal(started.ok, true);
    assert.equal(started.state?.phase, "explore");
    assert.equal(started.state?.status, "active");

    // AC-001-2: Reject duplicate start while active
    const dup = await engine.start("Another task");
    assert.equal(dup.ok, false);
    assert.equal(dup.code, "ALREADY_ACTIVE");

    // Explore gate: cannot advance without exploration notes
    const blockedExplore = await engine.advance();
    assert.equal(blockedExplore.ok, false);
    assert.equal(blockedExplore.code, "GATE_BLOCKED");

    assert.equal((await engine.recordExplore("Token rotation lacks idempotency lock.")).ok, true);
    assert.equal((await engine.advance()).state?.phase, "plan");

    // AC-002-1: Plan gate blocks without plan summary & criteria
    const blockedPlan = await engine.advance();
    assert.equal(blockedPlan.ok, false);
    assert.equal(blockedPlan.code, "GATE_BLOCKED");

    assert.equal(
      (
        await engine.recordPlan("Add single-flight mutex and grace window for refresh tokens.", [
          "Concurrent refresh calls reuse one upstream request",
          "Revoked refresh token fails closed with 401",
        ])
      ).ok,
      true,
    );
    assert.equal((await engine.advance()).state?.phase, "review");

    // AC-003-1: Review gate blocks with insufficient perspectives or unresolved blocker
    const rev1 = await engine.recordReview(
      "security",
      "blocker",
      "Need constant-time token comparison and rotation audit log.",
    );
    assert.equal(rev1.ok, true);
    const rev2 = await engine.recordReview(
      "edge-cases",
      "pass",
      "Clock skew handled via 15s grace window.",
    );
    assert.equal(rev2.ok, true);

    const blockedReview = await engine.advance();
    assert.equal(blockedReview.ok, false);
    assert.equal(blockedReview.code, "GATE_BLOCKED");

    const resolved = await engine.resolveReview(
      rev1.data!.id,
      "Added crypto.timingSafeEqual and structured audit event.",
    );
    assert.equal(resolved.ok, true);
    assert.equal((await engine.advance()).state?.phase, "execute");

    // Execute gate
    assert.equal((await engine.advance()).code, "GATE_BLOCKED");
    assert.equal(
      (
        await engine.recordExecution("Implemented single-flight mutex and timing-safe check.", [
          "src/auth/refresh.ts",
          "tests/auth.test.ts",
        ])
      ).ok,
      true,
    );
    assert.equal((await engine.advance()).state?.phase, "verify");

    // AC-004-1: Verification redaction & failure blocking
    const failedVer = await engine.recordVerification(
      "test",
      "npm test",
      "failed",
      "Failed with token Bearer eyJhbGciOiJIUzI1NiJ9.secretpayload123 and key sk-proj-1234567890abcdef1234",
    );
    assert.equal(failedVer.ok, true);
    assert.ok(!failedVer.data!.summary.includes("secretpayload123"));
    assert.ok(!failedVer.data!.summary.includes("sk-proj-1234567890"));
    assert.ok(failedVer.data!.summary.includes("[REDACTED]"));

    const blockedComplete = await engine.complete();
    assert.equal(blockedComplete.ok, false);
    assert.equal(blockedComplete.code, "GATE_BLOCKED");

    // Re-running the same command and passing supersedes the previous failure
    const passedVer = await engine.recordVerification(
      "test",
      "npm test",
      "passed",
      "24/24 tests passed",
    );
    assert.equal(passedVer.ok, true);

    const completed = await engine.complete("All OAuth refresh tests pass.");
    assert.equal(completed.ok, true);
    assert.equal(completed.state?.status, "completed");
    assert.ok(completed.state?.completedAt);
  });

  it("enforces strict mode requirements (3 perspectives + automated verification)", async () => {
    const { engine } = createTestEngine();
    await engine.start("Database migration engine", "strict");
    await engine.recordExplore("Current migrations lack checksum validation.");
    await engine.advance();
    await engine.recordPlan("Add SHA-256 checksum tracking table.", ["Checksum mismatch aborts run"]);
    await engine.advance();

    await engine.recordReview("architecture", "pass", "Clean schema boundary.");
    await engine.recordReview("security", "pass", "No SQL injection surface.");
    // Still only 2 perspectives; strict requires 3
    assert.equal((await engine.advance()).code, "GATE_BLOCKED");

    await engine.recordReview("edge-cases", "pass", "Partial failure rolls back transaction.");
    assert.equal((await engine.advance()).state?.phase, "execute");

    await engine.recordExecution("Implemented checksum table and transactional runner.");
    await engine.advance();

    // Manual-only verification is rejected in strict mode
    await engine.recordVerification("manual", "manual smoke check", "passed", "Looked good");
    assert.equal((await engine.complete()).code, "GATE_BLOCKED");

    await engine.recordVerification("typecheck", "npm run typecheck", "passed", "0 errors");
    assert.equal((await engine.complete()).ok, true);
  });

  it("supports controlled rollback from verify to plan and preserves audit trail (AC-002-2)", async () => {
    const { engine } = createTestEngine();
    await engine.start("Cache invalidation redesign");
    await engine.recordExplore("Observed stale reads under concurrent updates.");
    await engine.advance();
    await engine.recordPlan("Use versioned keys.", ["Zero stale reads"]);
    await engine.advance();
    await engine.recordReview("architecture", "pass", "Sound.");
    await engine.recordReview("edge-cases", "pass", "TTL handled.");
    await engine.advance();
    await engine.recordExecution("Added versioned keys.");
    await engine.advance();
    await engine.recordVerification("test", "npm test", "failed", "Race condition reproduced.");

    const rolled = await engine.rollback("plan", "Need fencing token in write path");
    assert.equal(rolled.ok, true);
    assert.equal(rolled.state?.phase, "plan");
    assert.ok(rolled.state?.history.some((e) => e.type === "phase_rolled_back"));
    assert.ok(rolled.state?.verifications.every((v) => v.superseded));
  });

  it("recovers safely from corrupted storage without crashing (AC-006-1)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "opencode-boost-test-"));
    try {
      const file = join(dir, "state.json");
      await writeFile(file, "{ invalid json", "utf8");
      const storage = new JsonFileStorageAdapter(file);
      const engine = new BoostEngine({
        config: normalizeBoostConfig(),
        storage,
      });

      const status = await engine.getState();
      assert.equal(status.state, null);
      assert.ok(status.recoveredWarning);

      const resetRes = await engine.reset();
      assert.equal(resetRes.ok, true);

      const started = await engine.start("Fresh task after recovery");
      assert.equal(started.ok, true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
