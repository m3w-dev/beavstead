import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { VERSION } from '../../src/shared/version';

/**
 * End-to-end smoke tests for the worker entrypoint.
 *
 * The worker is the second entrypoint of the single image, so these tests run
 * the *built* bundle rather than importing the source. `beforeAll` invokes the
 * real `pnpm build:worker` so the test cannot drift from the shipped esbuild
 * flags and works on a fresh clone (where `dist/` does not exist yet).
 */

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DIST_WORKER = path.join(REPO_ROOT, 'dist', 'worker.js');

const BOOT_TIMEOUT_MS = 5_000;
const EXIT_TIMEOUT_MS = 5_000;
const INVALID_PROFILE_TIMEOUT_MS = 10_000;
const TEST_TIMEOUT_MS = 15_000;
const HEARTBEAT_MS = 50;

beforeAll(() => {
  try {
    execFileSync('pnpm', ['build:worker'], {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 120_000,
      encoding: 'utf8',
    });
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string };
    throw new Error(
      [
        '`pnpm build:worker` failed; the worker bundle could not be produced.',
        '--- stdout ---',
        failure.stdout ?? '',
        '--- stderr ---',
        failure.stderr ?? '',
      ].join('\n'),
      { cause: error },
    );
  }
}, 120_000);

interface ExitOutcome {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

interface WorkerProcess {
  readonly child: ChildProcess;
  /** Combined stdout and stderr, in arrival order. */
  output(): string;
  stdout(): string;
  stderr(): string;
  /** Poll until `pattern` appears in the combined output or the deadline passes. */
  waitForOutput(pattern: string | RegExp, timeoutMs: number): Promise<void>;
  /** Resolve with the exit outcome, or SIGKILL and reject after the deadline. */
  waitForExit(timeoutMs: number): Promise<ExitOutcome>;
  /** Hard-kill if needed and remove the temp directory. */
  dispose(): Promise<void>;
}

const liveWorkers = new Set<WorkerProcess>();
/** Kept alive across the lifecycle tests; disposed in its own `afterAll`. */
let sharedWorker: WorkerProcess | undefined;

afterEach(async () => {
  for (const worker of [...liveWorkers]) {
    if (worker === sharedWorker) {
      continue;
    }
    await worker.dispose();
  }
});

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function includesOrMatches(text: string, pattern: string | RegExp): boolean {
  return typeof pattern === 'string' ? text.includes(pattern) : pattern.test(text);
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

/**
 * Copy the built bundle into an isolated directory with no `node_modules` and
 * run `node worker.js` from there. This proves the bundle is self-contained.
 */
function spawnWorker(env: Record<string, string>): WorkerProcess {
  const dir = mkdtempSync(path.join(tmpdir(), 'beavstead-worker-'));
  copyFileSync(DIST_WORKER, path.join(dir, 'worker.js'));
  // The repo declares "type": "module"; mirror it so the ESM bundle runs as
  // ESM outside the repo. This is not a dependency and does not weaken the
  // self-contained check.
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ type: 'module' }));

  const child = spawn(process.execPath, ['worker.js'], {
    cwd: dir,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdoutText = '';
  let stderrText = '';
  let combinedText = '';

  const append = (target: 'stdout' | 'stderr', chunk: Buffer | string): void => {
    const text = chunk.toString();
    if (target === 'stdout') {
      stdoutText += text;
    } else {
      stderrText += text;
    }
    combinedText += text;
  };

  child.stdout?.on('data', (chunk: Buffer) => append('stdout', chunk));
  child.stderr?.on('data', (chunk: Buffer) => append('stderr', chunk));

  let exitOutcome: ExitOutcome | null = null;
  let resolveExit: (outcome: ExitOutcome) => void = () => {};
  const exitPromise = new Promise<ExitOutcome>((resolve) => {
    resolveExit = resolve;
  });

  // Resolve on 'close', not 'exit': 'close' fires after stdio has been fully
  // drained, so whatever the worker logged just before exiting is captured.
  const settle = (outcome: ExitOutcome): void => {
    if (exitOutcome !== null) {
      return;
    }
    exitOutcome = outcome;
    resolveExit(outcome);
  };

  child.once('error', (error: Error) => {
    append('stderr', `spawn error: ${error.message}\n`);
    settle({ code: null, signal: null });
  });
  child.once('close', (code: number | null, signal: NodeJS.Signals | null) => {
    settle({ code, signal });
  });

  const worker: WorkerProcess = {
    child,
    output: () => combinedText,
    stdout: () => stdoutText,
    stderr: () => stderrText,
    waitForOutput(pattern, timeoutMs) {
      return new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + timeoutMs;
        const timer = setInterval(() => {
          if (includesOrMatches(combinedText, pattern)) {
            clearInterval(timer);
            resolve();
            return;
          }
          if (exitOutcome !== null) {
            clearInterval(timer);
            reject(
              new Error(
                `worker exited (code=${String(exitOutcome.code)}, signal=${String(exitOutcome.signal)}) ` +
                  `before output matched ${String(pattern)}.\n--- output ---\n${combinedText}`,
              ),
            );
            return;
          }
          if (Date.now() >= deadline) {
            clearInterval(timer);
            reject(
              new Error(
                `timed out after ${timeoutMs}ms waiting for output matching ` +
                  `${String(pattern)}.\n--- output ---\n${combinedText}`,
              ),
            );
          }
        }, 10);
      });
    },
    waitForExit(timeoutMs) {
      if (exitOutcome !== null) {
        return Promise.resolve(exitOutcome);
      }
      return new Promise<ExitOutcome>((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) {
            return;
          }
          settled = true;
          child.kill('SIGKILL');
          reject(
            new Error(
              `worker did not exit within ${timeoutMs}ms; sent SIGKILL.\n` +
                `--- output ---\n${combinedText}`,
            ),
          );
        }, timeoutMs);

        void exitPromise.then((outcome) => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          resolve(outcome);
        });
      });
    },
    async dispose() {
      liveWorkers.delete(worker);
      if (exitOutcome === null) {
        child.kill('SIGKILL');
        await Promise.race([exitPromise, delay(EXIT_TIMEOUT_MS)]);
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };

  liveWorkers.add(worker);
  return worker;
}

