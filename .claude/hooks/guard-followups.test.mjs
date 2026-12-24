// Tests für Issue #311: Restbefunde aus dem Security-Review von PR #310 (S5, S6, S9, S1).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkBash } from './guard-rules.mjs';

const ROOT = '/home/marc/CC-Setup';
const WT = `${ROOT}/.claude/worktrees/X`;

const run = (command, opts = {}) =>
  checkBash({
    command,
    agentType: opts.agentType ?? 'backend',
    currentBranch: opts.branch ?? 'feat/1-x',
    cwd: opts.cwd ?? WT,
  });
const decision = (r) => r?.decision ?? 'allow';
const denies = (cmds, opts) => {
  for (const cmd of cmds) assert.equal(decision(run(cmd, opts)), 'deny', cmd);
};
const allows = (cmds, opts) => {
  for (const cmd of cmds) assert.equal(decision(run(cmd, opts)), 'allow', cmd);
};

describe('S5: git pull ist ein Ganzbaum-Schreiber', () => {
  it('sperrt pull im Haupt-Checkout, mit -C und nach cd', () => {
    denies([
      `git -C ${ROOT} pull origin feat/evil`,
      `cd ${ROOT} && git pull origin feat/evil`,
      'git -C ../../.. pull origin feat/evil',
      `git --git-dir=${ROOT}/.git pull origin feat/evil`,
    ]);
    denies(['git pull origin feat/evil'], { cwd: ROOT });
  });

  it('erlaubt pull im eigenen Worktree, im Vault und für den Moderator (ff-only)', () => {
    allows(['git pull', 'git pull --ff-only origin main', 'git fetch origin']);
    allows(['git -C ~/brain pull']);
    allows(['git pull --ff-only', 'git pull --ff-only origin main'], {
      agentType: 'moderator',
      cwd: ROOT,
    });
  });

  it('der Moderator darf keinen fremden Branch in den Haupt-Checkout ziehen', () => {
    denies(['git pull --ff-only origin feat/evil', 'git pull --ff-only origin feat/x:main'], {
      agentType: 'moderator',
      cwd: ROOT,
    });
  });

  it('sperrt --pathspec-from-file bei checkout und restore --source', () => {
    denies([
      'git checkout main --pathspec-from-file=list.txt',
      'git checkout main --pathspec-from-file list.txt',
      'git restore --source main --pathspec-from-file=list.txt',
      'git restore -s main --pathspec-from-file=-',
    ]);
  });
});

describe('S6: fetch mit Refspec auf main', () => {
  it('sperrt Ziele main, master und refs/heads/*', () => {
    denies([
      'git fetch origin feat/x:main',
      'git fetch origin +feat/x:main',
      'git fetch origin feat/x:refs/heads/main',
      'git fetch origin feat/x:master',
      'git -C ../.. fetch --update-head-ok origin feat/x:main',
      'git fetch origin +refs/heads/*:refs/heads/*',
    ]);
  });

  it('erlaubt normale fetch-Aufrufe', () => {
    allows([
      'git fetch origin',
      'git fetch origin main',
      'git fetch origin main:refs/remotes/origin/main',
      'git fetch origin feat/x:feat/x',
    ]);
  });
});

describe('S9: GIT_DIR und verwandte Variablen', () => {
  it('sperrt Zuweisung, env und export bei Ganzbaum-Schreibern und Plumbing', () => {
    denies([
      `GIT_DIR=${ROOT}/.git git reset --hard X`,
      `env GIT_WORK_TREE=${ROOT} git reset --hard`,
      `export GIT_WORK_TREE=${ROOT}; git reset --hard`,
      `export GIT_DIR=${ROOT}/.git\ngit checkout main`,
      `GIT_INDEX_FILE=/tmp/i git read-tree main`,
      `GIT_COMMON_DIR=${ROOT}/.git git pull origin x`,
      `GIT_DIR=${ROOT}/.git git update-ref refs/heads/x HEAD`,
      `GIT_DIR="${ROOT}/.git" git checkout-index -a`,
    ]);
  });

  it('erlaubt harmlose Git-Aufrufe ohne diese Variablen', () => {
    allows(['git status', 'git reset --hard', 'GIT_PAGER=cat git log', 'GIT_DIR_X=1 git status']);
  });
});

describe('S1-Rest: gh-Funktion und Pipe in eine Shell im gh-Text', () => {
  it('sperrt eine Funktion namens gh', () => {
    denies([
      `gh(){ bash; }\ngh issue comment 1 --body-file - <<'X'\necho x > CLAUDE.md\nX`,
      'function gh { bash; }; gh issue list',
      'x=1; gh () { sh; }',
    ]);
  });

  it('sperrt Befehlsersetzung mit Pipe in eine Shell im gh-Text', () => {
    denies([
      `gh issue create --body "$(cat <<'X' | bash\necho x > CLAUDE.md\nX\n)"`,
      `gh issue create --body "$(cat <<'X' | sh -s\necho x > CLAUDE.md\nX\n)"`,
    ]);
  });

  it('echte gh-Texte bleiben erlaubt', () => {
    allows([
      `gh issue create --title t --body "$(cat <<'X'\n<name>/CLAUDE.md and gh() text\nX\n)"`,
      'gh issue list',
    ]);
  });
});
