import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeBoostConfig } from "../src/config.ts";
import { BoostEngine } from "../src/engine.ts";
import { BoostGateError, createWriteGateHandler, extractTargetFilePath } from "../src/hooks.ts";
import { matchesAllowedWritePath, redactSecrets, sanitizeText } from "../src/sanitize.ts";
import { MemoryStorageAdapter } from "../src/storage.ts";

describe("Sanitization & path allowlist (AC-004-1, AC-005-1)", () => {
  it("redacts secrets and truncates oversized outputs safely", () => {
    const raw =
      "Authorization: Bearer abcdefghijkl1234567890 api_key=super_secret_value_123 sk-ant-abcdefghijklmnop1234";
    const redacted = redactSecrets(raw);
    assert.ok(!redacted.includes("abcdefghijkl1234567890"));
    assert.ok(!redacted.includes("super_secret_value_123"));
    assert.ok(!redacted.includes("sk-ant-abcdefghijklmnop1234"));

    const truncated = sanitizeText("a".repeat(200), 100);
    assert.equal(truncated.length <= 100, true);
    assert.ok(truncated.endsWith("... [truncated]"));
  });

  it("matches allowed write patterns while rejecting path traversal", () => {
    const patterns = ["docs/**", "*.md", ".opencode/**"];
    assert.equal(matchesAllowedWritePath("docs/SPEC.md", patterns), true);
    assert.equal(matchesAllowedWritePath("D:\\repo\\docs\\arch\\design.md", patterns, "D:\\repo"), true);
    assert.equal(matchesAllowedWritePath("README.md", patterns), true);
    assert.equal(matchesAllowedWritePath("src/index.ts", patterns), false);
    assert.equal(matchesAllowedWritePath("docs/../../src/secret.ts", patterns), false);
  });

  it("extracts target file paths from tool arguments and patches", () => {
    assert.equal(extractTargetFilePath({ filePath: "src/app.ts" }), "src/app.ts");
    assert.equal(extractTargetFilePath({ path: "docs/plan.md" }), "docs/plan.md");
    assert.equal(
      extractTargetFilePath({ patch: "*** Update File: src/server.ts\n@@ -1 +1 @@" }),
      "src/server.ts",
    );
  });
});

describe("Write gate hook enforcement modes (AC-005-1)", () => {
  async function engineInPlanPhase(enforcement: "block" | "warn" | "off") {
    const engine = new BoostEngine({
      config: normalizeBoostConfig({ enforcement }),
      storage: new MemoryStorageAdapter(),
      workspaceRoot: "D:/repo",
    });
    await engine.start("Refactor payment webhooks");
    await engine.recordExplore("Found duplicate webhook processing.");
    await engine.advance(); // now in "plan"
    return engine;
  }

  it("blocks source writes during plan phase in block mode, allows docs & reads, allows source writes in execute", async () => {
    const engine = await engineInPlanPhase("block");
    const gate = createWriteGateHandler(engine);

    // Read tools are always allowed
    const readDecision = await gate({ tool: "read", args: { filePath: "src/webhook.ts" } });
    assert.equal(readDecision.allowed, true);

    // Allowed doc paths pass even during plan phase
    const docDecision = await gate({ tool: "write", args: { filePath: "D:/repo/docs/plan.md" } });
    assert.equal(docDecision.allowed, true);

    // Source edits are blocked during plan phase
    await assert.rejects(
      () => gate({ tool: "edit", args: { filePath: "D:/repo/src/webhook.ts" } }),
      BoostGateError,
    );

    // Move through review -> execute
    await engine.recordPlan("Add idempotency key table.", ["Duplicate webhook returns 200 without side effects"]);
    await engine.advance();
    await engine.recordReview("architecture", "pass", "Schema clean.");
    await engine.recordReview("security", "pass", "HMAC verified before DB write.");
    await engine.advance(); // now in "execute"

    const execDecision = await gate({ tool: "edit", args: { filePath: "D:/repo/src/webhook.ts" } });
    assert.equal(execDecision.allowed, true);
    assert.equal(execDecision.action, "allow");
  });

  it("warns and allows in warn mode", async () => {
    const engine = await engineInPlanPhase("warn");
    const warnings: string[] = [];
    const gate = createWriteGateHandler(engine, { warn: (m) => warnings.push(m) });

    const decision = await gate({ tool: "edit", args: { filePath: "src/webhook.ts" } });
    assert.equal(decision.allowed, true);
    assert.equal(decision.action, "warn");
    assert.equal(warnings.length, 1);
  });

  it("bypasses completely in off mode (emergency kill-switch)", async () => {
    const engine = await engineInPlanPhase("off");
    const gate = createWriteGateHandler(engine);

    const decision = await gate({ tool: "edit", args: { filePath: "src/webhook.ts" } });
    assert.equal(decision.allowed, true);
    assert.equal(decision.action, "allow");
  });
});
