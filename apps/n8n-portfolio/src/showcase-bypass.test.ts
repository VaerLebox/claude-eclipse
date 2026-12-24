import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BuildError, buildShowcase } from './build.js';
import { checkPortfolio } from './check-files.js';
import { MAX_GROWTH, TIMEOUT_MS, measureGrowth } from './growth.test-helper.js';

const demoRoot = path.resolve(import.meta.dirname, '..', 'fixtures', 'demo');
const SLUG = 'demo-order-alerts';
const README = `workflows/${SLUG}/README.md`;
const WORKFLOW = `workflows/${SLUG}/workflow.json`;

let root = '';
let out = '';

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'showcase-bypass-'));
  root = path.join(tmp, 'in');
  out = path.join(tmp, 'out');
  fs.cpSync(demoRoot, root, { recursive: true });
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(path.dirname(root), { recursive: true, force: true });
});

function file(relative: string): string {
  return path.join(root, ...relative.split('/'));
}

function edit(relative: string, change: (text: string) => string): void {
  fs.writeFileSync(file(relative), change(fs.readFileSync(file(relative), 'utf8')));
}

function kindsOf(): string[] {
  return checkPortfolio(root).findings.map((item) => `${item.file} ${item.kind}`);
}

describe('workflow.json canonical form', () => {
  it('rejects duplicate keys, which JSON.parse would hide', () => {
    edit(WORKFLOW, (text) => text.replace(/^\{\n/, '{\n  "name": "VaerLebox",\n'));
    expect(checkPortfolio(root).errors).toEqual(
      expect.arrayContaining([expect.stringContaining('is not in canonical form')]),
    );
  });

  it('rejects other formatting than pull writes', () => {
    edit(WORKFLOW, (text) => JSON.stringify(JSON.parse(text)));
    expect(checkPortfolio(root).errors).toEqual(
      expect.arrayContaining([expect.stringContaining('is not in canonical form')]),
    );
  });

  it('finds workshop references behind JSON escapes in values and keys', () => {
    for (const change of [
      (text: string) => text.replace(/"name": "[^"]*"/, '"name": "CC\\u002dSetup"'),
      (text: string) =>
        text.replace(/"name": "[^"]*"/, '"na\\u006de": "x", "Vaer\\u004cebox": "y"'),
    ]) {
      const original = fs.readFileSync(file(WORKFLOW), 'utf8');
      const changed = change(original);
      const parsed = JSON.parse(changed) as unknown;
      fs.writeFileSync(file(WORKFLOW), `${JSON.stringify(parsed, null, 2)}\n`);
      expect(kindsOf()).toContain(`${WORKFLOW} workshop-reference`);
      fs.writeFileSync(file(WORKFLOW), original);
    }
  });
});

describe('prototype README and root README', () => {
  it('requires the credential as a whole word', () => {
    edit(README, (text) => text.replace(/slackApi/g, 'slackApiExtra'));
    expect(kindsOf()).toContain(`${README} inconsistent`);
  });

  it('does not count links inside HTML comments as links of the root README', () => {
    const readme = fs.readFileSync(file('showcase/README.md'), 'utf8');
    const hidden = readme.replace(/^\| <a.*$/m, (row) => `<!--\n${row}\n-->`);
    expect(hidden).not.toBe(readme);
    fs.writeFileSync(file('showcase/README.md'), hidden);
    expect(kindsOf()).toContain('showcase/README.md inconsistent');
  });

  it('accepts a heading with trailing hashes and spaces', () => {
    edit(README, (text) =>
      text.replace('## Required credentials', '##   Required Credentials ##  '),
    );
    expect(kindsOf()).not.toContain(`${README} inconsistent`);
  });

  it(
    'does not slow down on a long heading line',
    () => {
      const original = fs.readFileSync(file(README), 'utf8');
      let found: string[] = [];
      const { ratio, largeMs } = measureGrowth(
        // Vor der echten Überschrift, damit auch die Überschriftenerkennung die Zeile liest.
        (length) =>
          original.replace(
            '## Required credentials',
            (heading) => `${heading}${' \t'.repeat(length)}x\n\n${heading}`,
          ),
        40_000,
        (text) => {
          fs.writeFileSync(file(README), text);
          found = kindsOf();
        },
      );
      expect(ratio).toBeLessThan(MAX_GROWTH);
      expect(largeMs).toBeLessThan(10_000);
      expect(found).not.toContain(`${README} inconsistent`);
    },
    TIMEOUT_MS,
  );
});

describe('symbolic links to folders', () => {
  function link(target: string, name: string): boolean {
    try {
      fs.symlinkSync(target, file(name));
      return true;
    } catch {
      return false; // Symlinks sind hier nicht erlaubt (z. B. Windows ohne Rechte).
    }
  }

  it('rejects a symlinked workflows folder', () => {
    fs.renameSync(file('workflows'), file('real-workflows'));
    if (!link(file('real-workflows'), 'workflows')) {
      return;
    }
    expect(checkPortfolio(root).errors).toContain('workflows: is not a regular folder.');
  });

  it('rejects a symlinked showcase folder', () => {
    fs.renameSync(file('showcase'), file('real-showcase'));
    if (!link(file('real-showcase'), 'showcase')) {
      return;
    }
    expect(checkPortfolio(root).errors).toContain('showcase: is not a regular folder.');
  });
});

describe('build cleanup', () => {
  it('removes the output when something unexpected goes wrong', () => {
    const realRead = fs.readdirSync.bind(fs);
    vi.spyOn(fs, 'readdirSync').mockImplementation(((target: fs.PathLike, options?: unknown) => {
      if (String(target).startsWith(out)) {
        throw new Error('disk failure');
      }
      return realRead(target, options as never);
    }) as typeof fs.readdirSync);
    expect(() => buildShowcase(root, out)).toThrow('disk failure');
    expect(fs.existsSync(out)).toBe(false);
  });

  it('rejects a symlink in the output instead of following it', () => {
    const realWrite = fs.writeFileSync.bind(fs);
    const secret = path.join(path.dirname(root), 'secret.txt');
    fs.writeFileSync(secret, 'outside');
    vi.spyOn(fs, 'writeFileSync').mockImplementation((target, data, options) => {
      if (String(target).endsWith(`${path.sep}LICENSE`)) {
        try {
          fs.symlinkSync(secret, String(target));
        } catch {
          realWrite(target, data, options);
        }
        return;
      }
      realWrite(target, data, options);
    });
    expect(() => buildShowcase(root, out)).toThrow(BuildError);
    expect(fs.existsSync(out)).toBe(false);
  });
});
