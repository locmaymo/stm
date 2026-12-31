import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

interface CssRule {
  readonly selector: string;
  readonly declarations: ReadonlyMap<string, string>;
}

const APP_DIR = join(import.meta.dirname, '..', 'src', 'app');
const PANEL_CSS_FILES = [
  'app.css',
  'look.css',
  'motion.css',
  'tavern.css',
  'data.css',
  'settings.css',
  'extras.css',
  'welcome.css',
  'connect.css',
] as const;

/** Properties that create a containing block for `position: absolute` descendants. */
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

/** Strip comments and collect style rules, recursing into `@media` / `@supports`. */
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
      index += 1; // consume '{'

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

/** Split a CSS selector list by delimiter without splitting inside `(...)` or `[...]`. */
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

/**
 * Extract the rightmost compound selector (the actual element matched by a rule),
 * ignoring combinators inside `:has(...)`, `:is(...)`, `:not(...)`, `:where(...)`.
 */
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

/** True when a rule targets `.line2-words` or `.row-press` itself (not `::before`/`::after`). */
function targetsRowPressAncestor(selector: string): boolean {
  const subject = subjectOf(selector);
  if (/::(?:before|after)\b/u.test(subject)) return false;
  // Strip `:has(...)` and `:not(...)` conditions so `.line2:has(.row-press)` does not falsely match.
  const stripped = subject.replace(/:(?:has|not)\([^)]*\)/gu, '');
  return /\.(?:line2-words|row-press)(?![\w-])/u.test(stripped);
}

/** Find any CSS rule that would trap `.row-press::after` inside `.line2-words` or `.row-press`. */
function findRowPressTraps(css: string): string[] {
  const violations: string[] = [];
  for (const rule of parseCssRules(css)) {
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
  return violations;
}

/** Extract minimum negative percentage from an `inset` value like `calc(-3% - 2px)` or `-4%`. */
function negativePercentOf(insetValue: string): number {
  const match = /-(\d+(?:\.\d+)?)%/u.exec(insetValue);
  return match ? Number(match[1]) : 0;
}

test('the row-press CSS guard catches transforms, filters, will-change, contain, position, and animations', () => {
  const badSamples = [
    '.stm .line2:has(.row-press:active) > .line2-words { transform: translateX(3px); }',
    '.stm .line2 > :is(.badge, .line2-words) { transform: scale(.98); }',
    '.stm .line2-words { filter: brightness(.95); }',
    '.stm .line2-words { will-change: transform; }',
    '.stm .line2-words { contain: layout; }',
    '.stm .line2-words { position: relative; }',
    '.stm .line2-words { animation: stm-in .3s; }',
    '.stm .row-press { position: relative; }',
    '.stm .row-press:active { transform: scale(.97); }',
  ];
  for (const sample of badSamples) {
    assert.ok(findRowPressTraps(sample).length > 0, `expected guard to catch: ${sample}`);
  }
  // Allowed rules: `.row-press::after` itself and `.line2:has(.row-press)` background/siblings.
  const goodSamples = [
    '.stm .row-press::after { content: ""; position: absolute; inset: 0; }',
    '.stm .line2:has(.row-press:active) > .badge { transform: scale(.88); }',
    '.stm .line2:has(.row-press:active) { background-color: transparent; }',
    '.stm .line2-words { display: flex; flex-direction: column; }',
  ];
  for (const sample of goodSamples) {
    assert.deepEqual(findRowPressTraps(sample), [], `false positive on: ${sample}`);
  }
});

test('no panel stylesheet creates a containing block on .line2-words or .row-press', () => {
  for (const file of PANEL_CSS_FILES) {
    const css = readFileSync(join(APP_DIR, file), 'utf8');
    assert.deepEqual(findRowPressTraps(css), [], `${file} must not trap .row-press::after`);
  }
});

test('row press feedback moves only non-ancestor parts and keeps icons out of hit-testing', () => {
  const motion = readFileSync(join(APP_DIR, 'motion.css'), 'utf8');
  const app = readFileSync(join(APP_DIR, 'app.css'), 'utf8');
  const motionRules = parseCssRules(motion);
  const appRules = parseCssRules(app);

  assert.ok(
    motionRules.some((r) => r.selector.includes('.line2:has(.row-press:active') && r.declarations.has('background-color')),
    'pressed row shows background feedback',
  );
  assert.ok(
    motionRules.some((r) => r.selector.includes('> .badge') && r.declarations.get('pointer-events') === 'none'),
    'badge in a pressable row does not intercept pointer events',
  );
  assert.ok(
    motionRules.some((r) => r.selector.includes('> svg:last-child') && r.declarations.get('pointer-events') === 'none'),
    'trailing chevron in a pressable row does not intercept pointer events when transformed',
  );
  assert.ok(
    appRules.some((r) => r.selector === '.stm .row .ask' && r.declarations.get('z-index') === '1'),
    'hint button stays above .row-press::after even when .row-press sits inside .line2-words',
  );
});

test('every shrinking :active button in motion.css and app.css keeps its pre-press hit area', () => {
  const motion = readFileSync(join(APP_DIR, 'motion.css'), 'utf8');
  const app = readFileSync(join(APP_DIR, 'app.css'), 'utf8');
  const rules = [...parseCssRules(app), ...parseCssRules(motion)];

  const scaleRules = rules.filter((r) => {
    if (!r.selector.includes(':active')) return false;
    const transform = r.declarations.get('transform') ?? '';
    const match = /scale\(([\d.]+)\)/u.exec(transform);
    return match !== null && Number(match[1]) < 1 && !r.selector.includes('> .badge');
  });
  assert.ok(scaleRules.length >= 5, 'expected shrinking button press rules');

  for (const rule of scaleRules) {
    const scale = Number(/scale\(([\d.]+)\)/u.exec(rule.declarations.get('transform')!)![1]);
    const minNeededPercent = ((1 - scale) / (2 * scale)) * 100;
    const pseudoRule = rules.find(
      (candidate) => (candidate.selector === `${rule.selector}::after` || candidate.selector === `${rule.selector}::before`)
        && candidate.declarations.get('position') === 'absolute',
    );
    assert.ok(pseudoRule, `missing hit-area compensation pseudo-element for ${rule.selector}`);
    const pct = negativePercentOf(pseudoRule.declarations.get('inset') ?? '');
    assert.ok(
      pct >= minNeededPercent,
      `${pseudoRule.selector} inset (${pseudoRule.declarations.get('inset')}) must compensate at least ${minNeededPercent.toFixed(2)}% for scale(${scale})`,
    );
  }
});
