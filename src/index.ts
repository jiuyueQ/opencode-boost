import { Plugin } from "@opencode/plugin";
import { executeBoostCommand, parseBoostCommandArgs } from "./commands.ts";
import { normalizeBoostConfig } from "./config.ts";
import type { TextGenerator } from "./critic.ts";
import { BoostEngine } from "./engine.ts";
import { createWriteGateHandler } from "./hooks.ts";
import { buildPhaseInstructions } from "./prompts.ts";
import { createBoostTools } from "./tools.ts";
import type { BoostConfigInput, BoostState, StorageAdapter } from "./types.ts";

type StorageJsonValue = Parameters<Plugin.Context["storage"]["set"]>[1];

export {
  executeBoostCommand,
  formatActionResult,
  formatBoostHelp,
  parseBoostCommandArgs,
} from "./commands.ts";
export {
  ConfigValidationError,
  DEFAULT_ALLOWED_WRITE_PATTERNS,
  DEFAULT_BOOST_CONFIG,
  DEFAULT_REVIEW_PERSPECTIVES,
  PROFILE_PRESETS,
  formatCriticModelLabel,
  normalizeBoostConfig,
  normalizeCriticModel,
  resolveProfileRules,
} from "./config.ts";
export {
  buildCriticPrompt,
  formatCriticBatchReport,
  parseCriticResponse,
  runIndependentCriticReview,
} from "./critic.ts";
export type {
  CriticBatchResult,
  CriticFailureItem,
  ParsedCriticFailure,
  ParsedCriticOutput,
  TextGenerateInput,
  TextGenerator,
} from "./critic.ts";
export { BoostEngine } from "./engine.ts";
export {
  BoostGateError,
  createWriteGateHandler,
  extractTargetFilePath,
} from "./hooks.ts";
export { buildPhaseInstructions, formatStatusReport } from "./prompts.ts";
export {
  matchesAllowedWritePath,
  normalizeRepoPath,
  redactSecrets,
  sanitizeText,
} from "./sanitize.ts";
export {
  JsonFileStorageAdapter,
  MemoryStorageAdapter,
  isValidBoostState,
  loadBoostState,
  saveBoostState,
} from "./storage.ts";
export { createBoostTools } from "./tools.ts";
export type * from "./types.ts";

export const PLUGIN_ID = "opencode-boost";

export function createOpenCodeStorageAdapter(
  storage: Plugin.Context["storage"],
  sessionID: string,
): StorageAdapter {
  const scopedKey = (key: string) => `${key}:${sessionID}`;
  return {
    async get(key) {
      return storage.get(scopedKey(key));
    },
    async set(key, value) {
      await storage.set(scopedKey(key), value as StorageJsonValue);
    },
    async delete(key) {
      await storage.remove(scopedKey(key));
    },
  };
}

