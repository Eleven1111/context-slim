# context-slim

**中文** | [English](./README.en.md)

定期审计、瘦身并去重 **Antigravity**（`~/.gemini`）、**Claude Code**（`~/.claude`）与 **Codex CLI**（`~/.codex`、`~/.agents`）及当前工作区的规则、Skills、Commands 与自定义 Agent。

零外部依赖（纯 Node.js ESM），可作为 Agent Skill 直接安装调用，也可作为独立 CLI 脚本运行。

## 功能概览

- **跨工具资产盘点（`scan-context.mjs`）**：一次扫描全局与工作区的规则文件、Skills、旧版 Commands、Custom Agents、MCP 与宿主配置；输出精确行数、CJK 感知的 Token 估算、各工具常驻上下文预算、预警标签、工程 Lint 基线以及跨工具物理重复项。
- **六维瘦身审计（`rubric.md`）**：覆盖全局入口规则、项目级规则与 Claude `paths:` 按需作用域、Skills/Commands 退休与渐进式拆分、薄壳 Custom Agent 迁移、MCP/工具配置去重、跨工具 SSOT 单一事实来源收敛。
- **两阶段隔离执行（`SKILL.md`）**：阶段一严格只读并输出四段式审计报告与重写预览；仅在人工确认后才进入阶段二执行备份、归档、合并与改写。
- **安全备份、观察期归档与回滚（`apply-slim.mjs`）**：支持保留原路径结构的会话级备份、将过时 Skill 移入 `~/.gemini/skills-archived/` 做无痛退休测试、单 Skill 精准救回、整批一键回滚以及按天数预览/清理过期备份。
- **跨工具 Skill 目录 SSOT 合并（`merge-skills.mjs`）**：将分散在 `.agents/skills`、`.gemini/skills`、`.claude/skills`、`.codex/skills` 的实体副本合并去重至单一真源目录，并以相对软链接替换原目录；内置冲突策略（`abort` / `keep-both` / `prefer-newest` / `prefer-priority`）与独立回滚。

## 环境要求

- Node.js >= 18.3（使用内置 `node:util` `parseArgs`，零第三方依赖）

## 安装与使用

### 方式一：作为 Agent Skill 安装（推荐）

将仓库克隆到任意已配置的全局 Skills 目录（或统一放入 `~/.agents/skills/context-slim` 并通过软链接共享）：

```bash
# Antigravity 默认位置
git clone https://github.com/Eleven1111/context-slim.git ~/.gemini/skills/context-slim

# 或统一放入 ~/.agents/skills 并软链接给其他工具
git clone https://github.com/Eleven1111/context-slim.git ~/.agents/skills/context-slim
```

安装后，在对话中直接触发即可，例如：
- “帮我用 context-slim 审计一下全局和当前项目的规则与 Skills”
- “只扫描 claude 和 codex 的全局配置，看看哪些可以精简”
- “帮我合并去重重复的 Skill 目录”

Agent 会自动按 `SKILL.md` 的两阶段流程运行：先只读扫描并输出四段式报告，等待确认后再执行备份与改动。

### 方式二：直接运行独立 CLI 脚本

#### 1. 扫描与预算盘点（只读）

```bash
# 扫描全局 + 当前工作区的所有工具，输出 Markdown 报告
node scripts/scan-context.mjs --scope all --tools all --format markdown

# 仅扫描 Claude Code 与 Codex CLI 的全局配置，输出 JSON
node scripts/scan-context.mjs --scope global --tools claude,codex --format json

# 扫描指定工作区
node scripts/scan-context.mjs --scope workspace --cwd /path/to/repo
```

#### 2. 备份、归档、回滚与清理

```bash
# 备份待修改文件（自动生成 Session ID，写入 ~/.gemini/backups/<session-id>/）
node scripts/apply-slim.mjs backup ~/.gemini/GEMINI.md ~/.claude/CLAUDE.md ~/.codex/AGENTS.md

# 复用同一 Session ID，将过时 Skill 移入 ~/.gemini/skills-archived/ 做退休测试
node scripts/apply-slim.mjs archive-skill --id <SessionID> ~/.claude/skills/old-skill

# 查看现有备份会话与归档列表
node scripts/apply-slim.mjs list

# 单 Skill 精准救回（恢复至原路径，或用 --to 指定新路径）
node scripts/apply-slim.mjs restore-skill claude__old-skill

# 整批回滚（建议先加 --dry-run 预览）
node scripts/apply-slim.mjs rollback --id <SessionID> --dry-run
node scripts/apply-slim.mjs rollback --id <SessionID>

# 14 天观察期后清理预览（确认无误再加 --yes 执行）
node scripts/apply-slim.mjs prune --days 14 --target all
node scripts/apply-slim.mjs prune --days 14 --target archives --yes
```

#### 3. 跨工具 Skill 目录 SSOT 合并与去重

