#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { parseArgs } from 'node:util';

const HOME_DIR = path.resolve(os.homedir());
const BACKUP_ROOT = path.resolve(path.join(HOME_DIR, '.gemini', 'backups'));
const IGNORE_NAMES = new Set(['.DS_Store', 'Thumbs.db']);
const VALID_CONFLICT_MODES = ['abort', 'keep-both', 'prefer-newest', 'prefer-priority'];
const VALID_LINK_MODES = ['existing', 'all', 'claude-only'];

const HELP_TEXT = `Usage: merge-skills.mjs [command] [options]

Safely merge and deduplicate physical skill directories across .agents/skills,
.gemini/skills, .claude/skills, and .codex/skills into a single canonical SSOT
directory, then replace migrated directories with relative symlinks.

Commands:
  merge (default)             Preview or execute safe merge, dedupe, backup & symlink
  rollback                    Restore original directories/symlinks from a merge backup
  list                        List merge backup sessions in ~/.gemini/backups/

Options:
  -s, --scope <mode>          Target scope: workspace | global (default: "workspace")
  -c, --cwd <dir>             Workspace root directory when scope=workspace (default: cwd)
      --canonical <dir>       Override canonical target dir (default: .agents/skills or ~/.agents/skills)
  -l, --link <mode>           Which tool dirs to symlink after merge:
                                existing    - symlink every migrated source dir (default)
                                all         - symlink .claude, .gemini, and .codex skills
                                claude-only - only symlink .claude/skills (recommended for repos
                                              where Antigravity/Codex read .agents/skills natively)
      --on-conflict <mode>    Conflict handling when same-name skills differ in content:
                                abort           - refuse --yes on conflict (default, safest)
                                keep-both       - keep winner + rename others as <name>__from-<tool>
                                prefer-newest   - keep copy with latest file modification time
                                prefer-priority - keep copy matching --priority order
      --priority <list>       Tool priority order (default: "agents,gemini,claude,codex")
  -y, --yes                   Execute changes (omit for read-only preview)
  -n, --dry-run               Force preview mode even if --yes is passed (also works on rollback)
  -i, --id <session-id>       Session ID for rollback
      --latest                Roll back the latest merge-* session
  -h, --help                  Show this help message and exit

Examples:
  # 1. Preview workspace merge (read-only)
  merge-skills.mjs --scope workspace

  # 2. Execute workspace merge, keeping both copies if any conflict exists
  merge-skills.mjs --scope workspace --on-conflict keep-both --link claude-only --yes

  # 3. Preview global (~/) merge across ~/.gemini, ~/.claude, ~/.codex, ~/.agents
  merge-skills.mjs --scope global

  # 4. Execute global merge (symlinks all existing tool dirs so ~/.gemini/skills/... stays valid)
  merge-skills.mjs --scope global --yes

  # 5. Roll back the latest merge session
  merge-skills.mjs rollback --latest --dry-run
  merge-skills.mjs rollback --latest
`;

function fail(msg) {
  process.stderr.write(`Error: ${msg}\n`);
  process.exit(1);
}

function expandHome(p) {
  if (!p) return '';
  if (p === '~') return HOME_DIR;
  if (p.startsWith('~/')) return path.join(HOME_DIR, p.slice(2));
  return p;
}

function fmtPath(absPath, scope, baseRoot) {
  if (scope === 'global') {
    return absPath.startsWith(HOME_DIR) ? '~' + absPath.slice(HOME_DIR.length) : absPath;
  }
  return path.relative(baseRoot, absPath) || '.';
}

