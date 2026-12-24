import { describe, expect, it } from 'vitest';
import { MAX_GROWTH, TIMEOUT_MS, measureGrowth } from './growth.test-helper.js';
import {
  checkMarkdown,
  collectLinkTargets,
  findWorkshopReferences,
  resolveRelativeTarget,
} from './markdown.js';

const FILES = new Set(['README.md', 'workflows/demo/README.md', 'workflows/demo/screenshot.png']);

function kinds(text: string): string[] {
  return checkMarkdown(text, { path: 'README.md', files: FILES }).map((item) => item.kind);
}

function link(text: string): boolean {
  return kinds(text).includes('markdown-link');
}

// Wachstumsprüfung statt absoluter Zeit (gemeinsame Hilfsfunktion), plus großzügige Obergrenze.
function expectLinear(
  make: (length: number) => string,
  length: number,
  run: (text: string) => void,
): void {
  const { ratio, largeMs } = measureGrowth(make, length, run);
  expect(ratio).toBeLessThan(MAX_GROWTH);
  expect(largeMs).toBeLessThan(10_000);
}

describe('fail-closed link rules', () => {
  it.each([
    ['inline target with a line break', '[a](\nhttps://evil.example/x)'],
    ['inline target that is too long', `[a](https://n8n.io/${'a'.repeat(2100)})`],
    ['inline target without a closing parenthesis', '[a](https://evil.example/x'],
    ['definition with the target on the next line', '[x]: \nhttps://evil.example/x'],
    ['definition inside a quote', '> [x]: https://evil.example/x'],
    ['definition with a very long label', `[${'l'.repeat(300)}]: https://evil.example/x`],
    ['bare protocol-relative address', 'see //evil.example/x here'],
    ['image with multi-line alt text', '![alt\ntext](https://n8n.io/x)'],
    ['image with very long alt text', `![${'a'.repeat(600)}](https://n8n.io/x)`],
    ['named entity in a scheme', '[a](https&colon;//evil.example/x)'],
    ['entity in an allowed host path', '[a](https://n8n.io/a&amp;b)'],
    ['numeric entity in a target', '[a](https&#58;//evil.example/x)'],
  ])('reports %s', (_name, text) => {
    expect(link(text)).toBe(true);
  });

  it('applies the image rule to a definition used as image', () => {
    expect(link('![x][n]\n\n[n]: https://n8n.io/docs\n')).toBe(true);
    expect(link('![x][]\n\n[x]: https://n8n.io/docs\n')).toBe(true);
    expect(link('![x]\n\n[x]: https://n8n.io/docs\n')).toBe(true);
  });

  it('applies the link rule to a definition used as link', () => {
    expect(link('[x][n]\n\n[n]: https://n8n.io/docs\n')).toBe(false);
    expect(link('[x][n]\n\n[n]: https://img.shields.io/badge/a-b-c\n')).toBe(true);
    expect(link('![x][n] and [y][n]\n\n[n]: https://img.shields.io/badge/a-b-c\n')).toBe(true);
  });

  it('keeps accepting ordinary relative references and footnotes', () => {
    expect(link('[x][n]\n\n[n]: workflows/demo/README.md\n')).toBe(false);
    expect(link('text[^1]\n\n[^1]: A note.\n')).toBe(false);
  });

  it('reports short HTML comments', () => {
    expect(kinds('a <!--> b')).toContain('markdown-html');
    expect(kinds('a <!---> b')).toContain('markdown-html');
  });

  it('ends a short comment at once, so what follows is still checked', () => {
    expect(kinds('<!--> <a href="https://evil.example/x">x</a> -->')).toContain('markdown-link');
  });

  it(
    'strips long trailing punctuation without slowing down',
    () => {
      expectLinear(
        (length) => `https://n8n.io/${'.'.repeat(length)}`,
        1900,
        (text) => kinds(text),
      );
      // Zeichen nach dem Punktlauf: nur so scheitert ein verankerter Regex an jeder Startposition.
      // BARE_URL begrenzt eine Adresse auf 2000 Zeichen, deshalb viele Adressen. Nur die
      // Zielsuche, weil die übrigen Prüfungen den quadratischen Anteil sonst verdecken.
      expectLinear(
        (length) => `https://n8n.io/${'.'.repeat(length)}x\n`.repeat(40),
        1900,
        (text) => collectLinkTargets(text),
      );
      expectLinear(
        (length) => '.'.repeat(length),
        99000,
        (text) => kinds(text),
      );
    },
    TIMEOUT_MS,
  );

  it(
    'strips long runs of slashes without slowing down',
    () => {
      expectLinear(
        (length) => `workflows${'/'.repeat(length)}`,
        90000,
        (text) => {
          expect(resolveRelativeTarget(text, 'README.md')).toBe('workflows');
        },
      );
    },
    TIMEOUT_MS,
  );
});

