#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { parseArgs } from 'node:util';

const VALID_TOOLS = ['antigravity', 'claude', 'codex'];

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'backups',
  'skills-archived',
  'cache',
  'tmp',
  'logs',
  'log',
  'history',
  'projects',
  'file-history',
  'session-env',
  'todos',
  'debug',
  'telemetry',
  'shell-snapshots',
  'ide',
  'statsig',
  'sessions',
  '.DS_Store',
]);

const TEXT_EXTS = new Set([
  '.md', '.markdown', '.txt', '.json', '.yaml', '.yml',
  '.toml', '.mjs', '.js', '.ts', '.sh', '.py', '.mdc',
]);

const HELP_TEXT = `Usage: scan-context.mjs [options]

Scan Antigravity (~/.gemini), Claude Code (~/.claude), Codex CLI (~/.codex, ~/.agents),
and workspace rules, skills, commands, agents, and MCP/settings configs.
Outputs exact line counts, CJK-aware token estimates, per-tool always-on budgets,
duplicate physical copies across tools, and repo lint baselines.

Options:
  -s, --scope <mode>    Scan scope: all | global | workspace (default: "all")
  -t, --tools <list>    Tools to scan: all or comma-separated subset of
                        antigravity,claude,codex (default: "all")
  -c, --cwd <dir>       Workspace root directory (default: current working directory)
  -f, --format <fmt>    Output format: markdown | json (default: "markdown")
  -h, --help            Show this help message and exit

Examples:
  scan-context.mjs --scope all --tools all --format markdown
  scan-context.mjs --scope global --tools claude,codex --format json
  scan-context.mjs --scope workspace --cwd /path/to/repo
`;

