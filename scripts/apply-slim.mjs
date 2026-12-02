#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { parseArgs } from 'node:util';

const HOME_DIR = path.resolve(os.homedir());
const GEMINI_HOME = path.join(HOME_DIR, '.gemini');
const BACKUP_ROOT = path.resolve(path.join(GEMINI_HOME, 'backups'));
const ARCHIVE_ROOT = path.resolve(path.join(GEMINI_HOME, 'skills-archived'));
const MS_PER_DAY = 24 * 60 * 60 * 1000;

const HELP_TEXT = `Usage: apply-slim.mjs <command> [options] [targets...]

Zero-dependency Phase-2 executor for context-slim (Antigravity, Claude Code, Codex CLI).
Supports path-preserving backups, cross-tool skill archiving, single-skill restore,
full session rollback, and safe age-based pruning.

Commands:
  backup <paths...>             Back up files/dirs into ~/.gemini/backups/<session-id>/
  archive-skill <dirs...>       Move skill dir(s) to ~/.gemini/skills-archived/ and log in manifest
  restore-skill <names|paths>   Restore specific archived skill(s) back to original path (or --to)
  rollback                      Restore all backed-up files and archived skills from a session
  prune                         Preview or delete backups/archived skills older than --days
  list                          List backup sessions and archived skills with age & origin

Options:
  -i, --id <session-id>         Session ID to reuse (backup/archive-skill) or restore (rollback)
  -l, --latest                  Restore the latest backup session (rollback only)
      --to <dest-path>          Custom destination path for a single skill (restore-skill only)
  -d, --days <number>           Age threshold in days for prune (default: "14")
  -t, --target <scope>          Prune target: all | backups | archives (default: "all")
  -y, --yes                     Confirm destructive deletion in prune (omit for safe preview)
  -n, --dry-run                 Preview actions without modifying the filesystem
  -f, --force                   Overwrite existing destination when restoring a skill
  -h, --help                    Show this help message and exit

Examples:
  apply-slim.mjs backup ~/.gemini/GEMINI.md ~/.claude/CLAUDE.md ~/.codex/AGENTS.md
  apply-slim.mjs archive-skill --id slim-20261202-053000 ~/.claude/skills/old-skill
  apply-slim.mjs restore-skill claude__old-skill
  apply-slim.mjs restore-skill claude__old-skill --to ~/.claude/skills/old-skill --force
  apply-slim.mjs rollback --latest --dry-run
  apply-slim.mjs prune --days 14 --target all
  apply-slim.mjs prune --days 14 --target archives --yes
  apply-slim.mjs list
`;

function fail(msg) {
  process.stderr.write(`Error: ${msg}\n`);
  process.exit(1);
}

function expandHome(inputPath) {
  if (!inputPath) return '';
  if (inputPath === '~') return HOME_DIR;
  if (inputPath.startsWith('~/')) return path.join(HOME_DIR, inputPath.slice(2));
  return inputPath;
}

