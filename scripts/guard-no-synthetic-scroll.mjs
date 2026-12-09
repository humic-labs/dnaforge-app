#!/usr/bin/env node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCANNED_ROOTS = Object.freeze(['scripts', 'apps/desktop/scripts', 'e2e']);
const SOURCE_EXTENSION = /\.(?:[cm]?[jt]sx?)$/u;
const UNIT_TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const SELF_RELATIVE_PATH = 'scripts/guard-no-synthetic-scroll.mjs';

export const LEGACY_SYNTHETIC_SCROLL_QUARANTINE = Object.freeze({
  'apps/desktop/scripts/lib/pileup-performance-journey.mjs': 1,
  'apps/desktop/scripts/lib/pileup-wheel-reply-trace.mjs': 1,
});

const FORBIDDEN_PATTERNS = Object.freeze([
  {
    id: 'cdp-mouse-wheel',
    regex: /\btype\s*:\s*['"]mouseWheel['"]/gu,
    message:
      "Synthetic CDP Input.dispatchMouseEvent({ type: 'mouseWheel' }) is forbidden in scripts and E2E checks.",
  },
  {
    id: 'playwright-mouse-wheel',
    regex: /\.mouse\.wheel\s*\(/gu,
    message: 'Synthetic Playwright page.mouse.wheel(...) is forbidden in scripts and E2E checks.',
  },
  {
    id: 'synthetic-wheel-event',
    regex: /\bnew\s+(?:[A-Za-z_$][\w$]*\.)*WheelEvent\s*\(/gu,
    message:
      'Synthetic DOM new WheelEvent(...) is forbidden outside pure unit tests (*.test.* / *.spec.*).',
  },
]);

function walkFiles(rootDir, relativeBase, out) {
  const fullBase = path.join(rootDir, relativeBase);
  let stats;
  try {
    stats = statSync(fullBase);
  } catch {
    return;
  }
  if (!stats.isDirectory()) return;
  for (const entry of readdirSync(fullBase, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'out') continue;
    const rel = `${relativeBase}/${entry.name}`;
    if (entry.isDirectory()) {
      walkFiles(rootDir, rel, out);
    } else if (entry.isFile() && SOURCE_EXTENSION.test(entry.name)) {
      out.push(rel);
    }
  }
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

export function scanSourceForSyntheticScroll(relativePath, source) {
  const normalized = relativePath.replaceAll('\\', '/');
  if (normalized === SELF_RELATIVE_PATH || UNIT_TEST_FILE.test(normalized)) return [];
  const findings = [];
  for (const rule of FORBIDDEN_PATTERNS) {
    rule.regex.lastIndex = 0;
    let match;
    while ((match = rule.regex.exec(source)) !== null) {
      findings.push({
        path: normalized,
        line: lineNumberAt(source, match.index),
        rule: rule.id,
        snippet: match[0],
        message: rule.message,
      });
    }
  }
  return findings;
}

export function checkNoSyntheticScroll(repoRoot, quarantine = LEGACY_SYNTHETIC_SCROLL_QUARANTINE) {
  const files = [];
  for (const dir of SCANNED_ROOTS) walkFiles(repoRoot, dir, files);
  files.sort();
  const violations = [];
  const quarantinedCounts = new Map();
  for (const rel of files) {
    const source = readFileSync(path.join(repoRoot, rel), 'utf8');
    const findings = scanSourceForSyntheticScroll(rel, source);
    if (findings.length === 0) continue;
    const limit = Object.hasOwn(quarantine, rel) ? quarantine[rel] : 0;
    if (findings.length <= limit) {
      quarantinedCounts.set(rel, findings.length);
      continue;
    }
    for (const finding of findings.slice(limit)) {
      violations.push(finding);
    }
  }
  return { scannedFiles: files.length, violations, quarantinedCounts };
}

export function main() {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const { scannedFiles, violations } = checkNoSyntheticScroll(repoRoot);
  if (violations.length > 0) {
    for (const finding of violations) {
      console.error(
        `${finding.path}:${finding.line} [${finding.rule}] ${finding.snippet}\n  ${finding.message}\n  Use genuine macOS AppKit NSEvent input (e2e/electron/fixtures/native-wheel-input.mm) or a real user trackpad capture.`
      );
    }
    return 1;
  }
  console.log(
    `No new synthetic scroll or wheel calls found (${scannedFiles} script/E2E files checked).`
  );
  return 0;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = main();
}
