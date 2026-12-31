import test from 'node:test';
import assert from 'node:assert/strict';
import { windowPage } from '../src/gateway-window.js';

interface CssRule {
  readonly selector: string;
  readonly declarations: ReadonlyMap<string, string>;
}

const CONTAINING_BLOCK_PROPS: ReadonlyMap<string, string> = new Map([
  ['transform', 'none'],
  ['translate', 'none'],
  ['scale', 'none'],
  ['rotate', 'none'],
  ['filter', 'none'],
  ['backdrop-filter', 'none'],
  ['perspective', 'none'],
  ['will-change', 'auto'],
  ['contain', 'none'],
  ['content-visibility', 'visible'],
  ['position', 'static'],
]);

function splitTopLevel(input: string, delimiter: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === delimiter && depth === 0) {
      out.push(input.slice(start, i));
      start = i + 1;
    }
  }
  out.push(input.slice(start));
  return out;
}

function parseCssRules(css: string): CssRule[] {
  const clean = css.replace(/\/\*[\s\S]*?\*\//gu, '');
  const rules: CssRule[] = [];
  let index = 0;

  function skipBlock(): void {
    let depth = 1;
    while (index < clean.length && depth > 0) {
      if (clean[index] === '{') depth += 1;
      else if (clean[index] === '}') depth -= 1;
      index += 1;
    }
  }

  function walk(endChar?: string): void {
    while (index < clean.length) {
      while (index < clean.length && /\s/u.test(clean[index]!)) index += 1;
      if (index >= clean.length) return;
      if (endChar && clean[index] === endChar) { index += 1; return; }

      const start = index;
      while (index < clean.length && clean[index] !== '{' && clean[index] !== ';' && clean[index] !== '}') {
        index += 1;
      }
      if (index >= clean.length) return;
      if (clean[index] === '}') { index += 1; return; }
      const header = clean.slice(start, index).trim();
      if (clean[index] === ';') { index += 1; continue; }
      index += 1;

      if (header.startsWith('@media') || header.startsWith('@supports') || header.startsWith('@layer')) {
        walk('}');
        continue;
      }
      if (header.startsWith('@')) {
        skipBlock();
        continue;
      }

      const bodyStart = index;
      skipBlock();
      const body = clean.slice(bodyStart, index - 1);
      const declarations = new Map<string, string>();
      for (const part of body.split(';')) {
        const colon = part.indexOf(':');
        if (colon <= 0) continue;
        const prop = part.slice(0, colon).trim().toLowerCase();
        const val = part.slice(colon + 1).trim();
        if (prop && val) declarations.set(prop, val);
      }
      for (const selector of splitTopLevel(header, ',')) {
        const trimmed = selector.trim();
        if (trimmed) rules.push({ selector: trimmed, declarations });
      }
    }
  }

  walk();
  return rules;
}

function subjectOf(selector: string): string {
  let depth = 0;
  let lastBreak = -1;
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i]!;
    if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (depth === 0 && (ch === ' ' || ch === '>' || ch === '+' || ch === '~')) {
      lastBreak = i;
    }
  }
  return selector.slice(lastBreak + 1).trim();
}

function targetsRowPressAncestor(selector: string): boolean {
  const subject = subjectOf(selector);
  if (/::(?:before|after)\b/u.test(subject)) return false;
  const stripped = subject.replace(/:(?:has|not)\([^)]*\)/gu, '');
  return /\.(?:line2-words|row-press)(?![\w-])/u.test(stripped);
}

function extractWindowParts(): { readonly css: string; readonly script: string } {
  const html = windowPage('vi', 'nonce-1', { promptTools: true, store: 'google', remote: true });
  const css = /<style>([\s\S]*?)<\/style>/u.exec(html)?.[1];
  const script = /<script nonce="nonce-1">([\s\S]*?)<\/script>/u.exec(html)?.[1];
  assert.ok(css, 'windowPage embeds styles');
  assert.ok(script, 'windowPage embeds inline script');
  return { css, script };
}

test('gateway window CSS never creates a containing block on .line2-words or .row-press', () => {
  const { css } = extractWindowParts();
  const rules = parseCssRules(css);
  const violations: string[] = [];

  for (const rule of rules) {
    if (!targetsRowPressAncestor(rule.selector)) continue;
    for (const [prop, value] of rule.declarations) {
      const allowed = CONTAINING_BLOCK_PROPS.get(prop);
      if (allowed !== undefined && value.toLowerCase() !== allowed) {
        violations.push(`${rule.selector} { ${prop}: ${value} }`);
      }
      if ((prop === 'animation' || prop === 'animation-name') && value.toLowerCase() !== 'none') {
        violations.push(`${rule.selector} { ${prop}: ${value} }`);
      }
    }
  }

  assert.deepEqual(violations, []);
  assert.ok(
    rules.some((r) => r.selector === '.row-press::after' && r.declarations.get('position') === 'absolute' && r.declarations.get('inset') === '0'),
    '.row-press::after covers the whole row',
  );
  assert.ok(
    rules.some((r) => r.selector.includes('.line2:has(.row-press:active') && r.declarations.has('background-color')),
    'pressed row shows background feedback',
  );
});

