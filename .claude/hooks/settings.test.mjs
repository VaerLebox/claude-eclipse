import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkBash } from './guard-rules.mjs';

const SETTINGS = fileURLToPath(new URL('../settings.json', import.meta.url));

describe('Erlaubnisregeln in settings.json', () => {
  it('#315: erlaubt von den Skripten genau lobby-board.mjs sowie brain.mjs log und handover', () => {
    const { allow } = JSON.parse(readFileSync(SETTINGS, 'utf8')).permissions;
    const nodeScriptRules = allow.filter((rule) => rule.startsWith('Bash(node scripts/'));
    assert.deepEqual(nodeScriptRules, [
      'Bash(node scripts/lobby-board.mjs *)',
      'Bash(node scripts/brain.mjs log *)',
      'Bash(node scripts/brain.mjs handover *)',
    ]);
  });

  it('#315: der Wächter lässt brain.mjs log und handover mit Heredoc durch', () => {
    for (const command of [
      "node scripts/brain.mjs log devops <<'EOF'\nErledigt, Issue 1, PR 2\nEOF",
      "node scripts/brain.mjs handover <<'EOF'\nStand\nEOF",
    ]) {
      assert.equal(
        checkBash({ command, agentType: 'devops', currentBranch: 'chore/315-brain-allow' }),
        null,
      );
    }
  });

  it('erlaubt nur lesende Shell-Helfer, keine schreibenden oder code-ausführenden (#71)', () => {
    const { allow } = JSON.parse(readFileSync(SETTINGS, 'utf8')).permissions;
    for (const cmd of ['cd', 'echo', 'head', 'tail', 'wc', 'cut', 'tr', 'jq', 'diff']) {
      assert.ok(allow.includes(`Bash(${cmd} *)`), cmd);
    }
    for (const rule of ['Bash(git ls-tree*)', 'Bash(git merge-base*)']) {
      assert.ok(allow.includes(rule), rule);
    }
    for (const cmd of ['sed', 'awk', 'xargs', 'bash', 'sh', 'rm', 'curl', 'sort', 'uniq']) {
      assert.ok(!allow.some((r) => r.startsWith(`Bash(${cmd} `) || r === `Bash(${cmd}*)`), cmd);
    }
  });

  it('verbietet Zugriff auf Discord-Kanal-Ordner, Skill discord:access und riskante Werkzeuge (AK-3)', () => {
    const { deny } = JSON.parse(readFileSync(SETTINGS, 'utf8')).permissions;
    for (const rule of [
      'Read(~/.claude/channels/**)',
      'Edit(~/.claude/channels/**)',
      'Write(~/.claude/channels/**)',
      'Edit(~/.config/cc-setup/**)',
      'Write(~/.config/cc-setup/**)',
      'Skill(discord:access)',
      'mcp__plugin_discord_discord__download_attachment',
      'mcp__plugin_discord_discord__create_thread',
    ]) {
      assert.ok(deny.includes(rule), rule);
    }
  });

  it('erlaubt von Discord höchstens reply/react/edit_message, fetch_messages fragt nach (AK-11)', () => {
    const { allow, ask } = JSON.parse(readFileSync(SETTINGS, 'utf8')).permissions;
    const prefix = 'mcp__plugin_discord_discord__';
    const allowed = allow.filter((r) => r.startsWith(prefix)).sort();
    assert.deepEqual(
      allowed,
      ['edit_message', 'react', 'reply'].map((n) => prefix + n),
    );
    assert.ok(ask.includes(prefix + 'fetch_messages'));
    assert.ok(!allow.includes(prefix + 'fetch_messages'));
    assert.ok(!allow.some((r) => r === 'mcp__plugin_discord_discord' || r.endsWith('__*')));
  });

  it('wendet den Guard auch auf Discord-Werkzeuge an', () => {
    const { hooks } = JSON.parse(readFileSync(SETTINGS, 'utf8'));
    const guard = hooks.PreToolUse.find((h) =>
      h.hooks.some((x) => x.command.includes('guard.mjs')),
    );
    assert.match('mcp__plugin_discord_discord__reply', new RegExp(`^(${guard.matcher})$`));
  });

  it('#306: EnterWorktree ist verboten und node .claude/hooks/* ist nicht mehr erlaubt', () => {
    const { allow, deny } = JSON.parse(readFileSync(SETTINGS, 'utf8')).permissions;
    assert.ok(deny.includes('EnterWorktree'));
    // Relativ im Worktree ausgeführt würde die Regel dessen Hook-Kopie ohne Klassifizierer starten.
    assert.deepEqual(
      allow.filter((rule) => /^Bash\(node\s+\S*\.claude\/hooks/.test(rule)),
      [],
    );
  });

  it('#306/#309: Agenten-Anweisungen verbieten claude im Worktree und empfehlen --body-file', () => {
    const read = (name) =>
      readFileSync(fileURLToPath(new URL(`../agents/${name}`, import.meta.url)), 'utf8').replace(
        /\s+/g,
        ' ',
      );
    assert.match(
      read('moderator.md'),
      /Starte nie `claude` \(auch nicht `claude -p`\) in einem Agenten-Worktree/,
    );
    assert.match(read('moderator.md'), /--body-file <Datei im Scratchpad>/);
    assert.match(read('architect.md'), /--body-file <Datei im Scratchpad>/);
  });

  it('moderator.md: Discord nur für Rückfragen, keine Zustimmung per Discord (AK-8)', () => {
    const file = fileURLToPath(new URL('../agents/moderator.md', import.meta.url));
    const text = readFileSync(file, 'utf8').replace(/\s+/g, ' ');
    assert.match(text, /Discord nutzt du nur für Rückfragen und Status an Marc/);
    assert.match(text, /keine Zustimmung zu Änderungen an geschützten Dateien/);
    assert.match(text, /Erlaubnis-Dialog am PC/);
  });
});
