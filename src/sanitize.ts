const SECRET_PATTERNS: ReadonlyArray<{ pattern: RegExp; replacement: string }> = [
  // PEM private key blocks
  {
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: "[REDACTED_PRIVATE_KEY]",
  },
  // Bearer tokens in headers or logs
  {
    pattern: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi,
    replacement: "$1[REDACTED]",
  },
  // Common provider API keys (OpenAI, Anthropic, GitHub, Slack, Google, AWS)
  {
    pattern: /\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{12,}|AIza[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16})\b/g,
    replacement: "[REDACTED]",
  },
  // Generic key=value / token: value assignments
  {
    pattern:
      /\b((?:api[_-]?key|access[_-]?token|auth[_-]?token|secret[_-]?key|password|passwd|client[_-]?secret)\s*[:=]\s*["']?)([^\s"',;]{8,})(["']?)/gi,
    replacement: "$1[REDACTED]$3",
  },
];

export function redactSecrets(input: string): string {
  let output = input;
  for (const { pattern, replacement } of SECRET_PATTERNS) {
    output = output.replace(pattern, replacement);
  }
  return output;
}

export function sanitizeText(input: string, maxLength: number): string {
  const cleaned = redactSecrets(input.trim());
  if (cleaned.length <= maxLength) {
    return cleaned;
  }
  const suffix = "... [truncated]";
  const budget = Math.max(0, maxLength - suffix.length);
  return `${cleaned.slice(0, budget).trimEnd()}${suffix}`;
}

export function normalizeRepoPath(filePath: string, workspaceRoot?: string): string {
  let normalized = filePath.trim().replaceAll("\\", "/");
  if (workspaceRoot) {
    const cleanRoot = workspaceRoot.trim().replaceAll("\\", "/").replace(/\/+$/, "");
    if (
      cleanRoot.length > 0 &&
      normalized.toLowerCase().startsWith(`${cleanRoot.toLowerCase()}/`)
    ) {
      normalized = normalized.slice(cleanRoot.length + 1);
    }
  }
  normalized = normalized.replace(/^\.\//, "").replace(/^\/+/, "");
  return normalized;
}

export function matchesAllowedWritePath(
  filePath: string,
  patterns: readonly string[],
  workspaceRoot?: string,
): boolean {
  const normalized = normalizeRepoPath(filePath, workspaceRoot);
  if (normalized.length === 0 || normalized.includes("..")) {
    return false;
  }

  for (const rawPattern of patterns) {
    const pattern = rawPattern.trim().replaceAll("\\", "/").replace(/^\.\//, "");
    if (pattern.length === 0) {
      continue;
    }
    if (globToRegExp(pattern).test(normalized)) {
      return true;
    }
  }
  return false;
}

function globToRegExp(glob: string): RegExp {
  let regex = "^";
  let i = 0;
  while (i < glob.length) {
    const char = glob[i]!;
    if (char === "*") {
      if (glob[i + 1] === "*") {
        if (glob[i + 2] === "/") {
          regex += "(?:.*/)?";
          i += 3;
        } else {
          regex += ".*";
          i += 2;
        }
      } else {
        regex += "[^/]*";
        i += 1;
      }
    } else if (char === "?") {
      regex += "[^/]";
      i += 1;
    } else if ("\\^$+?.()|[]{}".includes(char)) {
      regex += `\\${char}`;
      i += 1;
    } else {
      regex += char;
      i += 1;
    }
  }
  regex += "$";
  return new RegExp(regex, "i");
}
