import 'server-only';

import type postgres from 'postgres';
import type { AllowlistPolicy } from '../../application/ports.ts';
import { normalizeAllowlist } from '../../domain/url-policy.ts';

interface ManifestRow {
  readonly manifest: unknown;
  readonly enabled: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function decodeManifest(raw: unknown): unknown {
  if (typeof raw !== 'string') {
    return raw;
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

/** Creates an allowlist policy backed by mod installation manifests. */
export function createManifestAllowlistPolicy(
  sql: postgres.Sql,
): AllowlistPolicy {
  return {
    async allowedOrigins(principal): Promise<readonly string[]> {
      if (principal.kind === 'core') {
        return [];
      }

      const rows = await sql<ManifestRow[]>`
        select manifest, enabled
        from mod_installations
        where household_id = ${principal.householdId}
          and mod_id = ${principal.modId}
        limit 1
      `;
      const row = rows[0];
      if (row === undefined || row.enabled !== true) {
        return [];
      }
      const manifest = decodeManifest(row.manifest);
      if (!isPlainObject(manifest)) {
        return [];
      }
      const egress = manifest.egress;
      if (egress === undefined) {
        return [];
      }
      return normalizeAllowlist(egress);
    },
  };
}
