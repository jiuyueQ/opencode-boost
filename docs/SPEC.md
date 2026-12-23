# opencode-boost 规格与技术设计（v0.2.0）

- **工作项**：`OPENCODE-BOOST-002`
- **变更等级**：常规变更（新增独立多视角 Critic 模型交叉评审能力）
- **状态**：实施中

---

## 1. 需求规格（Specification）

### 1.1 背景与目标用户
OpenCode 生态目前已有 `/swarm`（`opencode-swarm`）与工作流插件（`opencode-workflows`），但缺少面向复杂编码与研究任务的**结构化深度思考、多视角审查与强制验证门禁**插件（`/boost`）。
目标用户为使用 OpenCode V2（CLI / TUI / Desktop）进行复杂架构改造、疑难排障或高风险代码交付的开发者。

### 1.2 范围与排除项
**包含（v0.1.0 核心实用版）**：
- `/boost` 命令体系（启动、查看状态、取消、重置）及面向模型的结构化工具集。
- 5 阶段确定性状态机：`explore`（深度探索）→ `plan`（战略规划）→ `review`（多视角批判审查）→ `execute`（受控实施）→ `verify`（严格验证与收尾）。
- 审查与验证门禁 Hook：在 Boost 激活期间拦截“跳阶段写代码（可配置）”、“未过必要审查视角”、“未提交真实命令/测试验证证据就宣告完成”的行为。
- 状态持久化与恢复：支持 OpenCode `ctx.storage` 持久化与损坏状态安全恢复，支持跨会话压缩（compaction）保留引导指令。
- 完整单元测试、宿主生命周期集成测试、双语 README 与 OpenCode 生态收录 PR 材料。

**排除（后续版本）**：
- 独立 `./tui` React/Ink 侧边栏组件与 `./gui-experimental` 桌面面板。
- 自动调用第三方外部 LLM API（插件复用 OpenCode 宿主会话，不内置外部网络请求）。

### 1.3 功能需求与业务规则

- **FR-001 启动与命令控制**：支持 `/boost <goal>` 启动新 Boost 会话，`/boost status` 查看当前阶段与缺失门禁项，`/boost cancel` 退出 Boost 模式，`/boost reset` 强制清空状态。
  - 若已有未完成的活跃 Boost 会话，重复执行 `/boost <new-goal>` 必须拒绝覆盖并返回明确提示（要求先 `cancel` 或 `reset`）。
  - 空目标启动必须返回明确参数错误。
- **FR-002 五阶段状态机流转**：阶段顺序固定为 `explore -> plan -> review -> execute -> verify -> completed`。
  - 正常前推只能单步推进，且必须满足当前阶段准出条件（如 `explore` 需产出发现摘要，`plan` 需产出实施计划与验收项，`review` 需满足配置的最低审查视角数且无未关闭阻断项 `blocker`，`execute` 需记录变更摘要，`verify` 需至少有一条通过的验证证据且无未解决失败项）。
  - 支持从 `review`、`execute`、`verify` 显式回退（rollback）到 `plan` 或 `execute` 重新迭代，并记录回退原因。
- **FR-003 多视角批判审查记录**：支持按预设视角（默认 `["architecture", "edge-cases", "security", "maintainability"]`，可配置）记录审查结论（`pass | concern | blocker`），支持将 `blocker` 标记为 `resolved` 并记录解决说明。
- **FR-004 严格验证证据记录**：要求记录验证类型（`test | typecheck | lint | build | manual`）、实际执行的命令、状态（`passed | failed | skipped`）和输出摘要；自动对输出摘要中的常见敏感凭证（API Key / Bearer Token / 私钥片段）做脱敏并限制长度。
- **FR-005 门禁 Hook 与会话指令注入**：
  - 在 Boost 激活且 `enforcement` 为 `"block"` 时：
    - `explore` / `plan` / `review` 阶段若启用 `blockWritesBeforeExecute`（默认 `true`），拦截源码写入类工具（`write` / `edit` / `multiedit` / `patch`），明确告知当前所处阶段及放行所需动作；允许读取/搜索类工具及白名单路径（如 `docs/` 或自定义 `allowedWritePatterns`）。
    - 调用 `boost_complete` 时，强制校验所有阶段完成、零未关闭 `blocker`、且存在通过的验证证据。
  - 在 `enforcement: "warn"` 时：不抛出阻断异常，记录告警并放行。
  - 在 `enforcement: "off"` 时：完全停用门禁拦截（紧急止损开关）。
  - 每次状态变更时，若宿主支持 `ctx.session.instructions.entry.put/remove`，同步写入/移除带固定 key 的会话引导指令，保证长会话压缩后模型仍遵循当前 Boost 阶段约束。
