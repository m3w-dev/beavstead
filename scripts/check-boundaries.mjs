#!/usr/bin/env node
// Enforce the layering rules in AGENTS.md section 4 against src/**/*.ts(x).
//
// Node built-ins only. Exits 1 on any violation, 0 when clean.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptRepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let scanRoot = scriptRepoRoot;
let srcDir = path.join(scanRoot, 'src');

const LAYERS = new Set([
  'domain',
  'application',
  'data',
  'network',
  'presentation',
  'cli',
]);

// Framework and driver packages that must not reach runtime-neutral shared code.
// Pure libraries such as zod are allowed.
const FORBIDDEN_SHARED_PACKAGES = [
  'next',
  'react',
  'react-dom',
  'postgres',
  'kysely',
  'kysely-postgres-js',
  'better-auth',
  '@better-auth/',
];

// Database drivers may only be imported from feature data layers or platform db.
const DATABASE_DRIVER_PACKAGES = ['postgres', 'kysely', 'kysely-postgres-js'];

// Layers that may import another feature's public index.ts.
const CROSS_FEATURE_INDEX_IMPORTERS = new Set([
  'application',
  'data',
  'network',
  'feature-root',
  'feature-config',
  'app',
  'worker',
]);

const REASONS = {
  domain: 'domain may only import same-feature domain or shared',
  application: 'application may only import same-feature domain/application or shared',
  data: 'data may only import same-feature domain/application/data, platform, or shared',
  network:
    'network may only import same-feature application/domain/network or shared',
  presentation:
    'presentation may only import same-feature application/domain/query data/presentation, network client, shared, or components',
  cli: 'cli may only import same-feature application/data/domain/cli, platform, or shared',
  'feature-root': 'feature entrypoints may only import this feature, platform, or shared',
  'feature-config':
    'feature config modules may only import this feature, platform, or shared',
  app: 'app may only import feature entrypoints, platform, shared, or components',
  components: 'components may only import shared or other components',
  platform: 'platform may only import shared or other platform modules',
  worker: 'worker may only import feature entrypoints, platform, or shared',
  shared: 'shared may only import shared modules',
};

function toPosix(value) {
  return value.split(path.sep).join('/');
}

function relativeToRoot(file) {
  return toPosix(path.relative(scanRoot, file));
}

/** @returns {{kind: string, feature?: string, layer?: string, sublayer?: string, root?: string}} */
function classify(file) {
  const rel = relativeToRoot(file);

  if (rel === 'src/instrumentation.ts' || rel.startsWith('src/app/')) {
    return { kind: 'app', rel };
  }
  if (rel.startsWith('src/components/')) {
    return { kind: 'components', rel };
  }
  if (rel.startsWith('src/platform/')) {
    return { kind: 'platform', rel };
  }
  if (rel.startsWith('src/shared/')) {
    return { kind: 'shared', rel };
  }
  if (rel.startsWith('src/worker/')) {
    return { kind: 'worker', rel };
  }

  const featureMatch = rel.match(/^src\/features\/([^/]+)\/(.+)$/);
  if (featureMatch === null) {
    return { kind: 'unknown', rel };
  }

  const [, feature, rest] = featureMatch;
  if (rest === 'index.ts') {
    return { kind: 'feature-root', feature, root: 'index', rel };
  }
  if (rest === 'config.ts' || rest === 'config.tsx') {
    return { kind: 'feature-config', feature, root: 'config', rel };
  }

  const segments = rest.split('/');
  if (segments.length > 1 && LAYERS.has(segments[0])) {
    const result = { kind: 'feature-layer', feature, layer: segments[0], rel };
    if (segments[0] === 'network' && ['client', 'server', 'contracts'].includes(segments[1])) {
      result.sublayer = segments[1];
    }
    return result;
  }

  // Anything else in a feature is a non-entrypoint feature file.
  return { kind: 'feature-config', feature, root: 'other', rel };
}

function readSourceFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...readSourceFiles(full));
    } else if (entry.isFile() && /\.(?:[cm]?ts|tsx)$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

function isFile(candidate) {
  try {
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}

/** Resolve an internal base path to the file TypeScript would load. */
function resolveOnDisk(base) {
  const candidates = [];
  if (/\.(?:[cm]?ts|tsx)$/.test(base)) {
    candidates.push(base);
  }
  if (base.endsWith('.js')) {
    candidates.push(base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx'));
  }
  candidates.push(
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mts`,
    `${base}.cts`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
  );
  for (const candidate of candidates) {
    if (isFile(candidate)) {
      return path.normalize(candidate);
    }
  }
  return null;
}

/** Single- and double-quoted strings cannot span lines; JSX text often has a lone apostrophe. */
function closesOnSameLine(source, start, quote) {
  for (let index = start; index < source.length; index += 1) {
    if (source[index] === '\\') {
      index += 1;
      continue;
    }
    if (source[index] === quote) {
      return true;
    }
    if (source[index] === '\n') {
      return false;
    }
  }
  return false;
}

/**
 * Tokenize just enough of the source to find import/export specifiers while
 * ignoring comments and import-like text inside strings or templates.
 */
function tokenize(source) {
  const tokens = [];
  const length = source.length;
  let index = 0;
  let line = 1;

  while (index < length) {
    const char = source[index];

    if (char === '\n') {
      line += 1;
      index += 1;
      continue;
    }
    if (char === ' ' || char === '\t' || char === '\r') {
      index += 1;
      continue;
    }
    if (char === '/' && source[index + 1] === '/') {
      index += 2;
      while (index < length && source[index] !== '\n') {
        index += 1;
      }
      continue;
    }
    if (char === '/' && source[index + 1] === '*') {
      index += 2;
      while (index < length && !(source[index] === '*' && source[index + 1] === '/')) {
        if (source[index] === '\n') {
          line += 1;
        }
        index += 1;
      }
      index += 2;
      continue;
    }
    if (
      (char === "'" || char === '"') &&
      !closesOnSameLine(source, index + 1, char)
    ) {
      tokens.push({ type: 'punct', value: char, line });
      index += 1;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      const quote = char;
      const startLine = line;
      let value = '';
      index += 1;
      while (index < length) {
        const current = source[index];
        if (current === '\\') {
          value += source[index + 1] ?? '';
          index += 2;
          continue;
        }
        if (current === quote) {
          index += 1;
          break;
        }
        if (current === '\n') {
          line += 1;
        }
        value += current;
        index += 1;
      }
      tokens.push({ type: 'string', value, line: startLine });
      continue;
    }
    if (/[A-Za-z_$]/.test(char)) {
      const startLine = line;
      let value = '';
      while (index < length && /[A-Za-z0-9_$]/.test(source[index])) {
        value += source[index];
        index += 1;
      }
      tokens.push({ type: 'word', value, line: startLine });
      continue;
    }

    tokens.push({ type: 'punct', value: char, line });
    index += 1;
  }

  return tokens;
}

const STATEMENT_STARTERS = new Set([
  'import',
  'export',
  'const',
  'let',
  'var',
  'function',
  'class',
  'interface',
  'type',
  'async',
  'default',
]);

/** Find a `from "specifier"` after an import/export clause. */
function findFromSpecifier(tokens, start) {
  let depth = 0;
  for (let index = start; index < tokens.length; index += 1) {
    const token = tokens[index];

    if (token.type === 'punct') {
      if (token.value === '{' || token.value === '(' || token.value === '[') {
        depth += 1;
      } else if (token.value === '}' || token.value === ')' || token.value === ']') {
        depth -= 1;
      } else if (token.value === ';' && depth === 0) {
        return null;
      }
    }

    if (
      depth === 0 &&
      token.type === 'word' &&
      STATEMENT_STARTERS.has(token.value) &&
      !(index === start && token.value === 'type')
    ) {
      return null;
    }

    if (
      depth === 0 &&
      token.type === 'word' &&
      token.value === 'from' &&
      tokens[index + 1]?.type === 'string'
    ) {
      return tokens[index + 1];
    }
  }
  return null;
}

/** Extract { specifier, line } for static imports, re-exports, and dynamic import(). */
function findSpecifiers(source) {
  const tokens = tokenize(source);
  const specifiers = [];

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type !== 'word' || (token.value !== 'import' && token.value !== 'export')) {
      continue;
    }

    const next = tokens[index + 1];

    if (token.value === 'import') {
      if (next?.type === 'punct' && next.value === '.') {
        continue; // import.meta
      }
      if (next?.type === 'punct' && next.value === '(') {
        for (let inner = index + 2; inner < tokens.length; inner += 1) {
          if (tokens[inner].type === 'string') {
            specifiers.push({
              specifier: tokens[inner].value,
              line: token.line,
              sideEffect: false,
            });
            break;
          }
          if (tokens[inner].type === 'punct' && tokens[inner].value === ')') {
            break;
          }
        }
        continue;
      }
      if (next?.type === 'string') {
        specifiers.push({ specifier: next.value, line: token.line, sideEffect: true }); // side-effect import
        continue;
      }
    }

    const fromSpecifier = findFromSpecifier(tokens, index + 1);
    if (fromSpecifier !== null) {
      specifiers.push({
        specifier: fromSpecifier.value,
        line: token.line,
        sideEffect: false,
      });
    }
  }

  return specifiers;
}

function isInternalSpecifier(specifier) {
  return specifier.startsWith('.') || specifier.startsWith('@/');
}

function isForbiddenSharedPackage(specifier) {
  return FORBIDDEN_SHARED_PACKAGES.some((pkg) =>
    pkg.endsWith('/')
      ? specifier.startsWith(pkg)
      : specifier === pkg || specifier.startsWith(`${pkg}/`),
  );
}

function isDatabaseDriverSpecifier(specifier) {
  return DATABASE_DRIVER_PACKAGES.some(
    (pkg) => specifier === pkg || specifier.startsWith(`${pkg}/`),
  );
}

function isDatabaseDriverAllowed(importer) {
  return (
    (importer.kind === 'platform' && importer.rel.startsWith('src/platform/db/')) ||
    (importer.kind === 'feature-layer' && importer.layer === 'data')
  );
}

function isAllowedPresentationDataTarget(target) {
  return (
    /^src\/features\/[^/]+\/data\/(?:queries|mutations)\//.test(target.rel) ||
    /^src\/features\/[^/]+\/data\/query-keys\.(?:[cm]?ts|tsx)$/.test(target.rel)
  );
}

function describePackage(specifier) {
  return specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0];
}

/** @returns {{file: string, target: object} | null} */
function resolveTarget(fromFile, specifier) {
  if (!isInternalSpecifier(specifier)) {
    return null;
  }

  let base;
  if (specifier.startsWith('@/')) {
    base = path.resolve(srcDir, specifier.slice(2));
  } else {
    base = path.resolve(path.dirname(fromFile), specifier);
  }

  const resolved = resolveOnDisk(base);
  const targetFile = resolved ?? base;
  return { file: targetFile, target: classify(targetFile) };
}

function ruleKind(importer) {
  return importer.kind === 'feature-layer' ? importer.layer : importer.kind;
}

function targetReason(importer, target) {
  const sameFeature = target.feature !== undefined && target.feature === importer.feature;

  switch (ruleKind(importer)) {
    case 'domain':
      return target.kind === 'shared' ||
        (sameFeature && target.layer === 'domain')
        ? null
        : REASONS.domain;

    case 'application':
      return target.kind === 'shared' ||
        (sameFeature && (target.layer === 'domain' || target.layer === 'application'))
        ? null
        : REASONS.application;

    case 'data':
      return target.kind === 'shared' ||
        target.kind === 'platform' ||
        (sameFeature &&
          (target.layer === 'domain' ||
            target.layer === 'application' ||
            target.layer === 'data'))
        ? null
        : REASONS.data;

    case 'network':
      return target.kind === 'shared' ||
        (sameFeature &&
          (target.layer === 'application' ||
            target.layer === 'domain' ||
            target.layer === 'network'))
        ? null
        : REASONS.network;

    case 'presentation':
      return target.kind === 'shared' ||
        target.kind === 'components' ||
        (sameFeature &&
          (target.layer === 'application' ||
            target.layer === 'domain' ||
            (target.layer === 'data' && isAllowedPresentationDataTarget(target)) ||
            target.layer === 'presentation' ||
            (target.layer === 'network' && target.sublayer === 'client')))
        ? null
        : REASONS.presentation;

    case 'cli':
      return target.kind === 'shared' ||
        target.kind === 'platform' ||
        (sameFeature &&
          (target.layer === 'application' ||
            target.layer === 'data' ||
            target.layer === 'domain' ||
            target.layer === 'cli'))
        ? null
        : REASONS.cli;

    case 'feature-root':
    case 'feature-config':
      return target.kind === 'shared' ||
        target.kind === 'platform' ||
        (sameFeature &&
          (target.kind === 'feature-layer' ||
            target.kind === 'feature-root' ||
            target.kind === 'feature-config'))
        ? null
        : REASONS[ruleKind(importer)];

    case 'app':
      return target.kind === 'platform' ||
        target.kind === 'shared' ||
        target.kind === 'components' ||
        target.kind === 'feature-root' ||
        target.kind === 'app'
        ? null
        : REASONS.app;

    case 'components':
      return target.kind === 'shared' || target.kind === 'components'
        ? null
        : REASONS.components;

    case 'platform':
      return target.kind === 'shared' || target.kind === 'platform'
        ? null
        : REASONS.platform;

    case 'worker':
      return target.kind === 'platform' ||
        target.kind === 'shared' ||
        target.kind === 'feature-root' ||
        target.kind === 'worker'
        ? null
        : REASONS.worker;

    case 'shared':
      return target.kind === 'shared' ? null : REASONS.shared;

    default:
      return null;
  }
}

function checkSpecifier(importer, specifier) {
  const rule = ruleKind(importer);

  if (specifier === 'server-only' || specifier === 'client-only') {
    const requiredMarker = requiredMarkerFor(importer);
    if (requiredMarker === specifier) {
      return null;
    }
    if (requiredMarker === null) {
      return `${rule} has no required runtime marker and may not import "${specifier}"`;
    }
    return `expected required marker "${requiredMarker}", found "${specifier}"`;
  }

  if (specifier.startsWith('node:')) {
    if (rule === 'domain' || rule === 'application' || rule === 'shared') {
      return `${rule} may not import Node built-in "${specifier}"`;
    }
    return null;
  }

  if (isDatabaseDriverSpecifier(specifier) && !isDatabaseDriverAllowed(importer)) {
    return `database driver imports are only allowed in the data layer or platform db (found "${describePackage(specifier)}")`;
  }

  if (!isInternalSpecifier(specifier)) {
    if (rule === 'domain' || rule === 'application') {
      return `${rule} may not import external package "${describePackage(specifier)}"`;
    }
    if (rule === 'shared' && isForbiddenSharedPackage(specifier)) {
      return `shared may not import framework/driver package "${describePackage(specifier)}"`;
    }
    return null;
  }

  const resolved = resolveTarget(importer.file, specifier);
  if (resolved === null) {
    return null;
  }
  const { target } = resolved;

  if (target.kind === 'unknown') {
    return null;
  }

  const crossFeature =
    target.feature !== undefined && target.feature !== importer.feature;

  if (crossFeature) {
    if (!(target.kind === 'feature-root' && target.root === 'index')) {
      return `cross-feature imports must resolve to ${target.feature}/index.ts`;
    }
    if (CROSS_FEATURE_INDEX_IMPORTERS.has(rule)) {
      return null;
    }
  }

  return targetReason(importer, target);
}

function requiredMarkerFor(importer) {
  if (importer.kind === 'feature-layer') {
    if (
      importer.layer === 'application' ||
      importer.layer === 'data' ||
      importer.layer === 'cli'
    ) {
      return 'server-only';
    }
    if (importer.layer === 'network') {
      if (/^src\/features\/[^/]+\/network\/server\//.test(importer.rel)) {
        return 'server-only';
      }
      if (/^src\/features\/[^/]+\/network\/client\//.test(importer.rel)) {
        return 'client-only';
      }
    }
    if (
      importer.layer === 'presentation' &&
      /^src\/features\/[^/]+\/presentation\/client\//.test(importer.rel)
    ) {
      return 'client-only';
    }
    return null;
  }

  if (importer.kind === 'feature-root') {
    return 'server-only';
  }
  if (importer.kind === 'feature-config' && importer.root === 'config') {
    return 'server-only';
  }
  if (
    importer.kind === 'platform' &&
    (importer.rel.startsWith('src/platform/db/') ||
      importer.rel.startsWith('src/platform/email/') ||
      importer.rel.startsWith('src/platform/observability/'))
  ) {
    return 'server-only';
  }
  return null;
}

function findFeatureCycles(edges) {
  const adjacency = new Map();
  for (const edge of edges) {
    if (!adjacency.has(edge.from)) {
      adjacency.set(edge.from, []);
    }
    adjacency.get(edge.from).push(edge);
  }

  const violations = [];
  const visited = new Set();
  const visiting = new Set();
  const stack = [];

  function visit(feature) {
    visiting.add(feature);
    stack.push(feature);

    for (const edge of adjacency.get(feature) ?? []) {
      if (visiting.has(edge.to)) {
        const start = stack.indexOf(edge.to);
        const cycle = [...stack.slice(start), edge.to];
        violations.push({
          kind: 'import',
          file: edge.file,
          line: edge.line,
          specifier: edge.specifier,
          reason: `feature dependency cycle: ${cycle.join(' -> ')}`,
        });
      } else if (!visited.has(edge.to)) {
        visit(edge.to);
      }
    }

    stack.pop();
    visiting.delete(feature);
    visited.add(feature);
  }

  for (const feature of [...adjacency.keys()].sort()) {
    if (!visited.has(feature)) {
      visit(feature);
    }
  }

  return violations;
}

function parseArgs(argv) {
  let root = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--root') {
      if (root !== null) {
        return { error: 'duplicate --root option' };
      }
      const value = argv[index + 1];
      if (value === undefined || value === '' || value.startsWith('-')) {
        return { error: 'missing value for --root' };
      }
      root = value;
      index += 1;
      continue;
    }
    return { error: `unknown argument "${arg}"` };
  }
  return { root };
}

function main() {
  const { root, error } = parseArgs(process.argv.slice(2));
  if (error !== undefined) {
    console.error(`FAIL invalid arguments: ${error}`);
    console.error('Usage: check-boundaries.mjs [--root <dir>]');
    process.exitCode = 1;
    return;
  }

  const candidateRoot = root === null ? scriptRepoRoot : path.resolve(root);
  if (!existsSync(candidateRoot) || !statSync(candidateRoot).isDirectory()) {
    console.error(`FAIL precondition: root directory "${root ?? candidateRoot}" not found.`);
    process.exitCode = 1;
    return;
  }

  scanRoot = candidateRoot;
  srcDir = path.join(scanRoot, 'src');

  if (!existsSync(srcDir)) {
    console.error(`FAIL precondition: ${relativeToRoot(srcDir)} not found.`);
    process.exitCode = 1;
    return;
  }

  const violations = [];
  const featureEdges = [];
  const files = readSourceFiles(srcDir);

  for (const file of files) {
    const importer = { ...classify(file), file };
    const relFile = relativeToRoot(file);
    const source = readFileSync(file, 'utf8');
    const specifiers = findSpecifiers(source);

    const requiredMarker = requiredMarkerFor(importer);
    if (
      requiredMarker !== null &&
      !specifiers.some(
        (entry) => entry.sideEffect && entry.specifier === requiredMarker,
      )
    ) {
      violations.push({
        kind: 'marker',
        file: relFile,
        line: 1,
        specifier: requiredMarker,
        reason: `missing required "${requiredMarker}" marker import`,
      });
    }

    for (const { specifier, line } of specifiers) {
      const reason = checkSpecifier(importer, specifier);
      if (reason !== null) {
        violations.push({ kind: 'import', file: relFile, line, specifier, reason });
      }

      if (importer.feature !== undefined && isInternalSpecifier(specifier)) {
        const resolved = resolveTarget(file, specifier);
        if (resolved !== null) {
          const { target } = resolved;
          if (
            target.feature !== undefined &&
            target.feature !== importer.feature &&
            target.kind === 'feature-root' &&
            target.root === 'index'
          ) {
            featureEdges.push({
              from: importer.feature,
              to: target.feature,
              file: relFile,
              line,
              specifier,
            });
          }
        }
      }
    }
  }

  violations.push(...findFeatureCycles(featureEdges));

  violations.sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      (a.specifier ?? '').localeCompare(b.specifier ?? ''),
  );

  if (violations.length === 0) {
    console.log(`Layering check passed (${files.length} files).`);
    return;
  }

  for (const violation of violations) {
    if (violation.kind === 'marker') {
      console.log(`${violation.file}:${violation.line}: ${violation.reason}`);
    } else {
      console.log(
        `${violation.file}:${violation.line}: import "${violation.specifier}" -> ${violation.reason}`,
      );
    }
  }
  process.exitCode = 1;
}

main();
