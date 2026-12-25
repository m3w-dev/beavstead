import 'server-only';

import type postgres from 'postgres';
import type {
  SecretMetadata,
  SecretStore,
  StoredSecret,
  VaultScope,
} from '../../application/ports';

interface SecretMetadataRow {
  name: string;
  key_version: number;
  updated_at: Date;
}

interface StoredSecretRow {
  ciphertext: Uint8Array;
  key_version: number;
}

function toMetadata(row: SecretMetadataRow): SecretMetadata {
  return {
    name: row.name,
    keyVersion: row.key_version,
    updatedAt: row.updated_at,
  };
}

/** PostgreSQL-backed {@link SecretStore}. */
export function createPostgresSecretStore(sql: postgres.Sql): SecretStore {
  return {
    async upsertSecret(
      scope: VaultScope,
      name: string,
      stored: StoredSecret,
    ): Promise<SecretMetadata> {
      const rows = await sql<SecretMetadataRow[]>`
        insert into secrets (household_id, mod_id, name, ciphertext, key_version)
        values (
          ${scope.householdId},
          ${scope.modId},
          ${name},
          ${stored.ciphertext},
          ${stored.keyVersion}
        )
        on conflict (household_id, mod_id, name) do update
        set ciphertext = excluded.ciphertext,
            key_version = excluded.key_version,
            updated_at = now()
        returning name, key_version, updated_at
      `;
      const row = rows[0];
      if (row === undefined) {
        throw new Error('Secret upsert returned no row');
      }
      return toMetadata(row);
    },

    async findSecret(scope: VaultScope, name: string): Promise<StoredSecret | null> {
      const rows = await sql<StoredSecretRow[]>`
        select ciphertext, key_version
        from secrets
        where household_id = ${scope.householdId}
          and mod_id = ${scope.modId}
          and name = ${name}
        limit 1
      `;
      const row = rows[0];
      if (row === undefined) {
        return null;
      }
      return {
        ciphertext: new Uint8Array(row.ciphertext),
        keyVersion: row.key_version,
      };
    },

    async listSecrets(scope: VaultScope): Promise<readonly SecretMetadata[]> {
      const rows = await sql<SecretMetadataRow[]>`
        select name, key_version, updated_at
        from secrets
        where household_id = ${scope.householdId}
          and mod_id = ${scope.modId}
        order by name asc
      `;
      return rows.map(toMetadata);
    },

    async deleteSecret(scope: VaultScope, name: string): Promise<boolean> {
      const result = await sql`
        delete from secrets
        where household_id = ${scope.householdId}
          and mod_id = ${scope.modId}
          and name = ${name}
      `;
      return result.count > 0;
    },
  };
}
