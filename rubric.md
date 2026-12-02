# 六维跨工具瘦身审计标准与输出模板

仅在执行 `context-slim` 阶段一时读取本文件。适用对象：Antigravity（`~/.gemini`）、Claude Code（`~/.claude`）、Codex CLI（`~/.codex`、`~/.agents`）及当前工作区。

## 一、六维审计标准

### 1. 全局入口规则（`~/.gemini/GEMINI.md`、`~/.claude/CLAUDE.md`、`~/.codex/AGENTS.md` 及 `AGENTS.override.md`）
- **目标**：单文件压缩至 1 屏以内（约 40–60 行）。
- **删除**：细碎代码风格禁令（缩进、禁止注释、强制 JSDoc 等）、针对旧模型短板的冗长禁止清单。
- **保留/改写**：跨会话通用安全底线（`git push`、部署、开 PR、破坏性命令前必须展示 diff 并确认）、信息溯源验证、长任务监控与回复格式偏好；代码风格统一改写为“遵循周边现有代码风格与注释密度”。
- **检查覆盖文件**：排查长期遗忘的 `AGENTS.override.md` 或 `CLAUDE.local.md`，避免隐式覆盖主规则导致行为漂移。

### 2. 项目级规则与路径作用域（`GEMINI.md`、`CLAUDE.md`、`AGENTS.md`、`.claude/rules/`、`.agents/rules/`）
- **通用清理**：删除目录树、架构总览、README 复述、踩坑流水账，以及已由本地 Linter、类型检查或 CI 强制执行的规范；仅保留模型无法从源码推断的暗坑（非标准构建/测试命令、非常规包管理器、共享类型唯一路径、核心业务约束）。
- **Claude Code 专项**：
  - 根目录 `CLAUDE.md` 严禁超过官方 200 行阈值（建议压至 100 行以内）。
  - `.claude/rules/*.md` 若未在 YAML Frontmatter 中声明 `paths:`，会在每次会话启动时无条件全量加载；凡是仅针对特定目录或语言的子系统规则，均应补充 `paths:` 实现按需加载。

### 3. Skills 与旧版 Commands（`skills/*/SKILL.md`、`.claude/commands/*.md`）
- **标记退休测试**：针对旧模型缺陷写的补丁型 Skill、长期闲置或职责重叠的 Skill，动作标为 `归档测试`。
- **渐进式拆分**：超过 150 行的单体 `SKILL.md` 拆分为精简入口索引与按步骤链接的子文件；附带脚本按黑盒 CLI 处理，只写 `--help` 调用方式，不引导模型读源码。
- **压缩索引**：精简 YAML Frontmatter 描述（建议小于 80 Token），降低首轮加载体积与路由冲突。
- **收敛旧命令**：排查 `.claude/commands/*.md` 是否与现有 Skills 功能重复，重复项标为合并或归档。
- **底线回迁**：若 Skill 中藏有“绝不允许”级硬安全规则，标为 `回迁至核心规则`（或迁入 `settings.json` 权限/Hooks、`config.toml` 沙箱策略）。

### 4. Custom Agents / Subagents（自定义代理）
- **Antigravity**：识别仅靠 System Prompt 区分、无独立隔离需求的“壳子型”自定义 Agent（规避 4 倍配额消耗），迁移为轻量 `SKILL.md` 或 `.agents/rules/` 按需规则。
- **Claude Code（`.claude/agents/*.md`）**：检查 `skills:` 预加载字段（预加载的 Skill 会在子代理启动时全量注入，而非按需加载），精简无必要预加载或没有工具隔离需求的薄壳子代理。

### 5. 工具、MCP 与宿主配置去重（`mcp_config.json`、`.mcp.json`、`~/.codex/config.toml`、`settings.json`）
- 剔除 Markdown 规则中与工具 JSON Schema 重复的参数约束，以及框死模型的死板 few-shot 调用示例。
- 标注在多处重复注册或功能高度重叠的 MCP Server。
- **安全边界**：审计 `settings.json`（权限/Hooks）与 `config.toml`（模型/沙箱/审批策略）时仅提精简建议，绝不擅自放宽沙箱或删除安全拦截钩子。

### 6. 跨工具单一事实来源（SSOT）去重
- **项目指令去重**：若同一工作区同时存在多份独立维护的 `AGENTS.md`、`CLAUDE.md`、`GEMINI.md`，建议以 `AGENTS.md` 作为唯一真源，在 `CLAUDE.md` 中使用单行 `@AGENTS.md` 引用，避免多份文档漂移。
- **Skill 物理副本去重**：若 `~/.gemini/skills`、`~/.claude/skills`、`~/.codex/skills`、`~/.agents/skills`（或项目级对应目录）存在多个实体目录或同名副本，建议用 `./scripts/merge-skills.mjs` 收敛至 `.agents/skills` 主目录并建立相对软链接。

## 二、阶段一输出格式

按以下顺序输出，不要省略任何部分：

1. **分工具现状总览表**：先列出各工具独立的常驻估算 Token 与预警项，再附上 `文件路径 | 适用工具 | 类型 | 当前行数 | 估算 Token | 预警标签`。
2. **逐项处置表**：`编号 | 对象 | 诊断问题 | 建议动作（保留 / 压缩 / 拆分 / 补充 paths / 迁移 / SSOT 合并 / 归档测试 / 回迁底线 / 删除）| 理由`
3. **重写预览**：直接给出瘦身后的全局及项目级核心规则完整草稿。
4. **确认请求**：明确询问用户是“全部执行”，还是“指定编号执行/跳过”。
