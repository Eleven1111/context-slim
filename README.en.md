# context-slim

[中文](./README.md) | **English**

Periodically audit, slim down, and deduplicate rules, Skills, legacy Commands, and Custom Agents across **Antigravity** (`~/.gemini`), **Claude Code** (`~/.claude`), **Codex CLI** (`~/.codex`, `~/.agents`), and the active workspace.

Zero external dependencies (pure Node.js ESM). Usable directly as an Agent Skill or as standalone CLI scripts.

## Features

- **Cross-Tool Asset Inventory (`scan-context.mjs`)**: Scans global and workspace rules, Skills, legacy Commands, Custom Agents, MCP configs, and host settings in one pass. Outputs exact line counts, CJK-aware token estimates, per-tool always-on context budgets, warning flags, repository lint baselines, and duplicate physical copies across tools.
- **Six-Dimension Audit Rubric (`rubric.md`)**: Evaluates global entry rules, project-level rules and Claude `paths:` scoping, Skill/Command retirement and progressive splitting, thin-wrapper Custom Agent migration, MCP/tool schema deduplication, and cross-tool Single Source of Truth (SSOT) consolidation.
- **Two-Phase Isolated Execution (`SKILL.md`)**: Phase 1 is strictly read-only and outputs a four-part audit report plus full rewrite drafts; Phase 2 (backups, archiving, merging, and edits) executes only after explicit user confirmation.
- **Safe Backups, Quarantine Archiving & Rollback (`apply-slim.mjs`)**: Creates path-preserving session backups in `~/.gemini/backups/`, moves suspected obsolete Skills to `~/.gemini/skills-archived/` for a low-risk retirement trial, supports single-Skill recovery, full session rollback, and age-based pruning.
- **Cross-Tool Skill SSOT Merge (`merge-skills.mjs`)**: Consolidates duplicate physical Skill directories across `.agents/skills`, `.gemini/skills`, `.claude/skills`, and `.codex/skills` into one canonical directory and replaces migrated folders with relative symlinks, with configurable conflict policies (`abort` / `keep-both` / `prefer-newest` / `prefer-priority`) and independent rollback.

## Requirements

- Node.js >= 18.3 (uses built-in `node:util` `parseArgs`; zero third-party dependencies)

## Installation & Usage

### Option 1: Install as an Agent Skill (Recommended)

Clone this repository into your configured global Skills directory (or place it in `~/.agents/skills/context-slim` and symlink across tools):

```bash
# Antigravity default location
git clone https://github.com/Eleven1111/context-slim.git ~/.gemini/skills/context-slim

# Or store in ~/.agents/skills as SSOT and symlink to other tools
git clone https://github.com/Eleven1111/context-slim.git ~/.agents/skills/context-slim
```

Once installed, trigger it in natural language:
- "Audit global and workspace rules and skills with context-slim."
- "Scan only claude and codex global configs and suggest what can be trimmed."
- "Deduplicate and merge overlapping Skill directories."

The agent will follow `SKILL.md`'s two-phase workflow: run read-only scans first, present the four-part audit report, and wait for approval before modifying anything.

### Option 2: Run Standalone CLI Scripts

#### 1. Scan & Budget Inventory (Read-Only)

```bash
# Scan global + current workspace across all tools and output Markdown
node scripts/scan-context.mjs --scope all --tools all --format markdown

# Scan only Claude Code and Codex CLI global configs and output JSON
node scripts/scan-context.mjs --scope global --tools claude,codex --format json

# Scan a specific workspace
node scripts/scan-context.mjs --scope workspace --cwd /path/to/repo
```

#### 2. Backup, Archive, Restore, Rollback & Prune

```bash
# Back up files/dirs to ~/.gemini/backups/<session-id>/
node scripts/apply-slim.mjs backup ~/.gemini/GEMINI.md ~/.claude/CLAUDE.md ~/.codex/AGENTS.md

# Reuse the same Session ID to quarantine an obsolete Skill in ~/.gemini/skills-archived/
node scripts/apply-slim.mjs archive-skill --id <SessionID> ~/.claude/skills/old-skill

# List backup sessions and archived skills with age and original paths
node scripts/apply-slim.mjs list

# Restore a single archived Skill back to its original path (or a custom path via --to)
node scripts/apply-slim.mjs restore-skill claude__old-skill

# Roll back an entire session (preview first with --dry-run)
node scripts/apply-slim.mjs rollback --id <SessionID> --dry-run
node scripts/apply-slim.mjs rollback --id <SessionID>

# Preview or delete backups/archives older than 14 days (requires --yes to delete)
node scripts/apply-slim.mjs prune --days 14 --target all
node scripts/apply-slim.mjs prune --days 14 --target archives --yes
```

#### 3. Merge & Deduplicate Cross-Tool Skill Directories

