# Publishing `opencode-boost` & Submitting OpenCode Ecosystem PR

This guide walks through publishing `opencode-boost` to npm and contributing it to the OpenCode plugin ecosystem.

## 1. Pre-Publish Verification Checklist

Run the full check suite from a clean working tree:

```bash
npm install
npm run typecheck
npm test
npm run build
npm pack --dry-run
```

Verify `npm pack --dry-run` only includes `dist/`, `README.md`, `README.zh-CN.md`, `LICENSE`, and `package.json`.

## 2. Check npm Package Name Availability

```bash
npm view opencode-boost
```

If `opencode-boost` is already taken on npm, update `"name"` in `package.json` to a scoped package such as `@<your-npm-username>/opencode-boost`.

## 3. Publish to GitHub & npm

```bash
git init -b main
git add .
git commit -m "feat: initial release of opencode-boost v0.2.0"
git tag v0.2.0
git remote add origin https://github.com/jiuyueQ/opencode-boost.git
git push -u origin main --tags

npm login
npm publish --access public
```

## 4. Verify in a Live OpenCode V2 Environment

1. Install OpenCode V2 (`opencode`).
2. Add `"opencode-boost"` to `opencode.jsonc` or run `opencode plugin add opencode-boost`.
3. Inside a test repository session:
   - Run `/boost --strict Add health check endpoint`
   - Confirm pre-execute edits to `src/` are blocked while `docs/` edits succeed
   - Walk through `explore -> plan -> review -> execute -> verify -> complete`
   - Run `/boost status` and verify clean output without unexpected errors

## 5. Submit OpenCode Ecosystem Listing PR

After verifying live installation from npm, submit a PR to community ecosystem registries referenced by `https://opencode.ai/docs/ecosystem` (such as `awesome-opencode`):

### Suggested PR Title

```text
Add opencode-boost — structured /boost deep-thinking, review & verification gate plugin
```

### Suggested Listing Entry

```markdown
- [opencode-boost](https://github.com/jiuyueQ/opencode-boost) — Adds `/boost` with a 5-phase state machine (`explore → plan → review → execute → verify`), independent multi-perspective critic reviews, pre-execute write-gate hooks, and strict verification gates with automatic secret redaction.
```

## 6. Rollback / Emergency Response

- **User-side instant kill-switch**: set `"enforcement": "off"` in `opencode.jsonc` or remove `opencode-boost` from `"plugins"`.
- **Maintainer-side rollback**:
  ```bash
  npm deprecate opencode-boost@0.1.0 "Critical issue found; upgrade to 0.1.1"
  ```
  Then publish a patched version (`0.1.1`) after adding a regression test.
