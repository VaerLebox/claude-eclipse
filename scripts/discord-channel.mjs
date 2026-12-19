#!/usr/bin/env node
// Startet die Moderator-Sitzung mit dem offiziellen Discord-Kanal (Issue #253, AK-1, AK-7, AK-11).
//   node scripts/discord-channel.mjs        (oder: pnpm discord)
// Ablauf: Zugangsprüfung, Sperrdatei (genau eine Kanal-Sitzung), dann `claude --channels ...`.
// Der Moderator ist der Standard-Agent aus .claude/settings.json. Kein Umgehen von Erlaubnissen.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDiscordSetup } from './discord-access-check.mjs';

const CHANNEL = 'plugin:discord@claude-plugins-official';

/** Befehlszeile für claude: nur der offizielle Kanal, nie Flags, die Prüfungen umgehen. */
export function buildArgs() {
  return ['--channels', CHANNEL];
}

/** Board-Kurztext für Discord: höchstens 60 Zeichen aus dem erlaubten Zeichensatz. */
export function boardShortText(text) {
  if (typeof text !== 'string') return '';
  return text.replace(/[^A-Za-z0-9ÄÖÜäöüß .,:?!#()-]/g, '').slice(0, 60);
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function lockHolder(file) {
  try {
    const pid = Number(fs.readFileSync(file, 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** Schiebt eine verwaiste Sperre atomar beiseite (rename); eine inzwischen lebende wird zurückgelegt. */
function moveStaleAside(file) {
  const aside = `${file}.stale-${process.pid}-${randomUUID()}`;
  try {
    fs.renameSync(file, aside);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const holder = lockHolder(aside);
  if (holder !== null && isAlive(holder)) {
    try {
      fs.linkSync(aside, file);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    fs.rmSync(aside, { force: true });
    return holder;
  }
  fs.rmSync(aside, { force: true });
  return null;
}

/** Legt die Sperrdatei an (exklusiv). Eine Sperre eines toten Prozesses wird übernommen. */
export function acquireLock(file, pid) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.writeFileSync(file, String(pid), { flag: 'wx', mode: 0o600 });
      return { ok: true, release: () => fs.rmSync(file, { force: true }) };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const holder = lockHolder(file);
      if (holder !== null && isAlive(holder)) return { ok: false, holder };
      const alive = moveStaleAside(file);
      if (alive !== null) return { ok: false, holder: alive };
    }
  }
  return { ok: false, holder: null };
}

/** Hinweis beim Start (#277): Discord gilt nur, wenn Marc nicht am PC ist. */
export function awayNotice() {
  return [
    'Discord is active: permission requests are forwarded to your phone.',
    'If you are at the PC, start normally with `claude` or switch Discord off via `/mcp`.',
    'Approvals for protected files (.claude/, .github/, CLAUDE.md, ...) still only count at the PC.',
  ].join('\n');
}

const FORBIDDEN_ENV = ['DISCORD_STATE_DIR', 'DISCORD_BOT_TOKEN', 'DISCORD_ACCESS_MODE'];

/** Gibt den Exit-Code zurück; Abhängigkeiten sind für Tests austauschbar. */
export function run({
  home = os.homedir(),
  env = process.env,
  check = checkDiscordSetup,
  spawn,
  log,
}) {
  const overridden = FORBIDDEN_ENV.filter((key) => env[key] !== undefined);
  if (overridden.length > 0) {
    log(
      `Not starting: ${overridden.join(', ')} set in the environment. ` +
        'These would bypass the checked setup in ~/.claude/channels/discord. Unset them first.',
    );
    return 1;
  }
  const errors = check(home);
  if (errors.length > 0) {
    log(`Discord access check failed, not starting:\n- ${errors.join('\n- ')}`);
    return 1;
  }
  const lock = acquireLock(
    path.join(home, '.config', 'cc-setup', 'discord-channel.lock'),
    process.pid,
  );
  if (!lock.ok) {
    log('Another Discord channel session is already running. Only one is allowed.');
    return 1;
  }
  try {
    log(awayNotice());
    return spawn(buildArgs());
  } finally {
    lock.release();
  }
}

function spawnClaude(args) {
  const result = spawnSync('claude', args, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = run({
    spawn: spawnClaude,
    log: (message) => process.stderr.write(`${message}\n`),
  });
}