- **FR-006 双版本契约与配置校验**：默认导出符合 OpenCode V2 `@opencode/plugin` 的插件定义（同时导出显式工厂 `createBoostPlugin` 与工具/Hook 绑定函数，便于宿主升级与单测）。非法配置项（如未知 `enforcement`、非正数最小视角数、非法超时/并发参数或错误 `criticModel` 格式）必须快速校验失败。
- **FR-007 独立多视角 Critic 交叉评审**：
  - 在 `review` 阶段支持通过工具 `boost_run_critic_review` 与命令 `/boost critique [perspectives]` 调用 OpenCode V2 `ctx.experimental.generate.text`，并行对多个审查视角发起**无状态独立模型批判评审**（受 `criticMaxConcurrency` 并发上限与 `criticTimeoutMs` 单次超时保护）。
  - 支持在 `opencode.jsonc` 配置专用审查模型 `criticModel`（支持 `{ providerID, id, variant? }` 或 `"providerID/id[:variant]"` 简写）；未配置时使用宿主默认模型。
  - 每条由独立模型产出的审查自动标记 `source: "independent-critic"` 与 `criticModel`，写入状态机并参与 `blocker` 门禁校验；单视角超时、接口异常或返回非结构化 JSON 时局部降级（不中断其余视角），明确报告失败项供重试或人工补录。
  - 可选开启 `requireIndependentCritic: true` 强制要求至少一条审查来自独立 Critic 模型。

### 1.4 验收标准（Given / When / Then）

- **AC-001-1（正常启动）**：Given 当前无活跃 Boost 会话，When 用户执行 `/boost 重构认证模块`（或模型调用 `boost_start`），Then 状态变为 `active`、阶段为 `explore`、持久化写入存储并同步会话指令。
- **AC-001-2（重复启动保护与空目标校验）**：Given 已有活跃会话或目标为空白字符串，When 执行 `/boost`，Then 返回结构化错误，不破坏既有会话状态。
- **AC-002-1（阶段准出阻断）**：Given 处于 `plan` 阶段但未提交计划摘要，When 调用 `boost_advance`，Then 拒绝推进并列出缺失项；提交计划后再次推进成功进入 `review`。
- **AC-002-2（受控回退）**：Given 处于 `verify` 阶段发现设计缺陷，When 调用回退到 `plan`，Then 阶段回退至 `plan` 且保留审计历史记录。
- **AC-003-1（审查阻断项门禁）**：Given `review` 阶段记录了 1 条 `blocker` 审查发现，When 尝试推进到 `execute`，Then 门禁拒绝；将该 `blocker` 标记解决且达到最低审查视角数后推进成功。
- **AC-004-1（验证证据与敏感信息脱敏）**：Given 处于 `verify` 阶段，When 记录包含 `sk-proj-xxxx` 或 `Bearer token123` 的测试输出，Then 持久化内容自动脱敏为 `[REDACTED]`，且仅在至少一条 `passed` 证据且无未处理 `failed` 证据时允许 `boost_complete`。
- **AC-005-1（写入门禁 Hook 三档模式）**：Given Boost 处于 `plan` 阶段，When 触发 `tool.execute.before` 对 `src/app.ts` 执行 `edit`：
  - `enforcement: "block"` 时抛出明确门禁错误；
  - `enforcement: "warn"` 时放行并记录告警；
  - `enforcement: "off"` 时直接放行；
  - 推进至 `execute` 阶段后在 `block` 模式下正常放行。
- **AC-006-1（损坏存储恢复与构建复现）**：Given 持久化存储中存在非法 JSON 或未知结构，When 插件读取状态，Then 不崩溃，安全降级并给出恢复提示；且 `npm run typecheck`、`npm test`、`npm run build` 全部通过。
- **AC-007-1（独立多视角 Critic 并行评审）**：Given 会话处于 `review` 阶段且配置了 `criticModel`，When 调用 `boost_run_critic_review`（或 `/boost critique`），Then 插件按 `criticMaxConcurrency` 并发调用 `experimental.generate.text` 并传入配置的模型，解析结构化 JSON 后将结果以 `source: "independent-critic"` 写入 `reviews`；若包含 `blocker`，则推进至 `execute` 被阻断直到显式解决。
- **AC-007-2（超时与部分失败降级）**：Given 3 个并发审查视角中有 1 个超时或返回非法格式，When 调用 `boost_run_critic_review`，Then 其余 2 个正常落盘，失败视角在返回报告中明确列出且不导致整个调用崩溃。
- **AC-007-3（强制独立评审开关）**：Given 启用 `requireIndependentCritic: true`，When 仅通过 `boost_record_review` 记录自审结果，Then `review` 阶段准出门禁拒绝推进，直至至少完成 1 次独立 Critic 评审。

### 1.5 非功能目标
- **零外部网络依赖**：插件本身不发起任何网络请求。
- **性能**：单次 Hook 拦截与状态校验耗时 < 5ms；单条日志/证据摘要截断上限 2000 字符。
- **兼容性**：ESM 输出，Node.js >= 20 / Bun 兼容，不依赖平台特定二进制。

---

## 2. 技术设计（Architecture & Data Contract）

### 2.1 目录与模块边界

