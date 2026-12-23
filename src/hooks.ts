import type { BoostEngine } from "./engine.ts";
import type { WriteGateDecision } from "./types.ts";

export class BoostGateError extends Error {
  readonly decision: WriteGateDecision;

  constructor(decision: WriteGateDecision) {
    super(decision.reason ?? "[opencode-boost] Operation blocked by Boost gate.");
    this.name = "BoostGateError";
    this.decision = decision;
  }
}

export interface ToolBeforeEvent {
  tool: string;
  args?: Record<string, unknown>;
}

export interface ToolBeforeOutput {
  args?: Record<string, unknown>;
}

export interface GateLogger {
  warn(message: string): void;
}

export function extractTargetFilePath(args?: Record<string, unknown>): string | undefined {
  if (!args || typeof args !== "object") {
    return undefined;
  }

  const directKeys = ["filePath", "file_path", "path", "targetFile", "target_file", "filename"];
  for (const key of directKeys) {
    const value = args[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }

  const patchText = args.patch ?? args.patchText ?? args.diff;
  if (typeof patchText === "string") {
    const match = patchText.match(/^(?:\+\+\+\s+b\/|\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+)(.+)$/m);
    if (match?.[1]) {
      return match[1].trim();
    }
  }

  return undefined;
}

export function createWriteGateHandler(
  engine: BoostEngine,
  logger: GateLogger = console,
): (input: ToolBeforeEvent, output?: ToolBeforeOutput) => Promise<WriteGateDecision> {
  return async (input: ToolBeforeEvent, output?: ToolBeforeOutput) => {
    const args = output?.args ?? input.args;
    const filePath = extractTargetFilePath(args);
    const decision = await engine.evaluateWriteGate(input.tool, filePath);

    if (decision.action === "block") {
      throw new BoostGateError(decision);
    }
    if (decision.action === "warn" && decision.reason) {
      logger.warn(decision.reason);
    }
    return decision;
  };
}
