import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

describe('Brain-Anweisungen in den Agenten-Dateien (ADR 0011)', () => {
  for (const agent of ['backend', 'frontend', 'mobile', 'devops', 'n8n']) {
    it(`${agent}: Pflicht-Logbuch-Zeile über brain.mjs`, () => {
      const text = read(`../agents/${agent}.md`);
      assert.match(text, /## Logbuch \(Pflicht\)/);
      assert.ok(text.includes(`node scripts/brain.mjs log ${agent}`));
    });
  }

  it('moderator: Übergabe über brain.mjs handover vor /clear', () => {
    const text = read('../agents/moderator.md');
    assert.ok(text.includes('node scripts/brain.mjs handover'));
    assert.match(text, /Vor jedem `\/clear`-Vorschlag/);
  });

  it('CLAUDE.md: Hinweis auf brain.mjs im Arbeitsablauf', () => {
    assert.ok(read('../../CLAUDE.md').includes('node scripts/brain.mjs'));
  });
});