function parseCli() {
  try {
    const { values } = parseArgs({
      options: {
        scope: { type: 'string', short: 's', default: 'all' },
        tools: { type: 'string', short: 't', default: 'all' },
        cwd: { type: 'string', short: 'c', default: process.cwd() },
        format: { type: 'string', short: 'f', default: 'markdown' },
        help: { type: 'boolean', short: 'h', default: false },
      },
      strict: true,
    });
    if (values.help) {
      process.stdout.write(HELP_TEXT);
      process.exit(0);
    }
    if (!['all', 'global', 'workspace'].includes(values.scope)) {
      throw new Error(`Invalid --scope "${values.scope}". Use: all | global | workspace`);
    }
    if (!['markdown', 'json'].includes(values.format)) {
      throw new Error(`Invalid --format "${values.format}". Use: markdown | json`);
    }

    let enabledTools;
    if (values.tools === 'all') {
      enabledTools = new Set(VALID_TOOLS);
    } else {
      const parts = values.tools
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      if (parts.length === 0) throw new Error('Invalid --tools: empty list');
      for (const p of parts) {
        if (!VALID_TOOLS.includes(p)) {
          throw new Error(`Invalid tool "${p}". Allowed: ${VALID_TOOLS.join(', ')}`);
        }
      }
      enabledTools = new Set(parts);
    }

    return { ...values, enabledTools };
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\nRun with --help for usage.\n`);
    process.exit(1);
  }
}

function estimateTokens(text) {
  if (!text) return 0;
  const cjkMatches = text.match(/[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const nonCjkCount = text.length - cjkCount;
  return Math.ceil(cjkCount * 0.8 + nonCjkCount / 3.8);
}

function countLines(text) {
  if (!text) return 0;
  return text.replace(/\r?\n$/, '').split(/\r?\n/).length;
}

function extractFrontmatter(text) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  return match ? match[0] : '';
}

function isThinImportFile(text) {
  const nonEmpty = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (nonEmpty.length === 0 || nonEmpty.length > 5) return false;
  return nonEmpty.some((l) => /@(AGENTS|GEMINI|CLAUDE)\.md\b/i.test(l));
}

function isReadableTextFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (TEXT_EXTS.has(ext)) return true;
  if (!ext) {
    try {
      const fd = fs.openSync(filePath, 'r');
      const buf = Buffer.alloc(512);
      const bytes = fs.readSync(fd, buf, 0, 512, 0);
      fs.closeSync(fd);
      return !buf.subarray(0, bytes).includes(0);
    } catch {
      return false;
    }
  }
  return false;
}

function walkDir(dirPath, results, visitedRealDirs) {
  if (!fs.existsSync(dirPath)) return;
  let realDir;
  try {
    realDir = fs.realpathSync(dirPath);
  } catch {
    return;
  }
  if (visitedRealDirs.has(realDir)) return;
  visitedRealDirs.add(realDir);

  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      walkDir(fullPath, results, visitedRealDirs);
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      try {
        const stat = fs.statSync(fullPath);
        if (stat.isFile() && stat.size < 2 * 1024 * 1024 && isReadableTextFile(fullPath)) {
          results.push(fullPath);
        }
      } catch {
        // Ignore broken symlinks or unreadable files
      }
    }
  }
}

function classify(absPath, scope) {
  const norm = absPath.replace(/\\/g, '/');
  const base = path.basename(norm);
  const lowerBase = base.toLowerCase();

  if (norm.includes('/skills/') && lowerBase === 'skill.md') return `${scope}-skill-entry`;
  if (norm.includes('/skills/')) return `${scope}-skill-asset`;
  if (norm.includes('/commands/') && lowerBase.endsWith('.md')) return `${scope}-command`;
  if (norm.includes('/prompts/') && lowerBase.endsWith('.md')) return `${scope}-command`;
  if (norm.includes('/agents/') || norm.includes('/subagents/')) return `${scope}-custom-agent`;
  if (norm.includes('/output-styles/')) return `${scope}-output-style`;
  if (
    norm.includes('/rules/') ||
    ['gemini.md', 'claude.md', 'claude.local.md', 'agents.md', 'agents.override.md'].includes(lowerBase)
  ) {
    return `${scope}-rule`;
  }
  if (
    lowerBase === 'config.toml' ||
    lowerBase === 'settings.json' ||
    lowerBase === 'settings.local.json' ||
    (lowerBase.includes('mcp') && lowerBase.endsWith('.json'))
  ) {
    return `${scope}-config`;
  }
  return `${scope}-other`;
}

function formatDisplayPath(absPath, scope, cwd) {
  const homeDir = os.homedir();
  if (scope === 'global') {
    return absPath.startsWith(homeDir) ? '~' + absPath.slice(homeDir.length) : absPath;
  }
  return path.relative(cwd, absPath) || path.basename(absPath);
}

function registerFiles({ tool, scope, rootDir, cwd, singleFiles, subDirs, fileMap }) {
  const rawFiles = [];
  const visitedDirs = new Set();

  for (const rel of singleFiles) {
    const full = path.join(rootDir, rel);
    if (fs.existsSync(full)) {
      try {
        if (fs.statSync(full).isFile()) rawFiles.push(full);
      } catch {
        // Skip inaccessible files
      }
    }
  }

  for (const rel of subDirs) {
    walkDir(path.join(rootDir, rel), rawFiles, visitedDirs);
  }

  for (const absPath of rawFiles) {
    let realPath;
    try {
      realPath = fs.realpathSync(absPath);
    } catch {
      continue;
    }

    const displayPath = formatDisplayPath(absPath, scope, cwd);

    if (fileMap.has(realPath)) {
      const existing = fileMap.get(realPath);
      existing.usedBy.add(tool);
      if (existing.path !== displayPath && !existing.aliases.includes(displayPath)) {
        existing.aliases.push(displayPath);
      }
      continue;
    }

    let content = '';
    try {
      content = fs.readFileSync(absPath, 'utf8');
    } catch {
      continue;
    }

    const norm = absPath.replace(/\\/g, '/');
    const lowerBase = path.basename(norm).toLowerCase();
    const type = classify(absPath, scope);
    const lines = countLines(content);
    const tokens = estimateTokens(content);
    const frontmatter = extractFrontmatter(content);
    const isSkillEntry = type.endsWith('skill-entry');
    const isCommand = type.endsWith('command');
    const frontmatterTokens = isSkillEntry || isCommand ? estimateTokens(frontmatter) : 0;
    const isSelf = norm.includes('/skills/context-slim/');
    const isClaudeRuleFile = norm.includes('/.claude/rules/') && lowerBase.endsWith('.md');
    const isPathScoped = isClaudeRuleFile && /^paths\s*:/m.test(frontmatter);
    const thinImport = type.endsWith('-rule') && isThinImportFile(content);

    const flags = new Set();
    if (isSelf) flags.add('self-skip');
    if (type === 'global-rule' && lines > 60 && !thinImport) flags.add('over-60-lines');
    if (scope === 'workspace' && lowerBase === 'claude.md' && lines > 200) flags.add('over-200-lines');
    if (isClaudeRuleFile && !isPathScoped) flags.add('missing-path-scope');
    if (lowerBase === 'agents.override.md' || lowerBase === 'claude.local.md') flags.add('override-file');
    if (thinImport) flags.add('ssot-import');
    if (isSkillEntry && lines > 150) flags.add('split-candidate');
    if (isSkillEntry && frontmatterTokens > 80) flags.add('heavy-frontmatter');
    if (isCommand) flags.add('legacy-command');
    if (type.endsWith('custom-agent') && tool === 'antigravity') flags.add('check-4x-quota');
    if (type.endsWith('custom-agent') && tool === 'claude') {
      if (/^skills\s*:/m.test(frontmatter)) flags.add('preloads-skills');
      if (lines > 80) flags.add('heavy-agent');
    }

    fileMap.set(realPath, {
      path: displayPath,
      realPath,
      aliases: [],
      scope,
      usedBy: new Set([tool]),
      type,
      lines,
      tokens,
      frontmatterTokens,
      isPathScoped,
      thinImport,
      flags,
    });
  }
}

function detectToolingBaselines(cwd) {
  if (!fs.existsSync(cwd)) return [];
  const candidates = [
    'package.json',
    'tsconfig.json',
    'biome.json',
    'pyproject.toml',
    'ruff.toml',
    '.prettierrc',
    '.prettierrc.json',
    '.prettierrc.js',
    'prettier.config.js',
    '.eslintrc',
    '.eslintrc.json',
    '.eslintrc.js',
    'eslint.config.js',
    'eslint.config.mjs',
    '.github/workflows',
  ];
  return candidates.filter((item) => fs.existsSync(path.join(cwd, item)));
}

function detectCrossToolDuplicates(records, cwd) {
  const rootInstructionNames = new Set(['gemini.md', 'claude.md', 'agents.md']);
  const rootInstructions = records.filter(
    (r) =>
      r.scope === 'workspace' &&
      rootInstructionNames.has(r.path.toLowerCase()) &&
      !r.thinImport,
  );
  const duplicateInstructionFiles =
    rootInstructions.length >= 2 ? rootInstructions.map((r) => r.path) : [];

  const skillByName = new Map();
  for (const r of records) {
    if (!r.type.endsWith('skill-entry')) continue;
    const skillName = path.basename(path.dirname(r.realPath));
    const realDir = path.dirname(r.realPath);
    if (!skillByName.has(skillName)) {
      skillByName.set(skillName, new Map());
    }
    skillByName.get(skillName).set(realDir, r.path);
  }

  const duplicateSkills = [];
  for (const [name, dirMap] of skillByName.entries()) {
    if (dirMap.size > 1) {
      duplicateSkills.push({ name, paths: [...dirMap.values()] });
    }
  }

  return { duplicateInstructionFiles, duplicateSkills };
}

function buildSummary(fileMap, baselines, opts, resolvedCwd) {
  const records = [...fileMap.values()]
    .map((r) => ({
      ...r,
      usedBy: [...r.usedBy].sort(),
      flags: [...r.flags],
    }))
    .sort((a, b) => b.tokens - a.tokens);

  const perTool = {};
  for (const t of VALID_TOOLS) {
    if (opts.enabledTools.has(t)) {
      perTool[t] = { files: 0, alwaysOnTokens: 0, warning: null };
    }
  }

  for (const r of records) {
    let startupCost = 0;
    if (r.type.endsWith('-rule') && !r.isPathScoped) {
      startupCost = r.tokens;
    } else if (r.type.endsWith('-skill-entry')) {
      startupCost = r.frontmatterTokens;
    } else if (r.type.endsWith('-command')) {
      startupCost = r.frontmatterTokens || Math.min(r.tokens, 50);
    }

    for (const t of r.usedBy) {
      if (!perTool[t]) continue;
      perTool[t].files += 1;
      perTool[t].alwaysOnTokens += startupCost;
    }
  }

  if (perTool.antigravity && perTool.antigravity.alwaysOnTokens > 20000) {
    perTool.antigravity.warning = 'Exceeds 20,000-token auto-downgrade threshold';
  }
  if (perTool.claude) {
    const oversizedClaude = records.some((r) => r.flags.includes('over-200-lines'));
    if (oversizedClaude) {
      perTool.claude.warning = 'Workspace CLAUDE.md exceeds 200-line guideline';
    } else if (perTool.claude.alwaysOnTokens > 10000) {
      perTool.claude.warning = 'Heavy startup context (>10,000 tokens)';
    }
  }
  if (perTool.codex && perTool.codex.alwaysOnTokens > 10000) {
    perTool.codex.warning = 'Heavy startup context (>10,000 tokens)';
  }

  const duplicates = detectCrossToolDuplicates(records, resolvedCwd);

  return {
    scope: opts.scope,
    tools: [...opts.enabledTools],
    cwd: resolvedCwd,
    totalFiles: records.length,
    totalLines: records.reduce((s, r) => s + r.lines, 0),
    totalTokens: records.reduce((s, r) => s + r.tokens, 0),
    perTool,
    duplicates,
    baselines,
    files: records.map(({ realPath, ...rest }) => rest),
  };
}

function renderMarkdown(report) {
  const lines = [];
  lines.push(`# Context Slim Scan Report (${report.scope} | tools: ${report.tools.join(', ')})`);
  lines.push('');
  lines.push(`- **Workspace**: \`${report.cwd}\``);
  lines.push(`- **Unique Files**: ${report.totalFiles} | **Total Lines**: ${report.totalLines} | **Total Est. Tokens**: ${report.totalTokens}`);

  lines.push('- **Per-Tool Always-On Est. Tokens** (unscoped rules + skill/command index):');
  for (const [tool, stats] of Object.entries(report.perTool)) {
    const warn = stats.warning ? ` ⚠️ ${stats.warning}` : '';
    lines.push(`  - **${tool}**: **${stats.alwaysOnTokens}** tokens (${stats.files} files)${warn}`);
  }

  if (report.duplicates.duplicateInstructionFiles.length > 0) {
    lines.push(`- **SSOT Warning (Instruction Duplication)**: Independent files found: ${report.duplicates.duplicateInstructionFiles.map((p) => `\`${p}\``).join(', ')} (consider keeping \`AGENTS.md\` canonical + \`@AGENTS.md\` or symlink)`);
  }
  if (report.duplicates.duplicateSkills.length > 0) {
    lines.push('- **SSOT Warning (Duplicate Physical Skills)**:');
    for (const d of report.duplicates.duplicateSkills) {
      lines.push(`  - \`${d.name}\`: ${d.paths.map((p) => `\`${p}\``).join(' vs ')}`);
    }
  }
  if (report.baselines.length > 0) {
    lines.push(`- **Detected Tooling Baselines**: ${report.baselines.map((b) => `\`${b}\``).join(', ')}`);
  }
  lines.push('');

  if (report.files.length === 0) {
    lines.push('_No matching configuration, rule, skill, command, or agent files found._');
    return lines.join('\n') + '\n';
  }

  lines.push('| File Path | Tools | Type | Lines | Est. Tokens | Frontmatter | Flags |');
  lines.push('| :--- | :--- | :--- | ---: | ---: | ---: | :--- |');
  for (const f of report.files) {
    const fm = f.type.endsWith('skill-entry') || f.type.endsWith('command') ? String(f.frontmatterTokens) : '-';
    const flagStr = f.flags.length > 0 ? f.flags.join(', ') : '-';
    const aliasNote = f.aliases.length > 0 ? ` (+${f.aliases.length} link)` : '';
    lines.push(`| \`${f.path}\`${aliasNote} | ${f.usedBy.join(',')} | ${f.type} | ${f.lines} | ${f.tokens} | ${fm} | ${flagStr} |`);
  }
  return lines.join('\n') + '\n';
}

