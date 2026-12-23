import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { executeBoostCommand, parseBoostCommandArgs } from "../src/commands.ts";
import { normalizeBoostConfig } from "../src/config.ts";
import { BoostEngine } from "../src/engine.ts";
import { MemoryStorageAdapter } from "../src/storage.ts";

describe("Command argument parsing & execution (FR-001)", () => {
  it("parses all subcommands and flags accurately", () => {
    assert.deepEqual(parseBoostCommandArgs(""), { kind: "help" });
    assert.deepEqual(parseBoostCommandArgs("help"), { kind: "help" });
    assert.deepEqual(parseBoostCommandArgs("status"), { kind: "status" });
    assert.deepEqual(parseBoostCommandArgs("reset"), { kind: "reset" });
    assert.deepEqual(parseBoostCommandArgs("advance"), { kind: "advance" });
    assert.deepEqual(parseBoostCommandArgs("critique"), {
      kind: "critique",
      perspectives: undefined,
    });
    assert.deepEqual(parseBoostCommandArgs("critique security,edge-cases"), {
      kind: "critique",
      perspectives: ["security", "edge-cases"],
    });
    assert.deepEqual(parseBoostCommandArgs("--strict Harden API gateway"), {
      kind: "start",
      goal: "Harden API gateway",
      profile: "strict",
    });
    assert.deepEqual(parseBoostCommandArgs("Migrate billing schema"), {
      kind: "start",
      goal: "Migrate billing schema",
    });
    assert.deepEqual(parseBoostCommandArgs("rollback plan Missing idempotency"), {
      kind: "rollback",
      target: "plan",
      reason: "Missing idempotency",
    });
    assert.equal(parseBoostCommandArgs("--strict   ").kind, "error");
    assert.equal(parseBoostCommandArgs("rollback invalid reason").kind, "error");
  });

  it("executes /boost start, status, cancel, and reset via BoostEngine", async () => {
    const engine = new BoostEngine({
      config: normalizeBoostConfig(),
      storage: new MemoryStorageAdapter(),
    });

    const idleStatus = await executeBoostCommand(engine, "status");
    assert.match(idleStatus.text, /Boost Mode: IDLE/);

    const started = await executeBoostCommand(engine, "--strict Audit permission layer");
    assert.equal(started.result?.ok, true);
    assert.match(started.text, /\[OK\]/);
    assert.equal(started.result?.state?.profile, "strict");

    const activeStatus = await executeBoostCommand(engine, "status");
    assert.match(activeStatus.text, /Boost Mode: ACTIVE \(strict\)/);
    assert.match(activeStatus.text, /Phase: explore/);
    assert.match(activeStatus.text, /Pending gate requirements:/);

    const cancelled = await executeBoostCommand(engine, "cancel Switching tasks");
    assert.equal(cancelled.result?.ok, true);
    assert.equal(cancelled.result?.state?.status, "cancelled");

    const reset = await executeBoostCommand(engine, "reset");
    assert.equal(reset.result?.ok, true);
    assert.equal(reset.result?.state, null);
  });
});
