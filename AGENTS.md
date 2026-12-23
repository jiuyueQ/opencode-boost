# opencode-boost 项目开发与维护约定

本项目面向真实 OpenCode 用户，开发与维护严格遵循工作区根目录规范：[生产级软件开发规范.md](file:///D:/work/生产级软件开发规范.md)。

## 1. 权威规格与设计路径

- 权威规格、设计与验收清单：`docs/SPEC.md`
- 变更定级与验收记录：随每次 PR / 发布记录同步更新 `docs/SPEC.md` 与 `CHANGELOG.md`

## 2. 本地安装、构建与验证命令

- 安装依赖：`npm install`
- 类型检查：`npm run typecheck`
- 单元测试与集成测试：`npm test`
- 生产构建：`npm run build`
- 打包干跑检查：`npm pack --dry-run`

## 3. 验证环境与约束

- Node.js >= 20（当前验证环境：Node v24.19.0 / npm 11.17.0）
- 无本地 `opencode` 二进制时，使用真实 `@opencode/plugin` 类型契约（或等价 V2 运行时契约模拟宿主）进行端到端生命周期集成测试，并在交付报告中明确标注“已验证项”与“未在真实 OpenCode CLI 宿主内实机验证项”。

## 4. 发布审批与运维恢复入口

- 发布负责人：仓库维护者
- 发布渠道：npm 公共包（`opencode-boost` 或 scoped 包名）+ `awesome-opencode` 生态收录 PR
- 紧急止损与回退：
  1. 用户侧：在 `opencode.jsonc` 将插件选项 `enforcement` 设为 `"off"` 或从 `plugins` 列表移除 `opencode-boost`。
  2. 发布侧：执行 `npm deprecate opencode-boost@<bad-version> "<reason>"` 并发布修复补丁版本（前滚）或指引锁定上一个稳定版本。