function makeSessionId() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `merge-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function validateSessionId(id) {
  if (!/^[a-zA-Z0-9._-]+$/.test(id)) {
    fail(`Invalid session ID "${id}".`);
  }
}

function lstatOrNull(p) {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
}

function removeEntrySafe(targetPath) {
  const st = lstatOrNull(targetPath);
  if (!st) return;
  if (st.isSymbolicLink()) {
    fs.unlinkSync(targetPath);
  } else {
    fs.rmSync(targetPath, { recursive: true, force: true });
  }
}

function toSnapshotRelPath(absPath) {
  const relToHome = path.relative(HOME_DIR, absPath);
  if (relToHome && !relToHome.startsWith('..') && !path.isAbsolute(relToHome)) {
    return path.join('snapshot', 'HOME', relToHome);
  }
  const parsed = path.parse(absPath);
  return path.join('snapshot', 'ROOT', absPath.slice(parsed.root.length));
}

function hashDirectory(rootDir) {
  const fileHashes = new Map();
  let latestMtimeMs = 0;

  function walk(currDir, relPrefix) {
    const entries = fs.readdirSync(currDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (IGNORE_NAMES.has(entry.name) || entry.name === '.git') continue;
      const full = path.join(currDir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const lst = fs.lstatSync(full);

      if (lst.isSymbolicLink()) {
        const target = fs.readlinkSync(full);
        const h = crypto.createHash('sha256').update(`symlink:${target}`).digest('hex');
        fileHashes.set(rel, h);
        if (lst.mtimeMs > latestMtimeMs) latestMtimeMs = lst.mtimeMs;
      } else if (lst.isDirectory()) {
        walk(full, rel);
      } else if (lst.isFile()) {
        const buf = fs.readFileSync(full);
        const h = crypto.createHash('sha256').update(buf).digest('hex');
        fileHashes.set(rel, h);
        if (lst.mtimeMs > latestMtimeMs) latestMtimeMs = lst.mtimeMs;
      }
    }
  }

  walk(rootDir, '');
  const master = crypto.createHash('sha256');
  const keys = [...fileHashes.keys()].sort();
  for (const k of keys) {
    master.update(`${k}\0${fileHashes.get(k)}\n`);
  }
  return {
    hash: master.digest('hex'),
    fileHashes,
    fileCount: keys.length,
    latestMtimeMs,
  };
}

function diffFileMaps(mapA, mapB) {
  const keys = new Set([...mapA.keys(), ...mapB.keys()]);
  const diffs = [];
  for (const k of [...keys].sort()) {
    if (mapA.get(k) !== mapB.get(k)) diffs.push(k);
  }
  return diffs;
}

function formatDateShort(ms) {
  if (!ms) return 'unknown';
  return new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
}

function getManagedDirs(scope, baseRoot, customCanonical) {
  const defs = [
    { tool: 'agents', dir: path.join(baseRoot, '.agents', 'skills') },
    { tool: 'gemini', dir: path.join(baseRoot, '.gemini', 'skills') },
    { tool: 'claude', dir: path.join(baseRoot, '.claude', 'skills') },
    { tool: 'codex', dir: path.join(baseRoot, '.codex', 'skills') },
  ];

  const canonicalAbs = customCanonical
    ? path.resolve(expandHome(customCanonical))
    : path.resolve(defs[0].dir);

  const canonicalInDefs = defs.some((d) => path.resolve(d.dir) === canonicalAbs);
  if (!canonicalInDefs) {
    defs.unshift({ tool: 'canonical', dir: canonicalAbs });
  }

  return { canonicalAbs, defs };
}

function pointsToCanonical(dirPath, canonicalAbs) {
  const lst = lstatOrNull(dirPath);
  if (!lst || !lst.isSymbolicLink()) return false;
  const resolvedLink = path.resolve(path.dirname(dirPath), fs.readlinkSync(dirPath));
  if (resolvedLink === canonicalAbs) return true;
  try {
    if (fs.existsSync(dirPath) && fs.existsSync(canonicalAbs)) {
      return fs.realpathSync(dirPath) === fs.realpathSync(canonicalAbs);
    }
  } catch {
    return false;
  }
  return false;
}

function isInsideManagedDirs(realTarget, managedRealDirs) {
  const norm = realTarget.replace(/\\/g, '/');
  for (const d of managedRealDirs) {
    const prefix = d.replace(/\\/g, '/');
    if (norm === prefix || norm.startsWith(`${prefix}/`)) return true;
  }
  return false;
}

function cmdMerge(opts) {
  const scope = opts.scope;
  const baseRoot = scope === 'global' ? HOME_DIR : path.resolve(expandHome(opts.cwd));
  if (!fs.existsSync(baseRoot)) fail(`Target root directory does not exist: ${baseRoot}`);

  const { canonicalAbs, defs } = getManagedDirs(scope, baseRoot, opts.canonical);
  const priorityList = opts.priority
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  function priorityRank(tool) {
    const idx = priorityList.indexOf(tool);
    return idx === -1 ? 999 : idx;
  }

  const managedRealDirs = new Set();
  for (const d of defs) {
    if (fs.existsSync(d.dir)) {
      try {
        managedRealDirs.add(fs.realpathSync(d.dir));
      } catch {
        // ignore broken
      }
    }
  }

  const dirStates = [];
  const skillGroups = new Map();
  const looseFiles = [];
  const warnings = [];

  for (const def of defs) {
    const absDir = path.resolve(def.dir);
    const lst = lstatOrNull(absDir);
    const isCanonical = absDir === canonicalAbs;

    if (!lst) {
      dirStates.push({ ...def, absDir, isCanonical, state: 'missing' });
      continue;
    }

    if (lst.isSymbolicLink()) {
      const rawTarget = fs.readlinkSync(absDir);
      const alreadyLinked = !isCanonical && pointsToCanonical(absDir, canonicalAbs);
      dirStates.push({
        ...def,
        absDir,
        isCanonical,
        state: alreadyLinked ? 'already-linked' : 'symlink-other',
        linkTarget: rawTarget,
      });
      if (!alreadyLinked && !isCanonical) {
        warnings.push(
          `Existing symlink ${fmtPath(absDir, scope, baseRoot)} -> ${rawTarget} does not point to canonical; will be backed up and re-linked if selected.`,
        );
      }
      continue;
    }

    if (!lst.isDirectory()) {
      fail(`Expected directory or symlink at ${absDir}, found a regular file.`);
    }

    dirStates.push({ ...def, absDir, isCanonical, state: 'dir' });

    const entries = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (IGNORE_NAMES.has(entry.name)) continue;
      const entryPath = path.join(absDir, entry.name);
      const entryLstat = fs.lstatSync(entryPath);

      if (entryLstat.isSymbolicLink()) {
        const rawTarget = fs.readlinkSync(entryPath);
        if (!fs.existsSync(entryPath)) {
          warnings.push(`Broken symlink skipped: ${fmtPath(entryPath, scope, baseRoot)} -> ${rawTarget}`);
          continue;
        }
        const realTarget = fs.realpathSync(entryPath);
        const realStat = fs.statSync(realTarget);
        if (!realStat.isDirectory()) {
          looseFiles.push({ tool: def.tool, name: entry.name, absPath: entryPath, isSymlink: true, linkTarget: rawTarget });
          continue;
        }
        const external = !isInsideManagedDirs(realTarget, managedRealDirs);
        const digest = hashDirectory(realTarget);
        if (!skillGroups.has(entry.name)) skillGroups.set(entry.name, []);
        skillGroups.get(entry.name).push({
          name: entry.name,
          tool: def.tool,
          isCanonical,
          entryPath,
          realPath: realTarget,
          isSymlink: true,
          linkTarget: rawTarget,
          externalSymlink: external,
          ...digest,
        });
      } else if (entryLstat.isDirectory()) {
        const realTarget = fs.realpathSync(entryPath);
        const digest = hashDirectory(realTarget);
        if (!skillGroups.has(entry.name)) skillGroups.set(entry.name, []);
        skillGroups.get(entry.name).push({
          name: entry.name,
          tool: def.tool,
          isCanonical,
          entryPath,
          realPath: realTarget,
          isSymlink: false,
          linkTarget: null,
          externalSymlink: false,
          ...digest,
        });
      } else if (entryLstat.isFile()) {
        looseFiles.push({ tool: def.tool, name: entry.name, absPath: entryPath, isSymlink: false, linkTarget: null });
      }
    }
  }

  const skillPlans = [];
  let unresolvedConflictCount = 0;

  for (const skillName of [...skillGroups.keys()].sort()) {
    const rawItems = skillGroups.get(skillName);

    const byRealPath = new Map();
    for (const item of rawItems) {
      const prev = byRealPath.get(item.realPath);
      if (!prev) {
        byRealPath.set(item.realPath, { ...item, seenInTools: [item.tool] });
      } else {
        prev.seenInTools.push(item.tool);
        if (prev.isSymlink && !item.isSymlink) {
          byRealPath.set(item.realPath, { ...item, seenInTools: prev.seenInTools });
        }
      }
    }

    const physicalCopies = [...byRealPath.values()];

    const byHash = new Map();
    for (const copy of physicalCopies) {
      if (!byHash.has(copy.hash)) byHash.set(copy.hash, []);
      byHash.get(copy.hash).push(copy);
    }

    const allToolsLabel = [...new Set(rawItems.map((i) => i.tool))].join(',');

    function pickBest(copies, mode) {
      return [...copies].sort((a, b) => {
        if (mode === 'prefer-newest') {
          if (b.latestMtimeMs !== a.latestMtimeMs) return b.latestMtimeMs - a.latestMtimeMs;
        }
        if (a.isCanonical !== b.isCanonical) return a.isCanonical ? -1 : 1;
        return priorityRank(a.tool) - priorityRank(b.tool);
      })[0];
    }

    if (byHash.size === 1) {
      const winner = pickBest(physicalCopies, 'prefer-priority');
      const status =
        rawItems.length === 1
          ? winner.externalSymlink
            ? 'external-link'
            : 'unique'
          : physicalCopies.length === 1
            ? 'already-shared'
            : 'dedupe-identical';

      skillPlans.push({
        name: skillName,
        sources: allToolsLabel,
        status,
        action: winner.externalSymlink ? `preserve symlink -> ${winner.linkTarget}` : `keep (${winner.tool})`,
        detail: `${winner.fileCount} files`,
        outputs: [{ destName: skillName, source: winner }],
      });
    } else {
      const representatives = [...byHash.values()].map((group) => pickBest(group, 'prefer-priority'));
      const winner = pickBest(representatives, opts.onConflict === 'prefer-newest' ? 'prefer-newest' : 'prefer-priority');
      const others = representatives.filter((r) => r !== winner);

      const diffSet = new Set();
      for (const other of others) {
        for (const f of diffFileMaps(winner.fileHashes, other.fileHashes)) diffSet.add(f);
      }
      const diffArr = [...diffSet];
      const diffPreview = diffArr.slice(0, 3).join(', ') + (diffArr.length > 3 ? ` (+${diffArr.length - 3})` : '');
      const mtimeInfo = representatives
        .map((r) => `${r.tool}:${formatDateShort(r.latestMtimeMs)}`)
        .join(' vs ');

      if (opts.onConflict === 'abort') {
        unresolvedConflictCount += 1;
        skillPlans.push({
          name: skillName,
          sources: allToolsLabel,
          status: 'CONFLICT',
          action: 'BLOCKED (choose --on-conflict)',
          detail: `diff: ${diffPreview} | ${mtimeInfo}`,
          outputs: [],
        });
      } else if (opts.onConflict === 'keep-both') {
        const outputs = [{ destName: skillName, source: winner }];
        const renamed = [];
        for (const other of others) {
          const altName = `${skillName}__from-${other.tool}`;
          outputs.push({ destName: altName, source: other });
          renamed.push(altName);
        }
        skillPlans.push({
          name: skillName,
          sources: allToolsLabel,
          status: 'conflict-keep-both',
          action: `keep ${winner.tool} + save ${renamed.join(', ')}`,
          detail: `diff: ${diffPreview}`,
          outputs,
        });
      } else {
        skillPlans.push({
          name: skillName,
          sources: allToolsLabel,
          status: `conflict-${opts.onConflict}`,
          action: `keep ${winner.tool} (drop ${others.map((o) => o.tool).join(',')})`,
          detail: `diff: ${diffPreview} | ${mtimeInfo}`,
          outputs: [{ destName: skillName, source: winner }],
        });
      }
    }
  }

  const linkPlan = [];
  for (const ds of dirStates) {
    if (ds.isCanonical) continue;
    const relLink = path.relative(path.dirname(ds.absDir), canonicalAbs);

    let shouldLink = false;
    if (opts.link === 'all') {
      shouldLink = true;
    } else if (opts.link === 'claude-only') {
      shouldLink = ds.tool === 'claude';
    } else {
      shouldLink =
        ds.state !== 'missing' ||
        (ds.tool === 'claude' && fs.existsSync(path.dirname(ds.absDir)));
    }

    if (shouldLink) {
      linkPlan.push({
        ...ds,
        op: ds.state === 'already-linked' ? 'keep-link' : 'create-link',
        relLink,
      });
    } else if (ds.state !== 'missing') {
      linkPlan.push({
        ...ds,
        op: 'remove-migrated',
        relLink: null,
      });
    }
  }

  if (scope === 'global' && opts.link === 'claude-only') {
    warnings.push(
      'Global mode with --link claude-only will remove ~/.gemini/skills (breaking ~/.gemini/skills/context-slim/... script paths). Prefer --link existing or --link all for global scope.',
    );
  }

  const execute = Boolean(opts.yes && !opts.dryRun);
  const modeHeader = execute ? 'EXECUTING MERGE' : 'PREVIEW ONLY (read-only, no files modified)';

  process.stdout.write(`# Merge & Deduplicate Skills — ${modeHeader}\n\n`);
  process.stdout.write(`- **Scope**: \`${scope}\` (\`${baseRoot}\`)\n`);
  process.stdout.write(`- **Canonical Target**: \`${fmtPath(canonicalAbs, scope, baseRoot)}\`\n`);
  process.stdout.write(`- **Link Mode**: \`${opts.link}\` | **Conflict Policy**: \`${opts.onConflict}\`\n`);
  process.stdout.write(`- **Detected Directories**:\n`);
  for (const ds of dirStates) {
    const tag = ds.isCanonical ? ' (canonical)' : '';
    const extra = ds.linkTarget ? ` -> \`${ds.linkTarget}\`` : '';
    process.stdout.write(`  - \`${fmtPath(ds.absDir, scope, baseRoot)}\`: ${ds.state}${tag}${extra}\n`);
  }

  if (warnings.length > 0) {
    process.stdout.write('\n## Warnings\n');
    for (const w of warnings) process.stdout.write(`- ⚠️ ${w}\n`);
  }

  process.stdout.write('\n## Skill Merge Plan\n');
  if (skillPlans.length === 0) {
    process.stdout.write('_No skill directories found across scanned paths._\n');
  } else {
    process.stdout.write('| Skill | Sources | Status | Action | Details |\n');
    process.stdout.write('| :--- | :--- | :--- | :--- | :--- |\n');
    for (const p of skillPlans) {
      process.stdout.write(`| \`${p.name}\` | ${p.sources} | ${p.status} | ${p.action} | ${p.detail} |\n`);
    }
  }

  if (looseFiles.length > 0) {
    process.stdout.write('\n## Loose Files (Preserved into Canonical)\n');
    for (const f of looseFiles) {
      process.stdout.write(`- \`${fmtPath(f.absPath, scope, baseRoot)}\` (from ${f.tool})\n`);
    }
  }

  process.stdout.write('\n## Directory Symlink Plan\n');
  for (const lp of linkPlan) {
    if (lp.op === 'keep-link') {
      process.stdout.write(`- [keep] \`${fmtPath(lp.absDir, scope, baseRoot)}\` -> \`${lp.relLink}\`\n`);
    } else if (lp.op === 'create-link') {
      process.stdout.write(`- [symlink] \`${fmtPath(lp.absDir, scope, baseRoot)}\` -> \`${lp.relLink}\` (replaces ${lp.state})\n`);
    } else {
      process.stdout.write(`- [remove-after-backup] \`${fmtPath(lp.absDir, scope, baseRoot)}\` (Antigravity/Codex read canonical directly)\n`);
    }
  }

  if (unresolvedConflictCount > 0) {
    process.stdout.write(
      `\n⚠️ Found ${unresolvedConflictCount} content conflict(s). Execution is blocked under --on-conflict abort.\n` +
      `Choose one of the following strategies to resolve safely:\n` +
      `  1. Keep both versions (safest, zero data loss):\n` +
      `     node ~/.gemini/skills/context-slim/scripts/merge-skills.mjs --scope ${scope} --link ${opts.link} --on-conflict keep-both --yes\n` +
      `  2. Keep newest edited version:\n` +
      `     node ~/.gemini/skills/context-slim/scripts/merge-skills.mjs --scope ${scope} --link ${opts.link} --on-conflict prefer-newest --yes\n` +
      `  3. Keep by tool priority (${opts.priority}):\n` +
      `     node ~/.gemini/skills/context-slim/scripts/merge-skills.mjs --scope ${scope} --link ${opts.link} --on-conflict prefer-priority --yes\n`,
    );
    if (execute) process.exit(1);
    return;
  }

  if (!execute) {
    process.stdout.write(
      `\n✅ Preview complete with 0 unresolved conflicts. To back up and apply, run:\n` +
      `node ~/.gemini/skills/context-slim/scripts/merge-skills.mjs --scope ${scope} --link ${opts.link} --on-conflict ${opts.onConflict} --yes\n`,
    );
    return;
  }

  const sessionId = makeSessionId();
  const sessionDir = path.join(BACKUP_ROOT, sessionId);
  const manifestPath = path.join(sessionDir, 'manifest.json');
  const manifest = {
    id: sessionId,
    kind: 'merge-skills',
    scope,
    baseRoot,
    canonicalDir: canonicalAbs,
    createdAt: new Date().toISOString(),
    backups: [],
    archives: [],
    directories: [],
  };

  fs.mkdirSync(sessionDir, { recursive: true });
  for (const ds of dirStates) {
    const entry = {
      tool: ds.tool,
      originalPath: ds.absDir,
      isCanonical: ds.isCanonical,
      originalType: ds.state === 'missing' ? 'missing' : ds.state === 'dir' ? 'dir' : 'symlink',
      originalLinkTarget: ds.linkTarget || null,
      snapshotRelPath: null,
    };
    if (entry.originalType === 'dir') {
      const snapRel = toSnapshotRelPath(ds.absDir);
      const snapAbs = path.join(sessionDir, snapRel);
      fs.mkdirSync(path.dirname(snapAbs), { recursive: true });
      fs.cpSync(ds.absDir, snapAbs, { recursive: true, force: true, verbatimSymlinks: true });
      entry.snapshotRelPath = snapRel;
    }
    manifest.directories.push(entry);
  }
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  const canonicalParent = path.dirname(canonicalAbs);
  fs.mkdirSync(canonicalParent, { recursive: true });
  const stagingDir = path.join(canonicalParent, `.skills-staging-${sessionId}`);

  try {
    fs.mkdirSync(stagingDir, { recursive: true });

    for (const plan of skillPlans) {
      for (const out of plan.outputs) {
        const dest = path.join(stagingDir, out.destName);
        if (out.source.externalSymlink) {
          fs.symlinkSync(out.source.linkTarget, dest);
        } else {
          fs.cpSync(out.source.realPath, dest, { recursive: true, force: true, verbatimSymlinks: true });
        }
      }
    }

    const seenLoose = new Set();
    for (const f of looseFiles) {
      let targetName = f.name;
      if (seenLoose.has(targetName)) {
        targetName = `${f.tool}__${f.name}`;
      }
      seenLoose.add(targetName);
      const dest = path.join(stagingDir, targetName);
      if (f.isSymlink) {
        fs.symlinkSync(f.linkTarget, dest);
      } else {
        fs.copyFileSync(f.absPath, dest);
      }
    }
  } catch (err) {
    removeEntrySafe(stagingDir);
    fail(`Staging failed before modifying original directories (nothing changed): ${err.message}`);
  }

  const oldCanonicalTmp = path.join(canonicalParent, `.skills-old-${sessionId}`);
  let hadOldCanonical = false;
  if (lstatOrNull(canonicalAbs)) {
    fs.renameSync(canonicalAbs, oldCanonicalTmp);
    hadOldCanonical = true;
  }

  try {
    fs.renameSync(stagingDir, canonicalAbs);
  } catch (err) {
    if (hadOldCanonical && lstatOrNull(oldCanonicalTmp)) {
      fs.renameSync(oldCanonicalTmp, canonicalAbs);
    }
    removeEntrySafe(stagingDir);
    fail(`Failed to swap canonical directory: ${err.message}`);
  }

  if (hadOldCanonical) {
    removeEntrySafe(oldCanonicalTmp);
  }

  for (const lp of linkPlan) {
    if (lp.op === 'keep-link') continue;
    removeEntrySafe(lp.absDir);
    if (lp.op === 'create-link') {
      fs.mkdirSync(path.dirname(lp.absDir), { recursive: true });
      fs.symlinkSync(lp.relLink, lp.absDir);
    }
  }

  manifest.completedAt = new Date().toISOString();
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  process.stdout.write(`\n✅ Merge complete!\n`);
  process.stdout.write(`- **Session ID**: \`${sessionId}\`\n`);
  process.stdout.write(`- **Backup Dir**: \`${sessionDir}\`\n`);
  process.stdout.write(`- **Rollback Command**:\n  node ~/.gemini/skills/context-slim/scripts/merge-skills.mjs rollback --id ${sessionId}\n`);
}