const SELFHOSTED_ENV = {
  PROFILE: 'selfhosted',
  WORKER_HEARTBEAT_MS: String(HEARTBEAT_MS),
};

function currentWorker(): WorkerProcess {
  if (sharedWorker === undefined) {
    throw new Error('the shared selfhosted worker was not started');
  }
  return sharedWorker;
}

describe('selfhosted worker lifecycle', () => {
  // Spawn once; each case waits for the shared boot line so a broken worker
  // fails every case individually instead of skipping the rest of the suite.
  beforeAll(() => {
    sharedWorker = spawnWorker(SELFHOSTED_ENV);
  }, TEST_TIMEOUT_MS);

  afterAll(async () => {
    await sharedWorker?.dispose();
    sharedWorker = undefined;
  });

  it(
    'logs a start line with the profile and version',
    async () => {
      const worker = currentWorker();
      await worker.waitForOutput('worker started', BOOT_TIMEOUT_MS);
      expect(worker.stdout()).toContain('worker started');
      expect(worker.stdout()).toContain('profile=selfhosted');
      expect(worker.stdout()).toContain(`version=${VERSION}`);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'logs a heartbeat repeatedly on the configured interval',
    async () => {
      const worker = currentWorker();
      await worker.waitForOutput('worker started', BOOT_TIMEOUT_MS);
      await worker.waitForOutput(
        /worker heartbeat[\s\S]*worker heartbeat/,
        BOOT_TIMEOUT_MS,
      );
      expect(countOccurrences(worker.stdout(), 'worker heartbeat')).toBeGreaterThanOrEqual(2);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'exits 0 on SIGTERM after logging that it is stopping',
    async () => {
      const worker = currentWorker();
      await worker.waitForOutput('worker started', BOOT_TIMEOUT_MS);
      // Synchronise on a heartbeat so the signal cannot race handler setup.
      await worker.waitForOutput('worker heartbeat', BOOT_TIMEOUT_MS);
      worker.child.kill('SIGTERM');
      const exit = await worker.waitForExit(EXIT_TIMEOUT_MS);
      expect(exit.code).toBe(0);
      expect(worker.stdout()).toContain('worker stopping');
    },
    TEST_TIMEOUT_MS,
  );
});

it(
  'exits 0 on SIGINT after logging that it is stopping',
  async () => {
    const worker = spawnWorker(SELFHOSTED_ENV);
    try {
      await worker.waitForOutput('worker started', BOOT_TIMEOUT_MS);
      // Synchronise on a heartbeat so the signal cannot race handler setup.
      await worker.waitForOutput('worker heartbeat', BOOT_TIMEOUT_MS);
      worker.child.kill('SIGINT');
      const exit = await worker.waitForExit(EXIT_TIMEOUT_MS);
      expect(exit.code).toBe(0);
      expect(worker.stdout()).toContain('worker stopping');
    } finally {
      await worker.dispose();
    }
  },
  TEST_TIMEOUT_MS,
);

it(
  'emits no unhandled rejection, Error, or not-implemented on stderr across boot and shutdown',
  async () => {
    const worker = spawnWorker(SELFHOSTED_ENV);
    try {
      await worker.waitForOutput('worker started', BOOT_TIMEOUT_MS);
      await worker.waitForOutput('worker heartbeat', BOOT_TIMEOUT_MS);
      worker.child.kill('SIGTERM');
      const exit = await worker.waitForExit(EXIT_TIMEOUT_MS);
      expect(exit.code).toBe(0);
      expect(worker.stderr()).not.toContain('UnhandledPromiseRejection');
      expect(worker.stderr()).not.toContain('Error:');
      expect(worker.stderr()).not.toContain('not implemented');
    } finally {
      await worker.dispose();
    }
  },
  TEST_TIMEOUT_MS,
);

it(
  'boots under the hosted profile and keeps running',
  async () => {
    const worker = spawnWorker({
      PROFILE: 'hosted',
      WORKER_HEARTBEAT_MS: String(HEARTBEAT_MS),
    });
    try {
      await worker.waitForOutput('worker started', BOOT_TIMEOUT_MS);
      expect(worker.stdout()).toContain('profile=hosted');
      // The hosted boot notice accompanies the start line. `main.ts` writes it
      // with console.warn, so accept it on either stream.
      await worker.waitForOutput('hosted-only features are disabled', BOOT_TIMEOUT_MS);
      expect(worker.output()).toContain('hosted-only features are disabled');
      // A heartbeat proves it did not crash after logging the start line.
      await worker.waitForOutput('worker heartbeat', BOOT_TIMEOUT_MS);
      expect(worker.child.exitCode).toBeNull();
    } finally {
      await worker.dispose();
    }
  },
  TEST_TIMEOUT_MS,
);

it(
  'rejects an invalid profile with a non-zero exit and the rejected value',
  async () => {
    const worker = spawnWorker({
      PROFILE: 'banana',
      WORKER_HEARTBEAT_MS: String(HEARTBEAT_MS),
    });
    try {
      const exit = await worker.waitForExit(INVALID_PROFILE_TIMEOUT_MS);
      expect(typeof exit.code).toBe('number');
      expect(exit.code).not.toBe(0);
      expect(worker.output()).toContain('banana');
    } finally {
      await worker.dispose();
    }
  },
  TEST_TIMEOUT_MS,
);

it(
  'rejects an out-of-range WORKER_HEARTBEAT_MS at boot without starting or heartbeating',
  async () => {
    // 2^31 overflows setInterval, which Node clamps to 1 ms: accepting it would
    // flood the log, so the worker must refuse to boot instead.
    const worker = spawnWorker({
      PROFILE: 'selfhosted',
      WORKER_HEARTBEAT_MS: '2147483648',
    });
    try {
      const exit = await worker.waitForExit(INVALID_PROFILE_TIMEOUT_MS);
      expect(typeof exit.code).toBe('number');
      expect(exit.code).not.toBe(0);
      expect(worker.output()).toContain('invalid configuration');
      expect(worker.output()).toContain('2147483648');
      // Rejected before boot: no start line and no heartbeat may ever appear.
      expect(worker.output()).not.toContain('worker started');
      expect(worker.output()).not.toContain('worker heartbeat');
    } finally {
      await worker.dispose();
    }
  },
  TEST_TIMEOUT_MS,
);