function makeSessionId() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `slim-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function validateSessionId(id) {
  if (!/^[a-zA-Z0-9._-]+$/.test(id)) {
    fail(`Invalid session ID "${id}". Only alphanumeric characters, ".", "_", and "-" are allowed.`);
  }
}

function toSnapshotRelPath(absPath) {
  const relToHome = path.relative(HOME_DIR, absPath);
  if (relToHome && !relToHome.startsWith('..') && !path.isAbsolute(relToHome)) {
    return path.join('snapshot', 'HOME', relToHome);
  }
  const parsed = path.parse(absPath);
  const withoutRoot = absPath.slice(parsed.root.length);
  return path.join('snapshot', 'ROOT', withoutRoot);
}

function inferArchiveTag(absPath) {
  const norm = absPath.replace(/\\/g, '/');
  if (norm.includes('/.gemini/')) return 'gemini';
  if (norm.includes('/.claude/')) return 'claude';
  if (norm.includes('/.codex/')) return 'codex';
  if (norm.includes('/.agents/')) return 'agents';
  return 'workspace';
}

function isProtectedPath(absPath) {
  const norm = absPath.replace(/\\/g, '/').replace(/\/+$/, '');
  const home = HOME_DIR.replace(/\\/g, '/').replace(/\/+$/, '');
  const base = path.basename(norm);

  if (norm === '' || norm === '/' || norm === home) {
    return 'Refusing to touch root or HOME directory';
  }
  const protectedRoots = [
    `${home}/.gemini`,
    `${home}/.claude`,
    `${home}/.codex`,
    `${home}/.agents`,
    BACKUP_ROOT.replace(/\\/g, '/'),
    ARCHIVE_ROOT.replace(/\\/g, '/'),
  ];
  if (protectedRoots.includes(norm)) {
    return `Refusing to touch core root directory "${norm}"`;
  }
  if (norm.endsWith('/skills/context-slim') || norm.includes('/skills/context-slim/')) {
    return 'Refusing to archive or alter context-slim itself';
  }
  const containerDirs = [
    'skills',
    'commands',
    'prompts',
    'rules',
    'agents',
    'subagents',
    'output-styles',
    '.gemini',
    '.claude',
    '.codex',
    '.agents',
    '.agent',
  ];
  if (containerDirs.includes(base)) {
    return `Refusing to target container directory "${base}" instead of an individual skill folder`;
  }
  return null;
}

function pathExistsLstat(targetPath) {
  try {
    fs.lstatSync(targetPath);
    return true;
  } catch {
    return false;
  }
}

function removeEntrySafe(targetPath) {
  const lstat = fs.lstatSync(targetPath);
  if (lstat.isSymbolicLink()) {
    fs.unlinkSync(targetPath);
  } else {
    fs.rmSync(targetPath, { recursive: true, force: true });
  }
}

function movePathSafe(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try {
    fs.renameSync(src, dest);
  } catch (err) {
    if (err.code === 'EXDEV') {
      const lstat = fs.lstatSync(src);
      if (lstat.isSymbolicLink()) {
        const linkTarget = fs.readlinkSync(src);
        fs.symlinkSync(linkTarget, dest);
        fs.unlinkSync(src);
      } else {
        fs.cpSync(src, dest, { recursive: true, force: true });
        fs.rmSync(src, { recursive: true, force: true });
      }
    } else {
      throw err;
    }
  }
}

function loadOrInitManifest(sessionId) {
  validateSessionId(sessionId);
  const sessionDir = path.join(BACKUP_ROOT, sessionId);
  const manifestPath = path.join(sessionDir, 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    const data = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    return { sessionDir, manifestPath, manifest: data, existed: true };
  }
  return {
    sessionDir,
    manifestPath,
    manifest: {
      id: sessionId,
      createdAt: new Date().toISOString(),
      backups: [],
      archives: [],
    },
    existed: false,
  };
}

function saveManifest(sessionDir, manifestPath, manifest) {
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
}

function listSessionDirs() {
  if (!fs.existsSync(BACKUP_ROOT)) return [];
  return fs
    .readdirSync(BACKUP_ROOT, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(BACKUP_ROOT, e.name, 'manifest.json')))
    .map((e) => e.name)
    .sort()
    .reverse();
}

function buildArchiveIndex() {
  const index = new Map();
  for (const sessionId of listSessionDirs()) {
    const sessionDir = path.join(BACKUP_ROOT, sessionId);
    const manifestPath = path.join(sessionDir, 'manifest.json');
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch {
      continue;
    }
    const archives = manifest.archives || [];
    for (let i = archives.length - 1; i >= 0; i -= 1) {
      const entry = archives[i];
      if (!entry || !entry.archivedPath) continue;
      const key = path.resolve(entry.archivedPath);
      const prev = index.get(key);
      if (!prev || (prev.entry.restoredAt && !entry.restoredAt)) {
        index.set(key, { sessionId, sessionDir, manifestPath, manifest, entryIndex: i, entry });
      }
    }
  }
  return index;
}

function formatAgeDays(timestampMs) {
  const days = Math.max(0, (Date.now() - timestampMs) / MS_PER_DAY);
  return `${days.toFixed(1)}d`;
}

function formatDisplayHome(absPath) {
  return absPath.startsWith(HOME_DIR) ? '~' + absPath.slice(HOME_DIR.length) : absPath;
}

function cmdBackup(targets, opts) {
  if (targets.length === 0) fail('backup requires at least one file or directory path.');

  const sessionId = opts.id || makeSessionId();
  const { sessionDir, manifestPath, manifest } = loadOrInitManifest(sessionId);
  const existingOriginals = new Set(manifest.backups.map((b) => b.originalPath));

  const results = [];
  for (const rawTarget of targets) {
    const absPath = path.resolve(expandHome(rawTarget));
    if (!fs.existsSync(absPath)) {
      fail(`Target does not exist: ${absPath}`);
    }
    if (absPath.startsWith(BACKUP_ROOT)) {
      fail(`Refusing to back up a path inside ~/.gemini/backups/: ${absPath}`);
    }
    if (existingOriginals.has(absPath)) {
      results.push({ status: 'skipped (already backed up in this session)', path: absPath });
      continue;
    }

    const stat = fs.statSync(absPath);
    const snapshotRelPath = toSnapshotRelPath(absPath);
    const snapshotAbsPath = path.join(sessionDir, snapshotRelPath);

    if (!opts.dryRun) {
      fs.mkdirSync(path.dirname(snapshotAbsPath), { recursive: true });
      fs.cpSync(absPath, snapshotAbsPath, { recursive: true, force: true });
      manifest.backups.push({
        originalPath: absPath,
        snapshotRelPath,
        isDir: stat.isDirectory(),
        backedUpAt: new Date().toISOString(),
      });
      existingOriginals.add(absPath);
    }

    results.push({
      status: opts.dryRun ? 'dry-run backup' : 'backed up',
      path: absPath,
      dest: snapshotAbsPath,
    });
  }

  if (!opts.dryRun) {
    saveManifest(sessionDir, manifestPath, manifest);
  }

  process.stdout.write(`Session ID: ${sessionId}\n`);
  process.stdout.write(`Backup Dir: ${sessionDir}\n`);
  for (const r of results) {
    process.stdout.write(`- [${r.status}] ${r.path}${r.dest ? ` -> ${r.dest}` : ''}\n`);
  }
  process.stdout.write(`\nRollback Command:\nnode ~/.gemini/skills/context-slim/scripts/apply-slim.mjs rollback --id ${sessionId}\n`);
}

function cmdArchiveSkill(targets, opts) {
  if (targets.length === 0) fail('archive-skill requires at least one skill directory path.');

  const sessionId = opts.id || makeSessionId();
  const { sessionDir, manifestPath, manifest } = loadOrInitManifest(sessionId);

  const results = [];
  for (const rawTarget of targets) {
    const absPath = path.resolve(expandHome(rawTarget));
    const guardErr = isProtectedPath(absPath);
    if (guardErr) fail(`${guardErr}: ${absPath}`);

    let lstat;
    try {
      lstat = fs.lstatSync(absPath);
    } catch {
      fail(`Skill directory does not exist: ${absPath}`);
    }
    if (!lstat.isDirectory() && !lstat.isSymbolicLink()) {
      fail(`archive-skill expects a skill directory (or symlink to one), not a regular file: ${absPath}`);
    }
    if (absPath.startsWith(ARCHIVE_ROOT)) {
      fail(`Skill is already inside ~/.gemini/skills-archived/: ${absPath}`);
    }

    const tag = inferArchiveTag(absPath);
    const skillName = path.basename(absPath);
    let destPath = path.join(ARCHIVE_ROOT, `${tag}__${skillName}`);
    if (pathExistsLstat(destPath)) {
      destPath = path.join(ARCHIVE_ROOT, `${tag}__${skillName}-${sessionId}`);
    }

    if (!opts.dryRun) {
      movePathSafe(absPath, destPath);
      manifest.archives.push({
        originalPath: absPath,
        archivedPath: destPath,
        sourceTool: tag,
        wasSymlink: lstat.isSymbolicLink(),
        archivedAt: new Date().toISOString(),
      });
    }

    results.push({
      status: opts.dryRun ? 'dry-run archive' : 'archived',
      from: absPath,
      to: destPath,
    });
  }

  if (!opts.dryRun) {
    saveManifest(sessionDir, manifestPath, manifest);
  }

  process.stdout.write(`Session ID: ${sessionId}\n`);
  for (const r of results) {
    process.stdout.write(`- [${r.status}] ${r.from} -> ${r.to}\n`);
  }
  process.stdout.write(`\nRollback Command:\nnode ~/.gemini/skills/context-slim/scripts/apply-slim.mjs rollback --id ${sessionId}\n`);
}

function resolveArchivedSkillInput(rawInput) {
  const expanded = expandHome(rawInput);
  if (!rawInput.includes('/') && !rawInput.includes('\\')) {
    return path.resolve(path.join(ARCHIVE_ROOT, expanded));
  }
  return path.resolve(expanded);
}

function cmdRestoreSkill(targets, opts) {
  if (targets.length === 0) {
    fail('restore-skill requires at least one archived skill name or path. Run "list" to view archived skills.');
  }
  if (opts.to && targets.length > 1) {
    fail('--to can only be used when restoring a single skill.');
  }

  const archiveIndex = buildArchiveIndex();
  const modifiedManifests = new Map();

  process.stdout.write(`${opts.dryRun ? '[DRY RUN] ' : ''}Restoring individual skill(s):\n`);

  for (const rawTarget of targets) {
    const absArchived = resolveArchivedSkillInput(rawTarget);

    if (path.dirname(absArchived) !== ARCHIVE_ROOT) {
      fail(`Target must be a direct entry inside ~/.gemini/skills-archived/: ${absArchived}`);
    }
    if (!pathExistsLstat(absArchived)) {
      fail(`Archived skill not found: ${absArchived}`);
    }

    const record = archiveIndex.get(absArchived);
    let destPath;
    if (opts.to) {
      destPath = path.resolve(expandHome(opts.to));
    } else if (record && record.entry.originalPath) {
      destPath = path.resolve(record.entry.originalPath);
    } else {
      fail(
        `No manifest record found for "${path.basename(absArchived)}" (its backup session may have been pruned or it was moved manually).\n` +
        `Specify destination explicitly with: --to <original-skill-path>`,
      );
    }

    const guardErr = isProtectedPath(destPath);
    if (guardErr) fail(`${guardErr}: ${destPath}`);

    if (pathExistsLstat(destPath)) {
      if (!opts.force) {
        fail(`Destination already exists: ${destPath}\nRe-run with --force to overwrite.`);
      }
      if (!opts.dryRun) {
        removeEntrySafe(destPath);
      }
    }

    if (!opts.dryRun) {
      movePathSafe(absArchived, destPath);
      if (record) {
        record.entry.restoredAt = new Date().toISOString();
        record.entry.restoredTo = destPath;
        modifiedManifests.set(record.manifestPath, record);
      }
    }

    const originNote = record ? ` (from session ${record.sessionId})` : ' (custom --to)';
    process.stdout.write(`- [${opts.dryRun ? 'dry-run restore' : 'restored'}] ${formatDisplayHome(absArchived)} -> ${formatDisplayHome(destPath)}${originNote}\n`);
  }

  if (!opts.dryRun) {
    for (const rec of modifiedManifests.values()) {
      saveManifest(rec.sessionDir, rec.manifestPath, rec.manifest);
    }
  }
}

function cmdRollback(opts) {
  let sessionId = opts.id;
  if (!sessionId && opts.latest) {
    const sessions = listSessionDirs();
    if (sessions.length === 0) fail('No backup sessions found in ~/.gemini/backups/.');
    sessionId = sessions[0];
  }
  if (!sessionId) {
    fail('rollback requires either --id <session-id> or --latest.');
  }

  validateSessionId(sessionId);
  const sessionDir = path.join(BACKUP_ROOT, sessionId);
  const manifestPath = path.join(sessionDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    fail(`Manifest not found for session "${sessionId}": ${manifestPath}`);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  process.stdout.write(`${opts.dryRun ? '[DRY RUN] ' : ''}Rolling back session: ${sessionId}\n`);

  const archives = [...(manifest.archives || [])].reverse();
  let manifestDirty = false;
  for (const item of archives) {
    if (!pathExistsLstat(item.archivedPath)) {
      if (item.restoredAt) {
        process.stdout.write(`- [skip] already restored individually (${item.restoredAt}): ${formatDisplayHome(item.originalPath)}\n`);
      } else {
        process.stderr.write(`Warning: Archived skill missing, cannot restore: ${item.archivedPath}\n`);
      }
      continue;
    }

    if (pathExistsLstat(item.originalPath)) {
      if (!opts.force) {
        fail(`Destination already exists when restoring archived skill: ${item.originalPath}\nRe-run with --force to overwrite.`);
      }
      if (!opts.dryRun) {
        removeEntrySafe(item.originalPath);
      }
    }
    if (!opts.dryRun) {
      movePathSafe(item.archivedPath, item.originalPath);
      item.restoredAt = new Date().toISOString();
      manifestDirty = true;
    }
    process.stdout.write(`- [unarchive] ${formatDisplayHome(item.archivedPath)} -> ${formatDisplayHome(item.originalPath)}\n`);
  }

  if (!opts.dryRun && manifestDirty) {
    saveManifest(sessionDir, manifestPath, manifest);
  }

  for (const item of manifest.backups || []) {
    const snapAbs = path.join(sessionDir, item.snapshotRelPath);
    if (!fs.existsSync(snapAbs)) {
      process.stderr.write(`Warning: Snapshot missing, cannot restore: ${snapAbs}\n`);
      continue;
    }
    if (!opts.dryRun) {
      fs.mkdirSync(path.dirname(item.originalPath), { recursive: true });
      fs.cpSync(snapAbs, item.originalPath, { recursive: true, force: true });
    }
    process.stdout.write(`- [restore] ${formatDisplayHome(snapAbs)} -> ${formatDisplayHome(item.originalPath)}\n`);
  }

  process.stdout.write(`\nRollback complete (backup snapshot preserved at ${formatDisplayHome(sessionDir)}).\n`);
}

function cmdPrune(opts) {
  const days = Number(opts.days);
  if (!Number.isFinite(days) || days < 0) {
    fail(`Invalid --days "${opts.days}". Provide a non-negative number (e.g., 14).`);
  }
  if (!['all', 'backups', 'archives'].includes(opts.target)) {
    fail(`Invalid --target "${opts.target}". Allowed: all | backups | archives`);
  }

  const archiveIndex = buildArchiveIndex();
  const cutoffMs = Date.now() - days * MS_PER_DAY;
  const executeDelete = Boolean(opts.yes && !opts.dryRun);

  const backupCandidates = [];
  if (opts.target === 'all' || opts.target === 'backups') {
    for (const sessionId of listSessionDirs()) {
      const sessionDir = path.join(BACKUP_ROOT, sessionId);
      const manifestPath = path.join(sessionDir, 'manifest.json');
      let tsMs = null;
      let tsSource = 'mtime';
      try {
        const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        const parsed = Date.parse(m.createdAt);
        if (Number.isFinite(parsed)) {
          tsMs = parsed;
          tsSource = 'manifest';
        }
      } catch {
        // Fallback to filesystem mtime
      }
      if (tsMs === null) {
        tsMs = fs.lstatSync(sessionDir).mtimeMs;
      }
      if (tsMs <= cutoffMs) {
        backupCandidates.push({ id: sessionId, absPath: sessionDir, tsMs, tsSource });
      }
    }
  }

  const archiveCandidates = [];
  if ((opts.target === 'all' || opts.target === 'archives') && fs.existsSync(ARCHIVE_ROOT)) {
    const entries = fs
      .readdirSync(ARCHIVE_ROOT, { withFileTypes: true })
      .filter((e) => e.isDirectory() || e.isSymbolicLink())
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const absPath = path.resolve(path.join(ARCHIVE_ROOT, entry.name));
      if (path.dirname(absPath) !== ARCHIVE_ROOT) continue;

      const record = archiveIndex.get(absPath);
      let tsMs = null;
      let tsSource = 'ctime';
      if (record && record.entry.archivedAt) {
        const parsed = Date.parse(record.entry.archivedAt);
        if (Number.isFinite(parsed)) {
          tsMs = parsed;
          tsSource = 'manifest';
        }
      }
      if (tsMs === null) {
        tsMs = fs.lstatSync(absPath).ctimeMs;
      }
      if (tsMs <= cutoffMs) {
        archiveCandidates.push({
          name: entry.name,
          absPath,
          tsMs,
          tsSource,
          origin: record?.entry?.originalPath || null,
        });
      }
    }
  }

  const totalCandidates = backupCandidates.length + archiveCandidates.length;
  const modeLabel = executeDelete ? 'EXECUTING PRUNE' : 'PREVIEW ONLY (no files deleted)';
  process.stdout.write(`=== ${modeLabel} | target=${opts.target} | older than ${days}d ===\n`);

  if (totalCandidates === 0) {
    process.stdout.write('Nothing eligible for pruning.\n');
    return;
  }

  if (backupCandidates.length > 0) {
    process.stdout.write('\n## Backup Sessions (~/.gemini/backups/)\n');
    for (const item of backupCandidates) {
      if (executeDelete) {
        removeEntrySafe(item.absPath);
      }
      process.stdout.write(
        `- [${executeDelete ? 'deleted' : 'would delete'}] ${item.id} (${formatAgeDays(item.tsMs)} old, via ${item.tsSource})\n`,
      );
    }
  }

  if (archiveCandidates.length > 0) {
    process.stdout.write('\n## Archived Skills (~/.gemini/skills-archived/)\n');
    for (const item of archiveCandidates) {
      if (executeDelete) {
        removeEntrySafe(item.absPath);
      }
      const originStr = item.origin ? ` | origin: ${formatDisplayHome(item.origin)}` : '';
      process.stdout.write(
        `- [${executeDelete ? 'deleted' : 'would delete'}] ${item.name} (${formatAgeDays(item.tsMs)} old, via ${item.tsSource})${originStr}\n`,
      );
    }
  }

  if (!executeDelete) {
    process.stdout.write(
      `\nTo permanently delete these ${totalCandidates} item(s), re-run with --yes:\n` +
      `node ~/.gemini/skills/context-slim/scripts/apply-slim.mjs prune --days ${days} --target ${opts.target} --yes\n`,
    );
  } else {
    process.stdout.write(`\nPruned ${totalCandidates} item(s) successfully.\n`);
  }
}

function cmdList() {
  const archiveIndex = buildArchiveIndex();
  const sessions = listSessionDirs();

  process.stdout.write('## Backup Sessions (~/.gemini/backups/)\n');
  if (sessions.length === 0) {
    process.stdout.write('- (none)\n');
  } else {
    for (const id of sessions) {
      const sessionDir = path.join(BACKUP_ROOT, id);
      try {
        const m = JSON.parse(fs.readFileSync(path.join(sessionDir, 'manifest.json'), 'utf8'));
        const bCount = (m.backups || []).length;
        const aCount = (m.archives || []).length;
        const tsMs = Date.parse(m.createdAt) || fs.lstatSync(sessionDir).mtimeMs;
        process.stdout.write(`- ${id} (${formatAgeDays(tsMs)} ago) | backups: ${bCount} | archived skills: ${aCount}\n`);
      } catch {
        process.stdout.write(`- ${id} | (unreadable manifest)\n`);
      }
    }
  }

  process.stdout.write('\n## Archived Skills (~/.gemini/skills-archived/)\n');
  if (!fs.existsSync(ARCHIVE_ROOT)) {
    process.stdout.write('- (none)\n');
    return;
  }
  const archived = fs
    .readdirSync(ARCHIVE_ROOT, { withFileTypes: true })
    .filter((e) => e.isDirectory() || e.isSymbolicLink())
    .map((e) => e.name)
    .sort();
  if (archived.length === 0) {
    process.stdout.write('- (none)\n');
  } else {
    for (const name of archived) {
      const absPath = path.resolve(path.join(ARCHIVE_ROOT, name));
      const record = archiveIndex.get(absPath);
      const tsMs =
        (record?.entry?.archivedAt && Date.parse(record.entry.archivedAt)) ||
        fs.lstatSync(absPath).ctimeMs;
      const origin = record?.entry?.originalPath
        ? ` | origin: ${formatDisplayHome(record.entry.originalPath)}`
        : ' | origin: unknown (use --to)';
      process.stdout.write(`- ${name} (${formatAgeDays(tsMs)} ago)${origin}\n`);
    }
  }
}

function main() {
  let parsed;
  try {
    parsed = parseArgs({
      options: {
        id: { type: 'string', short: 'i' },
        latest: { type: 'boolean', short: 'l', default: false },
        to: { type: 'string' },
        days: { type: 'string', short: 'd', default: '14' },
        target: { type: 'string', short: 't', default: 'all' },
        yes: { type: 'boolean', short: 'y', default: false },
        'dry-run': { type: 'boolean', short: 'n', default: false },
        force: { type: 'boolean', short: 'f', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (err) {
    fail(`${err.message}\nRun with --help for usage.`);
  }

  const { values, positionals } = parsed;
  if (values.help || positionals.length === 0) {
    process.stdout.write(HELP_TEXT);
    process.exit(0);
  }

  const [cmd, ...targets] = positionals;
  const opts = {
    id: values.id,
    latest: values.latest,
    to: values.to,
    days: values.days,
    target: values.target,
    yes: values.yes,
    dryRun: values['dry-run'],
    force: values.force,
  };

  switch (cmd) {
    case 'backup':
      cmdBackup(targets, opts);
      break;
    case 'archive-skill':
      cmdArchiveSkill(targets, opts);
      break;
    case 'restore-skill':
      cmdRestoreSkill(targets, opts);
      break;
    case 'rollback':
      cmdRollback(opts);
      break;
    case 'prune':
      cmdPrune(opts);
      break;
    case 'list':
      cmdList();
      break;
    default:
      fail(`Unknown command "${cmd}". Run with --help for usage.`);
  }
}

main();