function listMergeSessions() {
  if (!fs.existsSync(BACKUP_ROOT)) return [];
  return fs
    .readdirSync(BACKUP_ROOT, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.startsWith('merge-'))
    .filter((e) => fs.existsSync(path.join(BACKUP_ROOT, e.name, 'manifest.json')))
    .map((e) => e.name)
    .sort()
    .reverse();
}

function cmdRollback(opts) {
  let sessionId = opts.id;
  if (!sessionId && opts.latest) {
    const sessions = listMergeSessions();
    if (sessions.length === 0) fail('No merge-* backup sessions found in ~/.gemini/backups/.');
    sessionId = sessions[0];
  }
  if (!sessionId) fail('rollback requires --id <session-id> or --latest.');
  validateSessionId(sessionId);

  const sessionDir = path.join(BACKUP_ROOT, sessionId);
  const manifestPath = path.join(sessionDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) fail(`Manifest not found: ${manifestPath}`);

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest.kind !== 'merge-skills') {
    fail(`Session "${sessionId}" is not a merge-skills backup. Use apply-slim.mjs rollback instead.`);
  }

  process.stdout.write(`${opts.dryRun ? '[DRY RUN] ' : ''}Rolling back merge session: ${sessionId}\n`);

  const ordered = [...(manifest.directories || [])].sort((a, b) => (a.isCanonical === b.isCanonical ? 0 : a.isCanonical ? 1 : -1));

  for (const item of ordered) {
    const p = item.originalPath;
    if (!opts.dryRun) {
      removeEntrySafe(p);
    }
    if (item.originalType === 'missing') {
      process.stdout.write(`- [remove] ${p} (did not exist before merge)\n`);
    } else if (item.originalType === 'symlink') {
      if (!opts.dryRun) {
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.symlinkSync(item.originalLinkTarget, p);
      }
      process.stdout.write(`- [restore-symlink] ${p} -> ${item.originalLinkTarget}\n`);
    } else if (item.originalType === 'dir') {
      const snapAbs = path.join(sessionDir, item.snapshotRelPath);
      if (!fs.existsSync(snapAbs)) {
        process.stderr.write(`Warning: Missing snapshot for ${p}: ${snapAbs}\n`);
        continue;
      }
      if (!opts.dryRun) {
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.cpSync(snapAbs, p, { recursive: true, force: true, verbatimSymlinks: true });
      }
      process.stdout.write(`- [restore-dir] ${snapAbs} -> ${p}\n`);
    }
  }

  process.stdout.write(`\nRollback complete (backup snapshot preserved at ${sessionDir}).\n`);
}