export async function setupBoostPlugin(
  ctx: Plugin.Context,
  overrideOptions?: BoostConfigInput,
): Promise<Plugin.Cleanup> {
  const config = normalizeBoostConfig(overrideOptions ?? ctx.options);
  const workspaceRoot = ctx.location?.directory;
  const engines = new Map<string, BoostEngine>();

  const syncInstructions = async (sessionID: string, state: BoostState | null) => {
    const entryApi = ctx.session?.instructions?.entry;
    if (!entryApi) {
      return;
    }
    if (state && state.status === "active") {
      await entryApi.put({
        sessionID,
        key: config.instructionKey,
        value: buildPhaseInstructions(state, config),
      });
    } else {
      await entryApi.remove({
        sessionID,
        key: config.instructionKey,
      });
    }
  };

  const getEngine = (sessionID: string): BoostEngine => {
    let engine = engines.get(sessionID);
    if (!engine) {
      engine = new BoostEngine({
        config,
        storage: createOpenCodeStorageAdapter(ctx.storage, sessionID),
        workspaceRoot,
        onStateChange: async (state) => {
          await syncInstructions(sessionID, state);
        },
      });
      engines.set(sessionID, engine);
    }
    return engine;
  };

  const getTextGenerator = (sessionID: string): TextGenerator | undefined => {
    const hasExperimentalGenerate = typeof ctx.experimental?.generate?.text === "function";
    const hasSessionGenerate = typeof ctx.session?.generate === "function";
    if (!hasExperimentalGenerate && !hasSessionGenerate) {
      return undefined;
    }

    return async (input) => {
      let model = input.model;
      if (!model) {
        try {
          const info = await ctx.session?.get?.({ sessionID });
          if (info?.model?.providerID && info?.model?.id) {
            model = {
              providerID: info.model.providerID,
              id: info.model.id,
              ...(info.model.variant ? { variant: info.model.variant } : {}),
            };
          }
        } catch {
          // fall through to default model
        }
      }
      if (!model) {
        try {
          const def = await ctx.model?.default?.();
          if (def?.data?.providerID && def?.data?.id) {
            model = { providerID: def.data.providerID, id: def.data.id };
          }
        } catch {
          // let host decide fallback
        }
      }

      if (hasExperimentalGenerate) {
        try {
          return await ctx.experimental.generate.text({
            prompt: input.prompt,
            ...(model ? { model } : {}),
          });
        } catch (error) {
          // Fall back to session.generate when stateless generate cannot resolve project-scoped custom models
          if (!input.model && hasSessionGenerate) {
            const res = await ctx.session.generate({
              sessionID,
              prompt: input.prompt,
            });
            return { text: res.text };
          }
          throw error;
        }
      }

      const res = await ctx.session.generate({
        sessionID,
        prompt: input.prompt,
      });
      return { text: res.text };
    };
  };

  const disposables: Array<{ dispose: () => Promise<void> }> = [];

  // 1. Register the `/boost` slash command.
  const commandReg = await ctx.command.transform((editor) => {
    editor.add({
      name: "boost",
      description:
        "Structured deep thinking, independent critic review & verification gate (/boost <goal> | --strict <goal> | critique | status | cancel | reset)",
      async execute(invocation) {
        const rawArgs = stripLeadingCommandPrefix(invocation.prompt.text, "boost");
        const parsed = parseBoostCommandArgs(rawArgs);
        const engine = getEngine(invocation.sessionID);
        const { text, result, criticResult } = await executeBoostCommand(
          engine,
          rawArgs,
          getTextGenerator(invocation.sessionID),
        );

        const shouldWakeModel =
          (parsed.kind === "start" && result?.ok === true && result.state?.status === "active") ||
          (parsed.kind === "critique" && criticResult?.ok === true);

        const syntheticText =
          parsed.kind === "start" && result?.ok === true && result.state?.status === "active"
            ? `${text}\n\n${buildPhaseInstructions(result.state, config)}`
            : text;

        await ctx.session.synthetic({
          sessionID: invocation.sessionID,
          text: syntheticText,
          description: `opencode-boost (${parsed.kind})`,
          delivery: invocation.delivery,
          resume: shouldWakeModel,
        });
      },
    });
  });
  disposables.push(commandReg);

  // 2. Register Boost state-machine tools.
  const boostTools = createBoostTools(getEngine, { getGenerator: getTextGenerator });
  const toolReg = await ctx.tool.transform((editor) => {
    for (const def of boostTools) {
      editor.add({
        name: def.name,
        description: def.description,
        input: def.input,
        execute: def.execute,
      });
    }
  });
  disposables.push(toolReg);

  // 3. Register write-gate hook before tool execution.
  const hookReg = await ctx.tool.hook("execute.before", async (event) => {
    const engine = getEngine(event.sessionID);
    const gate = createWriteGateHandler(engine);
    const args = isPlainRecord(event.input) ? event.input : undefined;
    await gate({ tool: event.tool, args });
  });
  disposables.push(hookReg);

  return async () => {
    engines.clear();
    for (const reg of disposables.reverse()) {
      await reg.dispose();
    }
  };
}

export function createBoostPlugin(overrideOptions?: BoostConfigInput): Plugin.Plugin {
  return Plugin.define({
    id: PLUGIN_ID,
    async setup(ctx) {
      return setupBoostPlugin(ctx, overrideOptions);
    },
  });
}

const defaultPlugin: Plugin.Plugin = createBoostPlugin();

export default defaultPlugin;

function stripLeadingCommandPrefix(text: string, commandName: string): string {
  const trimmed = text.trim();
  const pattern = new RegExp(`^\\/${commandName}\\b\\s*`, "i");
  return trimmed.replace(pattern, "").trim();
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