describe('hidden workshop references and e-mail addresses', () => {
  it.each([
    ['soft hyphen', 'Vaer­lebox'],
    ['zero-width space', 'Vaer​lebox'],
    ['word joiner', 'Vaer⁠lebox'],
    ['byte order mark', 'Vaer﻿lebox'],
    ['&shy; entity', 'Vaer&shy;lebox'],
    ['emphasis', 'Vaer**le**box'],
    ['underscore emphasis', 'Vaer_le_box'],
    ['code span', 'Vaer`le`box'],
    ['empty tag', 'Vaer<b></b>lebox'],
    ['tag with attribute', 'Vaer<span class="x">lebox</span>'],
    ['comment', 'Vaer<!-- x -->lebox'],
    ['multi-line comment', 'Vaer<!--\n-->lebox'],
    ['soft hyphen in CC-Setup', 'CC&shy;-Setup'],
    ['issue number with emphasis', 'fixed in #**33**'],
  ])('finds a workshop reference behind %s', (_name, text) => {
    expect(findWorkshopReferences(`one\n${text}\n`).map((item) => item.kind)).toContain(
      'workshop-reference',
    );
  });

  it('reports the line of a reference split by a multi-line comment', () => {
    const found = findWorkshopReferences('one\ntwo Vaer<!--\n\n-->lebox');
    expect(found.map((item) => item.path)).toEqual(['line 2']);
  });

  it.each([
    'jane<b></b>@company.test',
    'jane​@company.test',
    'jane&shy;@company.test',
    'jane<!-- x -->@company.test',
  ])('finds an e-mail address hidden as %s', (text) => {
    expect(kinds(text)).toContain('email');
  });

  it(
    'scales linearly on many unclosed tags',
    () => {
      expectLinear(
        (length) => '<a'.repeat(length / 2),
        80000,
        (text) => findWorkshopReferences(text),
      );
    },
    TIMEOUT_MS,
  );
});

describe('second review round', () => {
  it.each([
    ['second URL after the target', '[a](https://n8n.io https://evil.example/x)'],
    ['www address after the target', '[a](#x www.evil.example)'],
    ['URL after an angle-bracket target', '[a](<https://n8n.io> https://evil.example)'],
    ['emphasised URL after the link', '[a](https://n8n.io)*https://evil.example*'],
    ['junk after a title', '[a](https://n8n.io "t" https://evil.example)'],
    ['text glued to an angle-bracket target', '[a](<https://n8n.io>"t")'],
  ])('reports %s', (_name, text) => {
    expect(link(text)).toBe(true);
  });

  it('still accepts titles after the target', () => {
    expect(link('[a](https://n8n.io "Title")')).toBe(false);
    expect(link("[a](<https://n8n.io> 'Title')")).toBe(false);
    expect(link('[a](https://n8n.io)')).toBe(false);
  });

  it.each([
    ['named dash entity', 'CC&ndash;Setup'],
    ['named zero-width entity', 'Vaer&ZeroWidthSpace;lebox'],
    ['invisible separator', 'Vaer⁣lebox'],
    ['combining grapheme joiner', 'Vaer͏lebox'],
    ['mongolian vowel separator', 'Vaer᠎lebox'],
    ['fullwidth letters', 'ＶＡＥＲＬＥＢＯＸ'],
    ['unicode hyphen', 'CC‑Setup'],
    ['unknown named entity', 'fine &unknownthing; here'],
  ])('finds a workshop reference behind %s', (_name, text) => {
    expect(findWorkshopReferences(`one\n${text}\n`).map((item) => item.kind)).toContain(
      'workshop-reference',
    );
  });

  it('applies the strict rules to labels that cannot be matched reliably', () => {
    expect(link('![ß]\n\n[SS]: https://n8n.io/docs\n')).toBe(true);
    expect(link('![a\\[b]\n\n[b]: https://n8n.io/docs\n')).toBe(true);
  });

  it('matches labels case-folded like CommonMark', () => {
    expect(link('[Straße]\n\n[STRASSE]: https://n8n.io/docs\n')).toBe(false);
    expect(link('![Straße]\n\n[STRASSE]: https://n8n.io/docs\n')).toBe(true);
  });

  it('finds bare URLs glued to underscores or digits', () => {
    expect(link('_https://evil.example_\n')).toBe(true);
    expect(link('_www.evil.example_\n')).toBe(true);
    expect(link('1https://evil.example\n')).toBe(true);
    expect(link('x_www.evil.example\n')).toBe(true);
    expect(link('[a](https://n8n.io)_https://evil.example_\n')).toBe(true);
  });

  it('still accepts an allowed link', () => {
    expect(link('[a](https://n8n.io/docs)\n')).toBe(false);
  });
});
