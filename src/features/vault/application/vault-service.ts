import 'server-only';

import type {
  SecretMetadata,
  SecretStore,
  VaultCipher,
  VaultScope,
  VaultWriter,
  WriteSecretInput,
} from './ports';

/** Dependencies required to build a write-only vault writer. */
export interface VaultWriterDependencies {
  readonly store: SecretStore;
  readonly cipher: VaultCipher;
}

/** Create a write-only vault API over a secret store and cipher. */
export function createVaultWriter(deps: VaultWriterDependencies): VaultWriter {
  const { store, cipher } = deps;

  return {
    async write(input: WriteSecretInput): Promise<SecretMetadata> {
      const scope: VaultScope = {
        householdId: input.householdId,
        modId: input.modId,
      };
      const context = {
        householdId: input.householdId,
        modId: input.modId,
        name: input.name,
      };
      const encrypted = cipher.encrypt(input.value, context);
      return store.upsertSecret(scope, input.name, encrypted);
    },

    async list(scope: VaultScope): Promise<readonly SecretMetadata[]> {
      return store.listSecrets(scope);
    },

    async remove(scope: VaultScope, name: string): Promise<boolean> {
      return store.deleteSecret(scope, name);
    },
  };
}
