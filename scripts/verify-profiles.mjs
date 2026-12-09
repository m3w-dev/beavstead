#!/usr/bin/env node
// Verify that one build artifact serves the same /healthz contract under both
// deployment profiles, refuses an unsupported profile at startup, and never
// claims hosted features in v1.
//
// Run the build first:
//   pnpm build && node scripts/verify-profiles.mjs
//
// Node built-ins only. Exits non-zero on any failed assertion.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverPath = path.join(repoRoot, '.next', 'standalone', 'server.js');
const HEALTH_PATH = '/healthz';
const STARTUP_TIMEOUT_MS = 30_000;
const INVALID_EXIT_TIMEOUT_MS = 15_000;
const REQUEST_TIMEOUT_MS = 1_000;
const STOP_GRACE_MS = 5_000;

/** @type {Set<import('node:child_process').ChildProcess>} */
const liveChildren = new Set();
let failures = 0;

process.on('SIGINT', () => {
  killAll();
  process.exit(130);
});
process.on('SIGTERM', () => {
  killAll();
  process.exit(143);
});

if (!existsSync(serverPath)) {
  console.error(
    `FAIL precondition: ${path.relative(repoRoot, serverPath)} not found.\n` +
      'Run `pnpm build` before `node scripts/verify-profiles.mjs`.',
  );
  process.exit(1);
}

function pass(label, evidence) {
  console.log(`PASS ${label} — ${evidence}`);
}

function fail(label, evidence) {
  failures += 1;
  console.error(`FAIL ${label} — ${evidence}`);
}

function check(label, condition, evidence) {
  if (condition) {
    pass(label, evidence);
  } else {
    fail(label, evidence);
  }
  return condition;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function killAll() {
  for (const child of liveChildren) {
    try {
      child.kill('SIGKILL');
    } catch {
      // Already gone.
    }
  }
  liveChildren.clear();
}

function lineContaining(text, needle) {
  const line = text
    .split(/\r?\n/)
    .find((candidate) => candidate.includes(needle));
  return line === undefined ? '(no matching log line)' : JSON.stringify(line.trim());
}

/** Environment for a profile run: no inherited control-plane variables. */
function profileEnv(profile, port) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/CONTROL.?PLANE/i.test(key)) {
      delete env[key];
    }
  }
  env.PROFILE = profile;
  env.PORT = String(port);
  // Bind loopback so the probe address is unambiguous.
  env.HOSTNAME = '127.0.0.1';
  return env;
}

function startServer(profile, port) {
  const child = spawn(process.execPath, [serverPath], {
    cwd: repoRoot,
    env: profileEnv(profile, port),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  liveChildren.add(child);

  const output = { text: '' };
  const append = (chunk) => {
    // Keep the buffer bounded while retaining enough for log assertions.
    if (output.text.length < 256_000) {
      output.text += chunk.toString();
    }
  };
  child.stdout.on('data', append);
  child.stderr.on('data', append);

  let exit = null;
  const exited = new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      exit = { code, signal };
      liveChildren.delete(child);
      resolve(exit);
    });
  });

  return { child, output, exited, getExit: () => exit, port, profile };
}

/**
 * Poll /healthz until a response arrives, the child exits, or the deadline
 * passes. A received HTTP response (any status) counts as "served".
 */
async function probeHealth(port, deadline, isDone = () => false) {
  let lastError = 'no attempt made';
  while (Date.now() < deadline) {
    if (isDone()) {
      return { stopped: true, error: 'child exited before answering' };
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}${HEALTH_PATH}`, {
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      return { status: response.status, bodyText: await response.text() };
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(200);
  }
  return { error: lastError };
}

async function stopServer(server) {
  if (server.getExit()) {
    return;
  }
  server.child.kill('SIGTERM');
  const outcome = await Promise.race([
    server.exited,
    sleep(STOP_GRACE_MS).then(() => null),
  ]);
  if (outcome === null && !server.getExit()) {
    server.child.kill('SIGKILL');
    await server.exited;
  }
}

async function verifyProfile(profile, port) {
  const server = startServer(profile, port);
  try {
    const result = await probeHealth(
      port,
      Date.now() + STARTUP_TIMEOUT_MS,
      () => server.getExit() !== null,
    );
    if (result.status === undefined) {
      fail(
        `${profile}: server answers ${HEALTH_PATH} on :${port}`,
        `no response within ${STARTUP_TIMEOUT_MS / 1000}s (${result.error})\n--- child output ---\n${server.output.text}`,
      );
      return;
    }

    check(
      `${profile}: GET ${HEALTH_PATH} returns 200`,
      result.status === 200,
      `status=${result.status}`,
    );

    let json;
    try {
      json = JSON.parse(result.bodyText);
    } catch {
      fail(`${profile}: body is JSON`, `body=${JSON.stringify(result.bodyText)}`);
      return;
    }

    const body = JSON.stringify(json);
    check(`${profile}: status is ok`, json.status === 'ok', `body=${body}`);
    check(
      `${profile}: profile is ${profile}`,
      json.profile === profile,
      `body=${body}`,
    );
    check(
      `${profile}: hostedFeatures is disabled`,
      json.hostedFeatures === 'disabled',
      `body=${body}`,
    );

    if (profile === 'hosted') {
      check(
        'hosted: startup output warns hosted-only features are disabled',
        server.output.text.includes('hosted-only features are disabled'),
        `log=${lineContaining(server.output.text, 'hosted-only features are disabled')}`,
      );
    }
  } finally {
    await stopServer(server);
  }
}

async function verifyInvalidProfile(port) {
  const server = startServer('banana', port);
  try {
    const deadline = Date.now() + INVALID_EXIT_TIMEOUT_MS;
    const served = await probeHealth(port, deadline, () => server.getExit() !== null);

    if (served.status !== undefined) {
      fail(
        'banana: process does not serve requests',
        `received HTTP ${served.status} from :${port} instead of failing startup\n--- child output ---\n${server.output.text}`,
      );
      return;
    }

    const exited =
      server.getExit() ??
      (await Promise.race([
        server.exited,
        sleep(Math.max(0, deadline - Date.now())).then(() => null),
      ]));

    if (exited === null || exited === undefined) {
      fail(
        'banana: process exits within 15s',
        `still running ${INVALID_EXIT_TIMEOUT_MS / 1000}s after launch\n--- child output ---\n${server.output.text}`,
      );
      return;
    }

    check(
      'banana: process exits non-zero',
      exited.code !== 0,
      `exitCode=${exited.code} signal=${exited.signal}`,
    );
    check(
      'banana: output mentions the rejected value',
      server.output.text.includes('banana'),
      `log=${lineContaining(server.output.text, 'banana')}`,
    );
  } finally {
    await stopServer(server);
  }
}

async function main() {
  // Same build artifact, two profiles.
  await verifyProfile('selfhosted', 18347);
  await verifyProfile('hosted', 18348);
  await verifyInvalidProfile(18349);

  if (failures > 0) {
    console.error(`\n${failures} assertion(s) failed.`);
    process.exitCode = 1;
  } else {
    console.log('\nAll profile checks passed.');
  }
}

main()
  .catch((error) => {
    console.error(`FAIL unexpected error — ${error instanceof Error ? error.stack : error}`);
    process.exitCode = 1;
  })
  .finally(() => {
    killAll();
  });