```bash
# 1. Preview workspace merge (read-only by default)
node scripts/merge-skills.mjs --scope workspace

# 2. Execute workspace merge (keep both on conflict; symlink only .claude/skills)
node scripts/merge-skills.mjs --scope workspace --on-conflict keep-both --link claude-only --yes

# 3. Preview and execute global merge (recommended: --link existing)
node scripts/merge-skills.mjs --scope global
node scripts/merge-skills.mjs --scope global --link existing --yes

# 4. Roll back the latest merge session
node scripts/merge-skills.mjs rollback --latest --dry-run
node scripts/merge-skills.mjs rollback --latest
```

## CLI Reference & Output Structure

### `scan-context.mjs`

| Option | Description | Default |
| --- | --- | --- |
| `-s, --scope <mode>` | Scan scope: `all` \| `global` \| `workspace` | `all` |
| `-t, --tools <list>` | Tools to scan: `all` or comma-separated subset of `antigravity,claude,codex` | `all` |
| `-c, --cwd <dir>` | Workspace root directory | Current working directory |
| `-f, --format <fmt>` | Output format: `markdown` \| `json` | `markdown` |

**Output Structure**:
- Per-tool always-on startup token estimates and threshold warnings (e.g., Antigravity > 20,000-token auto-downgrade threshold; Claude / Codex > 10,000-token heavy startup context)
- Per-file inventory table (path, applicable tools, asset type, line count, estimated tokens, frontmatter tokens, warning flags)
- Cross-tool duplicate physical Skill directories and same-name copies
- Repository Linter / Typecheck / CI baseline detection (to identify redundant style rules that can be safely removed from instruction files)

### `apply-slim.mjs`

| Command | Description |
| --- | --- |
| `backup <paths...>` | Back up files/dirs into `~/.gemini/backups/<session-id>/` with `manifest.json` |
| `archive-skill <dirs...>` | Move Skill directory into `~/.gemini/skills-archived/` and record its origin |
| `restore-skill <names\|paths>` | Restore an archived Skill to its original path (supports `--to` and `--force`) |
| `rollback` | Restore all backed-up files and archived Skills for `--id <session-id>` or `--latest` (supports `--dry-run`) |
| `prune` | Preview or delete backups/archives older than `--days` (read-only preview unless `--yes` is passed) |
| `list` | List all backup sessions and archived Skills with age and origin |

### `merge-skills.mjs`

| Option / Command | Description |
| --- | --- |
| `merge` (default) | Preview or execute Skill merging, deduplication, backup, and relative symlinking |
| `--scope <workspace\|global>` | Target scope (`workspace` by default) |
| `--canonical <dir>` | Override canonical SSOT target directory (`.agents/skills` or `~/.agents/skills`) |
| `--link <existing\|all\|claude-only>` | Symlink strategy after merge (`existing` by default; `claude-only` recommended for workspaces) |
| `--on-conflict <mode>` | Conflict resolution: `abort` (default) \| `keep-both` \| `prefer-newest` \| `prefer-priority` |
| `--priority <list>` | Tool priority order (`agents,gemini,claude,codex` by default) |
| `rollback` / `list` | Roll back a specific or latest `merge-*` session / list merge backup sessions |

## Directory Structure

```text
context-slim/
├── SKILL.md                  # Agent Skill entrypoint and two-phase hard gates
├── rubric.md                 # Six-dimension audit rubric and four-part report template
├── scripts/
│   ├── scan-context.mjs      # Cross-tool config scanner, token estimator, and dedupe detector
│   ├── apply-slim.mjs        # Session backups, Skill quarantine archive, restore, and rollback
│   └── merge-skills.mjs      # Cross-tool Skill SSOT merger and relative symlinker
├── .gitignore
├── LICENSE
├── README.md                 # Chinese documentation
└── README.en.md              # English documentation
```

## Design Philosophy

1. **Strict Two-Phase Isolation**: Phase 1 is 100% read-only. Rewrites require presenting a full disposal table and draft previews before touching any file.
2. **Zero Repo Pollution**: All backups and archived Skills live in `~/.gemini/backups/` and `~/.gemini/skills-archived/`—never inside your project's Git working tree. Destructive commands default to preview mode and require explicit `--yes`.
3. **Quarantine Before Deletion**: Suspected stale Skills are quarantined for a 14-day observation window with one-command single-Skill restore or full session rollback before pruning.
4. **Black-Box Script Execution**: `SKILL.md` instructs agents to invoke scripts via CLI flags and `--help` instead of reading script source files, keeping audit context overhead minimal.
5. **Drop Legacy Guardrails, Keep Real Gotchas**: Strip outdated model-specific prohibitions and rules already enforced by linters or CI, while preserving real safety red lines and non-inferable project quirks.

## License

[MIT](./LICENSE)
