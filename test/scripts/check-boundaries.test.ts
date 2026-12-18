import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const scriptPath = fileURLToPath(
  new URL('../../scripts/check-boundaries.mjs', import.meta.url),
);

function writeFixture(root: string, relativePath: string, content: string): void {
  const fullPath = join(root, relativePath);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content);
}

function withRoot(
  files: Record<string, string>,
  assertion: (root: string) => void,
): void {
  const root = mkdtempSync(join(tmpdir(), 'check-boundaries-'));
  try {
    for (const [relativePath, content] of Object.entries(files)) {
      writeFixture(root, relativePath, content);
    }
    assertion(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function runChecker(root: string): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, [scriptPath, '--root', root], {
    encoding: 'utf8',
  });
  return {
    status: result.status,
    output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
  };
}

describe('check-boundaries driver import guard', () => {
  it('rejects postgres imported by an application file', () => {
    withRoot(
      {
        'src/features/demo/application/load.ts':
          "import 'server-only';\nimport postgres from 'postgres';\n",
      },
      (root) => {
        const { status, output } = runChecker(root);
        expect(status).not.toBe(0);
        expect(output).toContain('src/features/demo/application/load.ts');
        expect(output).toContain('postgres');
        expect(output).not.toContain(root);
      },
    );
  });

  const rejectedImports = [
    {
      name: 'kysely',
      file: 'src/features/demo/network/server/query.ts',
      packageName: 'kysely',
      source: "import 'server-only';\nimport { sql } from 'kysely';\n",
    },
    {
      name: 'kysely-postgres-js',
      file: 'src/features/demo/index.ts',
      packageName: 'kysely-postgres-js',
      source:
        "import 'server-only';\nimport { PostgresDialect } from 'kysely-postgres-js';\n",
    },
    {
      name: 'driver subpath',
      file: 'src/features/demo/network/server/subpath.ts',
      packageName: 'kysely-postgres-js',
      source:
        "import 'server-only';\nimport driver from 'kysely-postgres-js/driver';\n",
    },
    {
      name: 'type-only import',
      file: 'src/features/demo/network/server/types.ts',
      packageName: 'kysely',
      source:
        "import 'server-only';\nimport type { Kysely } from 'kysely';\n",
    },
    {
      name: 'feature cli import',
      file: 'src/features/demo/cli/main.ts',
      packageName: 'postgres',
      source: "import 'server-only';\nimport postgres from 'postgres';\n",
    },
  ];

  it.each(rejectedImports)(
    'rejects $name in $file',
    ({ file, packageName, source }) => {
      withRoot({ [file]: source }, (root) => {
        const { status, output } = runChecker(root);
        expect(status).not.toBe(0);
        expect(output).toContain(file);
        expect(output).toContain(packageName);
      });
    },
  );

  it.each([
    ['feature data store', 'src/features/demo/data/store.ts'],
    ['platform db store', 'src/platform/db/store.ts'],
  ])('allows postgres in a %s', (_label, file) => {
    withRoot(
      {
        [file]: "import 'server-only';\nimport postgres from 'postgres';\n",
      },
      (root) => {
        const { status } = runChecker(root);
        expect(status).toBe(0);
      },
    );
  });

  it('passes a clean tree', () => {
    withRoot(
      {
        'src/features/demo/domain/rule.ts': 'export const enabled = true;\n',
      },
      (root) => {
        const { status } = runChecker(root);
        expect(status).toBe(0);
      },
    );
  });

  it('does not flag zod as a driver import in an application file', () => {
    withRoot(
      {
        'src/features/demo/application/validate.ts':
          "import 'server-only';\nimport { z } from 'zod';\n",
      },
      (root) => {
        const { status, output } = runChecker(root);
        expect(status).not.toBe(0);
        expect(output).toContain('src/features/demo/application/validate.ts');
        expect(output).toContain('zod');
        expect(output).not.toContain('postgres');
        expect(output).not.toContain('kysely');
      },
    );
  });

  describe('platform observability runtime marker', () => {
    const file = 'src/platform/observability/trace.ts';

    it('rejects the module without a server-only marker', () => {
      withRoot({ [file]: 'export const enabled = true;\n' }, (root) => {
        const { status, output } = runChecker(root);
        expect(status).not.toBe(0);
        expect(output).toContain(file);
        expect(output).toContain('missing required "server-only" marker import');
      });
    });

    it('accepts the module with a server-only marker', () => {
      withRoot(
        { [file]: "import 'server-only';\nexport const enabled = true;\n" },
        (root) => {
          const { status } = runChecker(root);
          expect(status).toBe(0);
        },
      );
    });
  });
});
