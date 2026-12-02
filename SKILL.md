---
name: context-slim
description: 定期审计、瘦身并去重 Antigravity、Claude Code 与 Codex CLI 的规则、Skills 与自定义 Agent。当用户要求清理、精简、合并或回滚多工具 AI 配置时触发。
---

# Context Slim（多工具 AI 配置定期瘦身）

统一将 Antigravity（`~/.gemini`）、Claude Code（`~/.claude`）与 Codex CLI（`~/.codex`、`~/.agents`）及当前工作区的规则、Skill 与自定义 Agent 压缩为最小必要集合，消除旧模型护栏、配额浪费与跨工具重复维护，同时保留真实安全底线与不可推断的项目暗坑。

## 硬性门控

1. **两阶段隔离**：在用户明确回复批准前，阶段一严格只读，**严禁修改、移动或删除任何文件**。
2. **禁止仓库内备份**：所有备份统一由 `./scripts/` 写入 `~/.gemini/backups/`，绝不在当前 Git 仓库内生成备份目录。
3. **无痛归档优先**：疑似过时的 Skill 默认通过脚本移至 `~/.gemini/skills-archived/` 做退休测试，除非用户明确指定直接删除。
4. **跳过自身修改**：扫描时如包含本 Skill（`context-slim`），仅统计行数与 Token，不在执行阶段修改或归档自身。
5. **脚本黑盒调用**：**禁止读取 `./scripts/` 下任何脚本源码**；如需确认参数，仅执行 `--help`。

## 阶段一：只读审计

1. **确认范围与工具**：默认扫描 `--scope all --tools all`；若用户指定单个工具（如 `claude,codex`）或仅查 `global` / `workspace`，严格按指定参数执行。
2. **加载标准**：先读取同目录下的 `./rubric.md`，再开始扫描。
3. **黑盒资产盘点**：
   - 运行 `node ~/.gemini/skills/context-slim/scripts/scan-context.mjs --scope all --tools all --format markdown` 获取各工具独立的常驻 Token、预警标签、工程基线与跨工具重复项。
   - 若发现跨工具重复实体 Skill 目录，可额外运行只读预览：`node ~/.gemini/skills/context-slim/scripts/merge-skills.mjs --scope <workspace|global>`（**严禁加 `--yes`**）。
   - 仅对脚本报告中标记预警标签、重复项或需深度审查的配置文件执行读取。
4. **输出报告并暂停**：严格按 `./rubric.md` 的四段式模板输出中文报告（保留配置原有语言），随后停止并等待用户回复“全部执行”或“按编号执行/跳过”。

## 阶段二：备份、执行与维护（仅在用户批准后运行）

1. **安全备份**：先对所有待修改或删除的文件执行备份并记录 `Session ID`：
   `node ~/.gemini/skills/context-slim/scripts/apply-slim.mjs backup <file1> <file2> ...`
2. **归档过时 Skill**：复用同一 `Session ID` 将批准归档的 Skill 移入观察区：
   `node ~/.gemini/skills/context-slim/scripts/apply-slim.mjs archive-skill --id <SessionID> <skillDir1> ...`
3. **合并实体 Skill 目录（若已批准）**：工作区推荐 `--link claude-only`，全局务必使用 `--link existing`：
   `node ~/.gemini/skills/context-slim/scripts/merge-skills.mjs --scope <workspace|global> --link <claude-only|existing> --on-conflict <keep-both|prefer-newest|prefer-priority> --yes`
4. **按批执行改写**：严格按批准编号完成规则压缩、Claude `paths:` 拆分、Skill 拆分与自定义 Agent 迁移。
5. **二次扫描与交付收尾**：
   - 重新运行 `scan-context.mjs` 生成各工具瘦身前后的文件数、行数与常驻 Token 对比表。
   - 附上完整回滚与后续维护命令：
     - 整批回滚：`apply-slim.mjs rollback --id <SessionID>`（若执行过合并，另附 `merge-skills.mjs rollback --id <MergeID>`）
     - 单 Skill 精准救回：`apply-slim.mjs restore-skill <archived-name>`
     - 14 天观察期后清理预览：`apply-slim.mjs prune --days 14`（确认无误再加 `--yes`）
   - 给出 2–3 个针对被精简或归档项的真实回归测试任务，供用户验证是否发生质量退化。
