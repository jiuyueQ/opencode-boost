import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Plugin } from "@opencode/plugin";
import { BoostGateError, createBoostPlugin } from "../src/index.ts";

interface RegisteredCommand {
  name: string;
  description?: string;
  execute: (input: {
    sessionID: string;
    prompt: { text: string };
    delivery: "steer" | "queue";
  }) => Promise<void>;
}

interface RegisteredTool {
  name: string;
  description: string;
  input: unknown;
  execute: (input: unknown, context: { sessionID: string }) => Promise<{ content?: string }>;
}

type ToolBeforeHook = (event: {
  tool: string;
  sessionID: string;
  input: unknown;
}) => Promise<void> | void;

function createMockOpenCodeHost(options: Record<string, unknown> = {}) {
  const storageMap = new Map<string, unknown>();
  const commands = new Map<string, RegisteredCommand>();
  const tools = new Map<string, RegisteredTool>();
  const beforeHooks: ToolBeforeHook[] = [];
  const instructions = new Map<string, string>();
  const syntheticMessages: Array<{
    sessionID: string;
    text: string;
    resume?: boolean | null;
    description?: string | null;
  }> = [];
  const generatedPrompts: Array<{ prompt: string; model?: unknown }> = [];
  let disposedCount = 0;

  const ctx = {
    options,
    location: { directory: "D:/repo" },
    experimental: {
      generate: {
        async text(input: { prompt: string; model?: unknown }) {
          generatedPrompts.push(input);
          if (input.prompt.includes('ONE lens: "security"')) {
            return {
              text: JSON.stringify({
                status: "blocker",
                summary: "Mask webhook signing secret in DLQ payload.",
                recommendations: ["Strip signature headers before persisting"],
              }),
            };
          }
          return {
            text: JSON.stringify({
              status: "pass",
              summary: "Independent critic verified design invariants.",
              recommendations: [],
            }),
          };
        },
      },
    },
    storage: {
      async get(key: string) {
        return storageMap.get(key);
      },
      async set(key: string, value: unknown) {
        storageMap.set(key, structuredClone(value));
      },
      async remove(key: string) {
        storageMap.delete(key);
      },
      async scan() {
        return { entries: [], cursor: undefined };
      },
    },
    command: {
      async transform(cb: (editor: { add: (def: RegisteredCommand) => void }) => void) {
        cb({
          add(def) {
            commands.set(def.name, def);
          },
        });
        return {
          async dispose() {
            commands.clear();
            disposedCount += 1;
          },
        };
      },
    },
    tool: {
      async transform(cb: (editor: { add: (def: RegisteredTool) => void }) => void) {
        cb({
          add(def) {
            tools.set(def.name, def);
          },
        });
        return {
          async dispose() {
            tools.clear();
            disposedCount += 1;
          },
        };
      },
      async hook(name: string, cb: ToolBeforeHook) {
        if (name === "execute.before") {
          beforeHooks.push(cb);
        }
        return {
          async dispose() {
            beforeHooks.length = 0;
            disposedCount += 1;
          },
        };
      },
    },
    session: {
      instructions: {
        entry: {
          async put(input: { sessionID: string; key: string; value: unknown }) {
            instructions.set(`${input.sessionID}:${input.key}`, String(input.value));
          },
          async remove(input: { sessionID: string; key: string }) {
            instructions.delete(`${input.sessionID}:${input.key}`);
          },
        },
      },
      async synthetic(input: {
        sessionID: string;
        text: string;
        resume?: boolean | null;
        description?: string | null;
      }) {
        syntheticMessages.push(input);
        return {};
      },
    },
  } as unknown as Plugin.Context;

  return {
    ctx,
    commands,
    tools,
    beforeHooks,
    instructions,
    syntheticMessages,
    generatedPrompts,
    getDisposedCount: () => disposedCount,
  };
}