function main() {
  const opts = parseCli();
  const home = os.homedir();
  const resolvedCwd = path.resolve(opts.cwd);
  const fileMap = new Map();
  const scanGlobal = opts.scope === 'all' || opts.scope === 'global';
  const scanWorkspace = opts.scope === 'all' || opts.scope === 'workspace';

  if (opts.enabledTools.has('antigravity')) {
    if (scanGlobal) {
      registerFiles({
        tool: 'antigravity',
        scope: 'global',
        rootDir: path.join(home, '.gemini'),
        cwd: resolvedCwd,
        singleFiles: [
          'GEMINI.md',
          'AGENTS.md',
          'mcp.json',
          'mcp_config.json',
          'config/GEMINI.md',
          'config/AGENTS.md',
          'antigravity/mcp_config.json',
        ],
        subDirs: ['rules', 'skills', 'agents', 'antigravity/skills', 'antigravity/global_workflows'],
        fileMap,
      });
      registerFiles({
        tool: 'antigravity',
        scope: 'global',
        rootDir: path.join(home, '.agents'),
        cwd: resolvedCwd,
        singleFiles: [],
        subDirs: ['skills'],
        fileMap,
      });
    }
    if (scanWorkspace) {
      registerFiles({
        tool: 'antigravity',
        scope: 'workspace',
        rootDir: resolvedCwd,
        cwd: resolvedCwd,
        singleFiles: ['GEMINI.md', 'AGENTS.md'],
        subDirs: ['.gemini', '.agents', '.agent'],
        fileMap,
      });
    }
  }

  if (opts.enabledTools.has('claude')) {
    if (scanGlobal) {
      registerFiles({
        tool: 'claude',
        scope: 'global',
        rootDir: path.join(home, '.claude'),
        cwd: resolvedCwd,
        singleFiles: ['CLAUDE.md', 'CLAUDE.local.md', 'settings.json'],
        subDirs: ['rules', 'skills', 'commands', 'agents', 'output-styles'],
        fileMap,
      });
    }
    if (scanWorkspace) {
      registerFiles({
        tool: 'claude',
        scope: 'workspace',
        rootDir: resolvedCwd,
        cwd: resolvedCwd,
        singleFiles: ['CLAUDE.md', 'CLAUDE.local.md', '.mcp.json'],
        subDirs: ['.claude'],
        fileMap,
      });
    }
  }

  if (opts.enabledTools.has('codex')) {
    if (scanGlobal) {
      registerFiles({
        tool: 'codex',
        scope: 'global',
        rootDir: path.join(home, '.codex'),
        cwd: resolvedCwd,
        singleFiles: ['AGENTS.md', 'AGENTS.override.md', 'config.toml'],
        subDirs: ['skills', 'prompts'],
        fileMap,
      });
      registerFiles({
        tool: 'codex',
        scope: 'global',
        rootDir: path.join(home, '.agents'),
        cwd: resolvedCwd,
        singleFiles: [],
        subDirs: ['skills'],
        fileMap,
      });
    }
    if (scanWorkspace) {
      registerFiles({
        tool: 'codex',
        scope: 'workspace',
        rootDir: resolvedCwd,
        cwd: resolvedCwd,
        singleFiles: ['AGENTS.md', 'AGENTS.override.md'],
        subDirs: ['.codex', '.agents/skills'],
        fileMap,
      });
    }
  }

  const baselines = scanWorkspace ? detectToolingBaselines(resolvedCwd) : [];
  const report = buildSummary(fileMap, baselines, opts, resolvedCwd);

  if (opts.format === 'json') {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else {
    process.stdout.write(renderMarkdown(report));
  }
}

main();