function cmdList() {
  const sessions = listMergeSessions();
  process.stdout.write('## Merge Backup Sessions (~/.gemini/backups/merge-*)\n');
  if (sessions.length === 0) {
    process.stdout.write('- (none)\n');
    return;
  }
  for (const id of sessions) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(BACKUP_ROOT, id, 'manifest.json'), 'utf8'));
      process.stdout.write(`- ${id} | scope: ${m.scope} | root: ${m.baseRoot} | created: ${m.createdAt}\n`);
    } catch {
      process.stdout.write(`- ${id} | (unreadable manifest)\n`);
    }
  }
}

function main() {
  let parsed;
  try {
    parsed = parseArgs({
      options: {
        scope: { type: 'string', short: 's', default: 'workspace' },
        cwd: { type: 'string', short: 'c', default: process.cwd() },
        canonical: { type: 'string' },
        link: { type: 'string', short: 'l', default: 'existing' },
        'on-conflict': { type: 'string', default: 'abort' },
        priority: { type: 'string', default: 'agents,gemini,claude,codex' },
        yes: { type: 'boolean', short: 'y', default: false },
        'dry-run': { type: 'boolean', short: 'n', default: false },
        id: { type: 'string', short: 'i' },
        latest: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (err) {
    fail(`${err.message}\nRun with --help for usage.`);
  }

  const { values, positionals } = parsed;
  if (values.help) {
    process.stdout.write(HELP_TEXT);
    process.exit(0);
  }

  const cmd = positionals[0] || 'merge';
  if (!['workspace', 'global'].includes(values.scope)) {
    fail(`Invalid --scope "${values.scope}". Allowed: workspace | global`);
  }
  if (!VALID_LINK_MODES.includes(values.link)) {
    fail(`Invalid --link "${values.link}". Allowed: ${VALID_LINK_MODES.join(' | ')}`);
  }
  if (!VALID_CONFLICT_MODES.includes(values['on-conflict'])) {
    fail(`Invalid --on-conflict "${values['on-conflict']}". Allowed: ${VALID_CONFLICT_MODES.join(' | ')}`);
  }

  const opts = {
    scope: values.scope,
    cwd: values.cwd,
    canonical: values.canonical,
    link: values.link,
    onConflict: values['on-conflict'],
    priority: values.priority,
    yes: values.yes,
    dryRun: values['dry-run'],
    id: values.id,
    latest: values.latest,
  };

  switch (cmd) {
    case 'merge':
      cmdMerge(opts);
      break;
    case 'rollback':
      cmdRollback(opts);
      break;
    case 'list':
      cmdList();
      break;
    default:
      fail(`Unknown command "${cmd}". Use merge | rollback | list (or --help).`);
  }
}

main();
