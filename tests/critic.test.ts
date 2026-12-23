import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ConfigValidationError,
  formatCriticModelLabel,
  normalizeBoostConfig,
  normalizeCriticModel,
} from "../src/config.ts";
import {
  parseCriticResponse,
  runIndependentCriticReview,
  type TextGenerator,
} from "../src/critic.ts";
import { BoostEngine } from "../src/engine.ts";
import { MemoryStorageAdapter } from "../src/storage.ts";

async function createEngineInReviewPhase(
  overrides?: Parameters<typeof normalizeBoostConfig>[0],
) {
  const engine = new BoostEngine({
    config: normalizeBoostConfig(overrides),
    storage: new MemoryStorageAdapter(),
  });
  await engine.start("Redesign webhook signing & replay protection");
  await engine.recordExplore("Current handler accepts replays without timestamp window.");
  await engine.advance();
  await engine.recordPlan("Enforce 5-minute timestamp window + Redis nonce set.", [
    "Replayed signatures rejected with 401",
    "Clock skew up to 5 minutes tolerated",
  ]);
  await engine.advance(); // now in review
  return engine;
}

describe("Critic model configuration & parser", () => {
  it("normalizes string shorthand and object criticModel forms", () => {
    assert.deepEqual(normalizeCriticModel("anthropic/claude-opus-4-6:high"), {
      providerID: "anthropic",
      id: "claude-opus-4-6",
      variant: "high",
    });
    assert.deepEqual(normalizeCriticModel("openai/gpt-5.2"), {
      providerID: "openai",
      id: "gpt-5.2",
    });
    assert.deepEqual(
      normalizeCriticModel({ providerID: "google", id: "gemini-3-pro", variant: "max" }),
      { providerID: "google", id: "gemini-3-pro", variant: "max" },
    );
    assert.equal(
      formatCriticModelLabel({ providerID: "anthropic", id: "claude-opus-4-6", variant: "high" }),
      "anthropic/claude-opus-4-6:high",
    );
    assert.equal(formatCriticModelLabel(undefined), "host-default");

    assert.throws(() => normalizeCriticModel("invalid-no-slash"), ConfigValidationError);
    assert.throws(() => normalizeCriticModel("openai/model:"), ConfigValidationError);
    assert.throws(() => normalizeBoostConfig({ criticTimeoutMs: 100 }), ConfigValidationError);
    assert.throws(() => normalizeBoostConfig({ criticMaxConcurrency: 0 }), ConfigValidationError);
  });

  it("parses raw JSON, fenced JSON, redacts secrets, and rejects malformed outputs", () => {
    const fenced = [
      "Here is my review:",
      "```json",
      '{"status":"blocker","summary":"Leaked Bearer abcdefghijkl1234567890 in debug logs","recommendations":["Strip Authorization header"]}',
      "```",
    ].join("\n");
    const parsed = parseCriticResponse(fenced);
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.status, "blocker");
      assert.ok(!parsed.summary.includes("abcdefghijkl1234567890"));
      assert.ok(parsed.summary.includes("[REDACTED]"));
      assert.deepEqual(parsed.recommendations, ["Strip Authorization header"]);
    }

    assert.equal(parseCriticResponse("").ok, false);
    assert.equal(parseCriticResponse("not json at all").ok, false);
    assert.equal(parseCriticResponse('{"status":"unknown","summary":"x"}').ok, false);
  });
});

