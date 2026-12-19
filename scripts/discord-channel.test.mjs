import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { acquireLock, awayNotice, boardShortText, buildArgs, run } from './discord-channel.mjs';

describe('buildArgs (AK-7)', () => {
  it('starts only the official discord channel and no bypass flags', () => {
    const args = buildArgs();
    assert.deepEqual(args, ['--channels', 'plugin:discord@claude-plugins-official']);
    const joined = args.join(' ');
    for (const forbidden of [
      '--dangerously-skip-permissions',
      '--dangerously-load-development-channels',
      'bypassPermissions',
    ]) {
      assert.ok(!joined.includes(forbidden), forbidden);
    }
  });
});

describe('boardShortText (AK-10a)', () => {
  it('keeps allowed characters', () => {
    assert.equal(boardShortText('Merge PR #12? Ja (ÄÖÜäöüß).'), 'Merge PR #12? Ja (ÄÖÜäöüß).');
  });
  it('removes everything else', () => {
    assert.equal(boardShortText('a<b>/c\\d"e\'f;g@h\n\u{1F600}i`j$k'), 'abcdefghijk');
  });
  it('truncates to 60 characters', () => {
    const out = boardShortText('x'.repeat(100));
    assert.equal(out.length, 60);
  });
  it('never exceeds 60 characters and only uses the allowed set', () => {
    const out = boardShortText('Ä'.repeat(30) + '<>' + 'ß'.repeat(50));
    assert.ok(out.length <= 60);
    assert.match(out, /^[A-Za-z0-9ÄÖÜäöüß .,:?!#()-]*$/);
  });
  it('returns an empty string for non-strings', () => {
    assert.equal(boardShortText(undefined), '');
  });
});

describe('acquireLock (AK-11)', () => {
  let dir;
  let lock;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'discord-lock-'));
    lock = path.join(dir, 'sub', 'discord-channel.lock');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('allows only one holder', () => {
    const first = acquireLock(lock, process.pid);
    assert.equal(first.ok, true);
    assert.equal(acquireLock(lock, process.pid).ok, false);
    first.release();
    assert.equal(existsSync(lock), false);
    assert.equal(acquireLock(lock, process.pid).ok, true);
  });
  it('takes over a lock of a dead process', () => {
    mkdirSync(path.dirname(lock), { recursive: true });
    writeFileSync(lock, '2147483646');
    assert.equal(acquireLock(lock, process.pid).ok, true);
  });
  it('replaces a stale lock with ours and leaves no leftovers', () => {
    mkdirSync(path.dirname(lock), { recursive: true });
    writeFileSync(lock, '2147483646');
    const result = acquireLock(lock, process.pid);
    assert.equal(result.ok, true);
    assert.equal(readFileSync(lock, 'utf8'), String(process.pid));
    assert.deepEqual(readdirSync(path.dirname(lock)), ['discord-channel.lock']);
  });
  it('treats garbage in the lock file as stale', () => {
    mkdirSync(path.dirname(lock), { recursive: true });
    writeFileSync(lock, 'junk');
    assert.equal(acquireLock(lock, process.pid).ok, true);
  });
});

describe('run (AK-1, AK-11)', () => {
  let dir;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'discord-run-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('aborts without starting claude when the access check fails', () => {
    let started = false;
    const code = run({
      home: dir,
      check: () => ['dmPolicy is not allowlist'],
      spawn: () => {
        started = true;
        return 0;
      },
      log: () => {},
    });
    assert.equal(code, 1);
    assert.equal(started, false);
  });
  it('aborts when discord settings are overridden by the environment', () => {
    for (const key of ['DISCORD_STATE_DIR', 'DISCORD_BOT_TOKEN', 'DISCORD_ACCESS_MODE']) {
      let started = false;
      const messages = [];
      const code = run({
        home: dir,
        env: { [key]: 'x' },
        check: () => [],
        spawn: () => {
          started = true;
          return 0;
        },
        log: (m) => messages.push(m),
      });
      assert.equal(code, 1, key);
      assert.equal(started, false, key);
      assert.ok(messages.join('').includes(key), key);
      assert.ok(!messages.join('').includes('"x"'), key);
    }
  });
  it('aborts when another session holds the lock', () => {
    const lock = path.join(dir, '.config', 'cc-setup', 'discord-channel.lock');
    mkdirSync(path.dirname(lock), { recursive: true });
    writeFileSync(lock, String(process.pid));
    let started = false;
    const code = run({
      home: dir,
      check: () => [],
      spawn: () => {
        started = true;
        return 0;
      },
      log: () => {},
    });
    assert.equal(code, 1);
    assert.equal(started, false);
  });
  it('starts claude with the safe args and releases the lock afterwards', () => {
    let seen;
    const code = run({
      home: dir,
      check: () => [],
      spawn: (args) => {
        seen = args;
        return 0;
      },
      log: () => {},
    });
    assert.equal(code, 0);
    assert.deepEqual(seen, buildArgs());
    assert.equal(existsSync(path.join(dir, '.config', 'cc-setup', 'discord-channel.lock')), false);
  });
});

describe('start notice (#277)', () => {
  it('names the phone, the PC alternatives and the protected-file rule', () => {
    const text = awayNotice();
    for (const part of ['Discord is active', 'phone', '/mcp', 'at the PC', 'protected files']) {
      assert.ok(text.includes(part), part);
    }
  });
  it('is shown before claude starts', () => {
    const events = [];
    const code = run({
      home: mkdtempSync(path.join(tmpdir(), 'discord-notice-')),
      check: () => [],
      spawn: () => {
        events.push('spawn');
        return 0;
      },
      log: (message) => events.push(message),
    });
    assert.equal(code, 0);
    assert.equal(events[0], awayNotice());
    assert.equal(events[1], 'spawn');
  });
});