test('every shrinking :active button in gateway window keeps its pre-press hit area', () => {
  const { css } = extractWindowParts();
  const rules = parseCssRules(css);

  const scaleRules = rules.filter((r) => {
    if (!r.selector.includes(':active')) return false;
    const match = /scale\(([\d.]+)\)/u.exec(r.declarations.get('transform') ?? '');
    return match !== null && Number(match[1]) < 1;
  });
  assert.ok(scaleRules.length >= 6, 'expected shrinking rules for fab, deck-tabs, quick, btn, btn-icon, and choice');

  for (const rule of scaleRules) {
    const scale = Number(/scale\(([\d.]+)\)/u.exec(rule.declarations.get('transform')!)![1]);
    const minNeededPercent = ((1 - scale) / (2 * scale)) * 100;
    const pseudo = rules.find(
      (candidate) => (candidate.selector === `${rule.selector}::after` || candidate.selector === `${rule.selector}::before`)
        && candidate.declarations.get('position') === 'absolute',
    );
    assert.ok(pseudo, `missing hit-area compensation for ${rule.selector}`);
    const match = /-(\d+(?:\.\d+)?)%/u.exec(pseudo.declarations.get('inset') ?? '');
    assert.ok(match && Number(match[1]) >= minNeededPercent, `${pseudo.selector} must compensate at least ${minNeededPercent.toFixed(2)}%`);
  }
});

test('tucked floating button is a subtle neutral gray bar with at least 28px touch width', () => {
  const { css, script } = extractWindowParts();
  const rules = parseCssRules(css);

  const fab = rules.find((r) => r.selector === '.fab');
  const bar = rules.find((r) => r.selector === '.fab::after');
  const tuckedRight = rules.find((r) => r.selector === '.fab[data-tucked=true][data-side=right]');
  const tuckedLeft = rules.find((r) => r.selector === '.fab[data-tucked=true][data-side=left]');
  assert.ok(fab && bar && tuckedRight && tuckedLeft);

  const width = Number.parseFloat(bar.declarations.get('width') ?? '');
  const height = Number.parseFloat(bar.declarations.get('height') ?? '');
  assert.ok(width >= 3 && width <= 5, `tucked bar width should be ~4px, got ${width}`);
  assert.ok(height >= 40 && height <= 48, `tucked bar height should be ~44px, got ${height}`);
  assert.ok(bar.declarations.has('border-radius'), 'tucked bar is rounded');
  assert.equal(bar.declarations.has('border'), false, 'tucked bar has no border');
  assert.equal(bar.declarations.has('box-shadow'), false, 'tucked bar has no white outline shadow');

  const bg = bar.declarations.get('background') ?? '';
  assert.equal(bg.includes('#2563eb'), false, 'tucked bar is no longer bright blue');
  const gray = /^rgb\((\d+)\s+(\d+)\s+(\d+)\s*\/\s*([\d.]+)\)$/u.exec(bg);
  assert.ok(gray, `expected neutral semi-transparent rgb gray, got ${bg}`);
  assert.equal(gray[1], gray[2]);
  assert.equal(gray[2], gray[3]);
  const alpha = Number(gray[4]);
  assert.ok(alpha >= 0.3 && alpha <= 0.75, `expected semi-transparent alpha, got ${alpha}`);

  const fabWidth = Number.parseFloat(fab.declarations.get('width') ?? '');
  const margin = Number(/MARGIN=(\d+)/u.exec(script)?.[1] ?? NaN);
  const shiftRight = Number(/translateX\(([\d.]+)px\)/u.exec(tuckedRight.declarations.get('transform') ?? '')?.[1] ?? NaN);
  const shiftLeft = Number(/translateX\(-([\d.]+)px\)/u.exec(tuckedLeft.declarations.get('transform') ?? '')?.[1] ?? NaN);
  assert.ok(fabWidth + margin - shiftRight >= 28, 'right-edge tucked touch width is at least 28px');
  assert.ok(fabWidth + margin - shiftLeft >= 28, 'left-edge tucked touch width is at least 28px');
});

test('window inline script parses cleanly and updates prompt progress without rebuilding buttons', () => {
  const { script } = extractWindowParts();
  assert.doesNotThrow(() => new Function(script));
  assert.match(script, /onProgress:function\([^)]*\)\{[^}]*updatePromptProgress\(\)/u);
});