describe("Independent multi-perspective critic review (AC-007-1 ~ AC-007-3)", () => {
  it("runs concurrent independent critic calls bounded by criticMaxConcurrency and enforces blockers (AC-007-1)", async () => {
    const engine = await createEngineInReviewPhase({
      criticModel: "anthropic/claude-opus-4-6:high",
      criticMaxConcurrency: 2,
      minReviewPerspectives: 3,
      reviewPerspectives: ["architecture", "security", "edge-cases"],
    });

    let activeCalls = 0;
    let peakConcurrency = 0;
    const seenModels: unknown[] = [];

    const generator: TextGenerator = async ({ prompt, model }) => {
      seenModels.push(model);
      activeCalls += 1;
      peakConcurrency = Math.max(peakConcurrency, activeCalls);
      await new Promise((r) => setTimeout(r, 15));
      activeCalls -= 1;

      if (prompt.includes('ONE lens: "security"')) {
        return {
          text: JSON.stringify({
            status: "blocker",
            summary: "Redis outage must fail closed instead of bypassing replay check.",
            recommendations: ["Return 503 if nonce store is unreachable"],
          }),
        };
      }
      return {
        text: JSON.stringify({
          status: "pass",
          summary: "Plan addresses the core invariants cleanly.",
          recommendations: [],
        }),
      };
    };

    const batch = await runIndependentCriticReview(engine, generator);
    assert.equal(batch.ok, true);
    assert.equal(batch.succeeded.length, 3);
    assert.equal(batch.failed.length, 0);
    assert.equal(peakConcurrency <= 2, true);
    assert.deepEqual(seenModels[0], {
      providerID: "anthropic",
      id: "claude-opus-4-6",
      variant: "high",
    });
    assert.ok(batch.succeeded.every((r) => r.source === "independent-critic"));

    // Blocker from independent security critic blocks advancing to execute
    const blocked = await engine.advance();
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, "GATE_BLOCKED");

    const blockerEntry = batch.succeeded.find((r) => r.status === "blocker")!;
    await engine.resolveReview(blockerEntry.id, "Added fail-closed 503 fallback on Redis error.");
    assert.equal((await engine.advance()).state?.phase, "execute");
  });

  it("degrades gracefully on timeout and malformed critic responses without losing healthy reviews (AC-007-2)", async () => {
    const engine = await createEngineInReviewPhase({
      criticTimeoutMs: 1000,
      criticMaxConcurrency: 3,
      reviewPerspectives: ["architecture", "security", "edge-cases"],
    });

    // Use a fast simulated failure + invalid JSON + 1 success (avoid waiting 1s in unit test by testing timeout separately)
    const generator: TextGenerator = async ({ prompt }) => {
      if (prompt.includes('ONE lens: "security"')) {
        throw new Error("Upstream rate limit 429");
      }
      if (prompt.includes('ONE lens: "edge-cases"')) {
        return { text: "Sorry, I cannot format JSON right now." };
      }
      return {
        text: '{"status":"pass","summary":"Clean boundaries.","recommendations":[]}',
      };
    };

    const batch = await runIndependentCriticReview(engine, generator);
    assert.equal(batch.ok, true);
    assert.equal(batch.succeeded.length, 1);
    assert.equal(batch.succeeded[0]?.perspective, "architecture");
    assert.equal(batch.failed.length, 2);
  });

  it("enforces requireIndependentCritic gate over self-reviews (AC-007-3)", async () => {
    const engine = await createEngineInReviewPhase({
      minReviewPerspectives: 2,
      requireIndependentCritic: true,
    });

    await engine.recordReview("architecture", "pass", "Self review 1.");
    await engine.recordReview("security", "pass", "Self review 2.");

    // Blocked because neither review came from an independent critic
    const blocked = await engine.advance();
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, "GATE_BLOCKED");
    assert.ok(blocked.nextSteps.some((s) => s.includes("boost_run_critic_review")));

    const generator: TextGenerator = async () => ({
      text: '{"status":"pass","summary":"Independent check passed.","recommendations":[]}',
    });
    const batch = await runIndependentCriticReview(engine, generator, {
      perspectives: ["security"],
    });
    assert.equal(batch.ok, true);
    assert.equal((await engine.advance()).state?.phase, "execute");
  });

  it("handles missing host generator or disabled critic cleanly", async () => {
    const engine = await createEngineInReviewPhase({ criticEnabled: true });
    const missingGen = await runIndependentCriticReview(engine, undefined);
    assert.equal(missingGen.ok, false);
    assert.match(missingGen.message, /experimental\.generate\.text/);

    const disabledEngine = await createEngineInReviewPhase({ criticEnabled: false });
    const disabledRes = await runIndependentCriticReview(disabledEngine, async () => ({
      text: '{"status":"pass","summary":"unused"}',
    }));
    assert.equal(disabledRes.ok, false);
    assert.match(disabledRes.message, /disabled/);
  });
});
