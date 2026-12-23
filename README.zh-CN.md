# opencode-boost

[![npm version](https://img.shields.io/npm/v/opencode-boost.svg)](https://www.npmjs.com/package/opencode-boost)
[![CI](https://github.com/jiuyueQ/opencode-boost/actions/workflows/ci.yml/badge.svg)](https://github.com/jiuyueQ/opencode-boost/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

面向 [OpenCode](https://opencode.ai) V2（`@opencode/plugin`）的**结构化深度思考、多视角批判审查与严格验证门禁**插件（`/boost`）。

[English README](./README.md) · [规格与技术设计](./docs/SPEC.md) · [npm 发布与生态收录 PR 指南](./docs/ECOSYSTEM_PR_GUIDE.md)

---

## 为什么做 `opencode-boost`？

OpenCode 生态里已有社区的蜂群插件与工作流插件，但复杂工程任务最常见的问题并不是“模型不会写代码”，而是**没调研清楚就急着改代码、没做反方审查就落地、没跑真实测试就宣告完成**。

`opencode-boost` 在 OpenCode V2 运行时中注入确定性的 **5 阶段状态机**、**写入门禁 Hook** 与**跨压缩持久化会话指令**：

```text
explore（深度探索）──▶ plan（战略规划）──▶ review（多视角审查）──▶ execute（受控实施）──▶ verify（严格验证）──▶ completed
                                                 ▲                                        │               │
                                                 └─────────────── 受控回退（rollback）──────────────────────┘
```

### 核心能力

- **5 阶段硬门禁状态机**：每一步推进都校验准出条件，支持从 `review` / `execute` / `verify` 带理由回退到 `plan` 或 `execute`。
- **实施前写入拦截 Hook**：在 `explore` / `plan` / `review` 阶段自动拦截对源码文件的写入（`write` / `edit` / `patch`），同时放行读取工具与文档白名单（`docs/**`、`*.md`、`.opencode/**`）。
- **独立多视角 Critic 交叉评审**：在 `review` 阶段通过 OpenCode V2 `experimental.generate.text` 并行发起**无状态独立模型批判评审**（支持配置专用高推理模型 `criticModel`、并发上限与单次超时保护、局部失败平滑降级），自动识别并记录 `blocker`，未解决前禁止进入实施阶段。
- **验证证据门禁与自动脱敏**：`boost_complete` 前强制要求至少一条通过的验证记录且无未解决失败项；自动对摘要中的 API Key / Bearer Token / 私钥脱敏。
- **按 Session 隔离 & 抗上下文压缩**：状态按 `sessionID` 持久化到 `ctx.storage`，阶段约束同步写入 `ctx.session.instructions.entry`，多会话并发互不干扰且上下文压缩后不丢失。
- **三档安全开关**：支持 `"block" | "warn" | "off"`，随时可在 `opencode.jsonc` 一键降级或停用。

---

## 安装与配置

在 `opencode.jsonc` 中启用：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "opencode-boost",
      "options": {
        "defaultProfile": "standard",
        "enforcement": "block",
        "blockWritesBeforeExecute": true,
        "minReviewPerspectives": 2,
        "criticEnabled": true,
        "criticModel": "anthropic/claude-opus-4-6:high",
        "requireIndependentCritic": false
      }
    }
  ]
}
```

## 常用命令

- `/boost <任务目标>`：按默认档位启动 Boost 会话
- `/boost --strict <任务目标>`：严格模式（至少 3 个审查视角 + 必须有通过的自动化校验）
- `/boost status`：查看当前阶段与缺失门禁项（不额外唤醒模型消耗 Token）
- `/boost critique [视角列表]`：在 `review` 阶段触发独立多视角 Critic 模型并发批判评审（如 `/boost critique security,edge-cases`）
- `/boost advance`：满足准出条件后推进下一阶段
- `/boost rollback <plan|execute> <原因>`：带审计原因回退阶段
- `/boost complete [总结]`：通过验证门禁后结束会话
- `/boost cancel [原因]`：取消当前 Boost 会话并解除门禁
- `/boost reset`：清空存储状态（异常恢复）

## 本地开发与验证

```bash
npm install
npm run typecheck
npm test
npm run build
npm pack --dry-run
```

## 协议

[MIT](./LICENSE)