describe("OpenCode V2 plugin host integration", () => {
  it("runs full /boost lifecycle with session isolation, instructions sync, write gates, and cleanup", async () => {
    const host = createMockOpenCodeHost({ defaultProfile: "standard" });
    const plugin = createBoostPlugin();
    assert.equal(plugin.id, "opencode-boost");

    const cleanup = await plugin.setup(host.ctx);
    assert.ok(typeof cleanup === "function");
    assert.ok(host.commands.has("boost"));
    assert.equal(host.tools.size, 13);
    assert.equal(host.beforeHooks.length, 1);

    const boostCmd = host.commands.get("boost")!;
    const runTool = async (sessionID: string, name: string, input: unknown = {}) => {
      const tool = host.tools.get(name);
      assert.ok(tool, `Expected tool ${name} to be registered`);
      return tool.execute(input, { sessionID });
    };
    const runBeforeHook = async (sessionID: string, toolName: string, input: unknown) => {
      for (const hook of host.beforeHooks) {
        await hook({ tool: toolName, sessionID, input });
      }
    };

    // 1. User runs `/boost --strict Build webhook retry queue` in session-A
    await boostCmd.execute({
      sessionID: "session-A",
      prompt: { text: "/boost --strict Build webhook retry queue" },
      delivery: "steer",
    });

    assert.equal(host.syntheticMessages.length, 1);
    assert.equal(host.syntheticMessages[0]?.resume, true);
    assert.match(host.syntheticMessages[0]!.text, /EXPLORE/);
    assert.ok(host.instructions.has("session-A:opencode-boost.active-phase"));

    // 2. Write gate blocks src edits in session-A during explore, but does NOT affect session-B!
    await assert.rejects(
      () => runBeforeHook("session-A", "edit", { filePath: "D:/repo/src/queue.ts" }),
      BoostGateError,
    );
    await runBeforeHook("session-B", "edit", { filePath: "D:/repo/src/queue.ts" });

    // 3. Running `/boost status` posts synthetic report with resume=false (no wasted LLM turn)
    await boostCmd.execute({
      sessionID: "session-A",
      prompt: { text: "/boost status" },
      delivery: "steer",
    });
    assert.equal(host.syntheticMessages[1]?.resume, false);
    assert.match(host.syntheticMessages[1]!.text, /Phase: explore/);

    // 4. Advance through explore -> plan -> review (3 perspectives via independent critic tool!) -> execute
    await runTool("session-A", "boost_record_explore", { note: "Queue currently drops retries on 503." });
    await runTool("session-A", "boost_advance");
    assert.match(host.instructions.get("session-A:opencode-boost.active-phase")!, /PLAN/);

    await runTool("session-A", "boost_record_plan", {
      planSummary: "Add exponential backoff queue with dead-letter table.",
      acceptanceCriteria: ["503 retries up to 5 times", "Dead-letter records persist"],
    });
    await runTool("session-A", "boost_advance");

    const criticToolRes = await runTool("session-A", "boost_run_critic_review", {
      perspectives: ["architecture", "security", "edge-cases"],
    });
    assert.match(criticToolRes.content ?? "", /Completed 3 independent critic review/);
    assert.equal(host.generatedPrompts.length, 3);

    // Independent security critic returned a blocker -> prevents entering execute
    const blocked = await runTool("session-A", "boost_advance");
    assert.match(blocked.content ?? "", /BLOCKED/);

    await runTool("session-A", "boost_resolve_review", {
      reviewId: "rev-2",
      resolution: "Strip signature headers before persisting to DLQ.",
    });
    await runTool("session-A", "boost_advance");
    assert.match(host.instructions.get("session-A:opencode-boost.active-phase")!, /EXECUTE/);

    // 5. Source writes are now permitted in session-A!
    await runBeforeHook("session-A", "edit", { filePath: "D:/repo/src/queue.ts" });

    await runTool("session-A", "boost_record_execution", {
      summary: "Implemented retry queue and DLQ redaction.",
      touchedAreas: ["src/queue.ts", "tests/queue.test.ts"],
    });
    await runTool("session-A", "boost_advance");

    // 6. Verify and complete -> keyed session instructions are removed
    await runTool("session-A", "boost_record_verification", {
      kind: "test",
      command: "npm test",
      status: "passed",
      summary: "18/18 tests passing",
    });
    const completed = await runTool("session-A", "boost_complete", {
      finalSummary: "Retry queue verified and ready.",
    });
    assert.match(completed.content ?? "", /\[OK\]/);
    assert.equal(host.instructions.has("session-A:opencode-boost.active-phase"), false);

    // 7. Cleanup disposes all registrations cleanly
    await cleanup();
    assert.equal(host.getDisposedCount(), 3);
    assert.equal(host.commands.size, 0);
    assert.equal(host.tools.size, 0);
  });

  it("supports `/boost critique` slash command with dedicated criticModel routing", async () => {
    const host = createMockOpenCodeHost({
      criticModel: "anthropic/claude-opus-4-6:high",
      requireIndependentCritic: true,
    });
    const plugin = createBoostPlugin();
    await plugin.setup(host.ctx);

    const boostCmd = host.commands.get("boost")!;
    const runTool = async (name: string, input: unknown = {}) =>
      host.tools.get(name)!.execute(input, { sessionID: "session-C" });

    await boostCmd.execute({
      sessionID: "session-C",
      prompt: { text: "/boost Add API key rotation" },
      delivery: "steer",
    });
    await runTool("boost_record_explore", { note: "Keys stored as SHA-256 hash." });
    await runTool("boost_advance");
    await runTool("boost_record_plan", {
      planSummary: "Support dual active keys during rotation window.",
      acceptanceCriteria: ["Old key works until grace window expires"],
    });
    await runTool("boost_advance");

    await boostCmd.execute({
      sessionID: "session-C",
      prompt: { text: "/boost critique architecture,edge-cases" },
      delivery: "steer",
    });

    assert.equal(host.generatedPrompts.length, 2);
    assert.deepEqual(host.generatedPrompts[0]?.model, {
      providerID: "anthropic",
      id: "claude-opus-4-6",
      variant: "high",
    });
    const lastMsg = host.syntheticMessages.at(-1)!;
    assert.equal(lastMsg.resume, true);
    assert.match(lastMsg.text, /Completed 2 independent critic review/);

    const adv = await runTool("boost_advance");
    assert.match(adv.content ?? "", /Advanced Boost phase to "execute"/);
  });
});
