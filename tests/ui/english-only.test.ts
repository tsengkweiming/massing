/**
 * The web page is English-only (CLAUDE.md, docs/ui-glossary.md). Guard against
 * Chinese / Japanese text creeping back into user-visible strings:
 * - TypeScript: every string and template literal under src/ (comments are
 *   free to cite statutes in the original language).
 * - JSON tables under src/ and data/coverage.json: every string value, except
 *   keys ending in `Ja` (original wording kept for legal review) and keys
 *   starting with `_` (documentation).
 * - index.html.
 * Names that come from third-party services at runtime (base-map labels,
 * geocoder results) are shown in English when the service has it and as-is
 * otherwise; that is allowed (user decision 2026-12-03).
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..');
const CJK = /[\u3000-\u303f\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/;

/**
 * Files whose CJK literals are input-parsing tokens, never displayed: users may
 * type coordinates as 北緯 35度40分 or with full-width digits.
 */
const INPUT_PARSING = new Set(['src/map/parse-coords.ts']);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const rel = (p: string) => relative(ROOT, p).replaceAll('\\', '/');

function tsOffenders(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      if (CJK.test(node.text)) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        out.push(`${rel(file)}:${line}: ${node.text.slice(0, 60)}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

function jsonOffenders(file: string): string[] {
  const out: string[] = [];
  const visit = (v: unknown, path: string, key: string): void => {
    if (key.endsWith('Ja') || key.startsWith('_')) return;
    if (typeof v === 'string') {
      if (CJK.test(v) || CJK.test(key)) out.push(`${rel(file)}: ${path}: ${v.slice(0, 60)}`);
    } else if (Array.isArray(v)) {
      v.forEach((x, i) => visit(x, `${path}[${i}]`, key));
    } else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) visit(x, `${path}.${k}`, k);
    }
  };
  visit(JSON.parse(readFileSync(file, 'utf8')), '$', '');
  return out;
}

describe('English-only UI', () => {
  it('has no Chinese or Japanese in TypeScript string literals', () => {
    const files = walk(join(ROOT, 'src')).filter((f) => f.endsWith('.ts') && !INPUT_PARSING.has(rel(f)));
    expect(files.flatMap(tsOffenders)).toEqual([]);
  });

  it('has no Chinese or Japanese in displayed JSON values', () => {
    const files = [...walk(join(ROOT, 'src')).filter((f) => f.endsWith('.json')), join(ROOT, 'data', 'coverage.json')];
    expect(files.flatMap(jsonOffenders)).toEqual([]);
  });

  it('declares English in index.html and shows no CJK text', () => {
    const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
    expect(html).toMatch(/<html lang="en"/);
    expect(CJK.test(html.replace(/<!--[\s\S]*?-->/g, ''))).toBe(false);
  });
});
