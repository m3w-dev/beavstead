import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VERSION } from '../../src/shared/version';

const packageJson = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { version: string };

describe('VERSION', () => {
  it('matches the version field in package.json', () => {
    expect(VERSION).toBe(packageJson.version);
  });
});