```bash
# 1. 工作区只读预览（默认不加 --yes 仅预览）
node scripts/merge-skills.mjs --scope workspace

# 2. 执行工作区合并（冲突保留双份，仅对 .claude/skills 建相对软链接）
node scripts/merge-skills.mjs --scope workspace --on-conflict keep-both --link claude-only --yes

# 3. 全局合并预览与执行（推荐 --link existing 保持各工具原有路径有效）
node scripts/merge-skills.mjs --scope global
node scripts/merge-skills.mjs --scope global --link existing --yes

# 4. 合并回滚
node scripts/merge-skills.mjs rollback --latest --dry-run
node scripts/merge-skills.mjs rollback --latest
```

## CLI 参考与输出结构

### `scan-context.mjs`

| 参数 | 说明 | 默认值 |
| --- | --- | --- |
| `-s, --scope <mode>` | 扫描范围：`all` \| `global` \| `workspace` | `all` |
| `-t, --tools <list>` | 目标工具：`all` 或 `antigravity,claude,codex` 子集 | `all` |
| `-c, --cwd <dir>` | 工作区根目录 | 当前工作目录 |
| `-f, --format <fmt>` | 输出格式：`markdown` \| `json` | `markdown` |

**输出内容**：
- 各工具独立的常驻启动 Token 估算与超阈值预警（如 Antigravity > 20,000 tokens、Claude / Codex > 10,000 tokens）
- 逐文件清单（路径、适用工具、资产类型、行数、估算 Token、Frontmatter Token、预警标签）
- 跨工具重复物理 Skill 目录与同名副本检测
- 当前仓库的 Linter / Typecheck / CI 工程基线检测（用于识别规则文件中可删除的冗余规范）

### `apply-slim.mjs`

| 子命令 | 说明 |
| --- | --- |
| `backup <paths...>` | 按原路径结构备份文件或目录至 `~/.gemini/backups/<session-id>/` 并写入 `manifest.json` |
| `archive-skill <dirs...>` | 移动 Skill 目录至 `~/.gemini/skills-archived/` 并记录来源路径 |
| `restore-skill <names\|paths>` | 将单个归档 Skill 恢复至原路径（支持 `--to` 与 `--force`） |
| `rollback` | 按 `--id <session-id>` 或 `--latest` 整批恢复备份文件与归档 Skill（支持 `--dry-run`） |
| `prune` | 预览或删除超过 `--days` 天的备份与归档（默认只读预览，加 `--yes` 执行） |
| `list` | 列出所有备份会话与归档 Skill 及其留存天数与原路径 |

### `merge-skills.mjs`

| 参数 / 子命令 | 说明 |
| --- | --- |
| `merge`（默认） | 预览或执行跨工具 Skill 合并、去重、备份与相对软链接替换 |
| `--scope <workspace\|global>` | 合并范围（默认 `workspace`） |
| `--canonical <dir>` | 覆盖目标真源目录（默认 `.agents/skills` 或 `~/.agents/skills`） |
| `--link <existing\|all\|claude-only>` | 合并后软链接策略（默认 `existing`；工作区推荐 `claude-only`） |
| `--on-conflict <mode>` | 冲突处理：`abort`（默认）\| `keep-both` \| `prefer-newest` \| `prefer-priority` |
| `--priority <list>` | 工具优先级顺序（默认 `agents,gemini,claude,codex`） |
| `rollback` / `list` | 回滚指定或最新 `merge-*` 会话 / 列出合并备份会话 |

## 目录结构

```text
context-slim/
├── SKILL.md                  # Agent Skill 入口定义与两阶段硬性门控
├── rubric.md                 # 六维跨工具瘦身审计标准与四段式报告模板
├── scripts/
│   ├── scan-context.mjs      # 跨工具配置扫描、Token 估算与重复检测
│   ├── apply-slim.mjs        # 会话级备份、Skill 观察期归档、单点救回与整批回滚
│   └── merge-skills.mjs      # 跨工具 Skill 目录 SSOT 合并与软链接去重
├── .gitignore
├── LICENSE
├── README.md
└── README.en.md
```

## 设计理念

1. **两阶段隔离**：审计阶段绝对只读，改写前必须呈现逐项处置表与完整重写预览，避免 Agent 在未经确认时破坏关键工作流规则。
2. **安全优先，备份不污染仓库**：所有备份与归档统一落在 `~/.gemini/backups/` 与 `~/.gemini/skills-archived/`，绝不在用户 Git 仓库内遗留临时备份目录；所有破坏性操作默认只读预览，需显式传入 `--yes`。
3. **无痛归档而非草率删除**：疑似过时的 Skill 默认迁入观察区保留 14 天，随时支持单 Skill 精准救回或整批回滚，验证无回归后再清理。
4. **脚本黑盒化调用**：`SKILL.md` 规定 Agent 通过 `--help` 与标准 CLI 参数调用脚本而非读取源码，大幅降低审计任务自身的上下文开销。
5. **消除旧模型护栏，保留真实暗坑**：随模型能力演进，清理针对旧模型的冗长禁止清单与可由 Linter/CI 自动保证的细碎规范，只保留真正的安全底线与不可从源码推断的项目约束。

## License

[MIT](./LICENSE)