```text
opencode-boost/
├── AGENTS.md
├── LICENSE
├── README.md
├── README.zh-CN.md
├── package.json
├── tsconfig.json
├── docs/
│   ├── SPEC.md                 # 本规格与设计文档
│   └── ECOSYSTEM_PR_GUIDE.md   # npm 发布与 awesome-opencode 收录指南
├── src/
│   ├── index.ts                # 插件主入口（兼容 OpenCode V2 runtime + 导出 API）
│   ├── types.ts                # 状态、配置、审查、验证与宿主最小接口契约
│   ├── config.ts               # 配置规范化与校验（含严格度 preset）
│   ├── sanitize.ts             # 敏感信息脱敏、输出截断与路径匹配
│   ├── storage.ts              # 持久化适配（OpenCode ctx.storage + 内存/文件 fallback + 损坏恢复）
│   ├── engine.ts               # BoostStateMachine 核心状态机与审计日志
│   ├── prompts.ts              # 各阶段结构化指令模板生成器
│   ├── commands.ts             # `/boost` 命令解析与分发器
│   ├── hooks.ts                # 写入门禁与工具生命周期 Hook
│   └── tools.ts                # OpenCode 自定义工具定义（JSON Schema + execute）
└── tests/
    ├── engine.test.ts          # 状态机正常流、边界、回退、审查与验证单测
    ├── hooks.test.ts           # 写入门禁 Hook、路径白名单、三档模式与脱敏单测
    ├── commands.test.ts        # `/boost` 命令解析与交互状态单测
    └── integration.test.ts     # 模拟 OpenCode V2 宿主端到端生命周期集成测试
```

### 2.2 持久化数据契约（`BoostState`）
- `schemaVersion`: `1`（后续结构演进通过显式迁移函数处理）
- `status`: `"idle" | "active" | "completed" | "cancelled"`
- `sessionId`: 唯一会话 ID
- `goal`: 任务目标
- `profile`: `"standard" | "strict"`
- `phase`: `"explore" | "plan" | "review" | "execute" | "verify"`
- `artifacts`: `{ exploreNotes, planSummary, acceptanceCriteria[], executionSummary }`
- `reviews`: `ReviewEntry[]`（含 `id`, `perspective`, `status`, `summary`, `resolved`, `resolution`）
- `verifications`: `VerificationEntry[]`（含 `id`, `kind`, `command`, `status`, `summary`, `recordedAt`）
- `history`: `AuditEvent[]`（阶段流转、回退、门禁拦截/告警审计记录）

### 2.3 OpenCode V2 宿主适配策略
- 核心 `setupBoostPlugin(ctx)` 基于 OpenCode V2 官方插件契约（`Plugin.define({ id, setup })`、`ctx.options`、`ctx.storage`、`ctx.command.transform`、`ctx.tool.transform`、`ctx.tool.hook("execute.before", ...)`、`ctx.session.instructions.entry.put/remove`）。
- 为保证在本地和未来 OpenCode V2 小版本微调下都不因可选能力缺失而崩溃，对 `ctx.session?.instructions?.entry`、`ctx.command?.transform`、`ctx.tool?.hook` 做防御性能力探测，并将核心逻辑与 `@opencode/plugin` 宿主胶水层解耦。

---

## 3. 任务拆解与验证映射

| 任务编号 | 任务内容 | 关联验收项 | 验证方式 |
| --- | --- | --- | --- |
| T-001 | 初始化 npm 包结构、TypeScript/Vitest 配置与类型契约 | AC-006-1 | `npm run typecheck` |
| T-002 | 实现配置校验、脱敏与持久化存储适配器 | AC-004-1, AC-006-1 | `tests/hooks.test.ts`, `tests/engine.test.ts` |
| T-003 | 实现五阶段 Boost 状态机、审查与验证逻辑 | AC-001-1~AC-004-1 | `tests/engine.test.ts` |
| T-004 | 实现 `/boost` 命令解析、工具定义与阶段指令模板 | AC-001-1, AC-001-2 | `tests/commands.test.ts` |
| T-005 | 实现写入门禁 Hook 与 OpenCode V2 插件主入口 | AC-005-1 | `tests/hooks.test.ts`, `tests/integration.test.ts` |
| T-006 | 编写完整单元测试、集成测试与文档（README + 生态 PR 指南） | 全部 AC | `npm test && npm run build && npm pack --dry-run` |

---

## 4. 部署、回滚与上线后验收

1. **发布前检查**：本地运行 `npm run typecheck`、`npm test`、`npm run build`、`npm pack --dry-run`，核对 tarball 仅包含 `dist/`、`README*`、`LICENSE`、`package.json`。
2. **发布顺序**：推送 GitHub 仓库 → 打 Tag `v0.1.0` → 执行 `npm publish --access public` → 提交 `awesome-opencode` 收录 PR。
3. **停止条件与恢复**：若发布后出现宿主加载异常或误拦写入，用户侧立即在 `opencode.jsonc` 配置 `"enforcement": "off"` 或卸载插件；维护者执行 `npm deprecate` 并发布修复版。
4. **上线后验收**：在真实 OpenCode V2 环境中执行 `opencode plugin add opencode-boost`，完整走通 `/boost <goal>` → 探索 → 规划 → 审查 → 实施 → 验证 → 完成链路并确认无报错。
