import 'server-only';

import type { SecretResolver, SecretStore, VaultCipher, VaultScope } from './ports';

/** Dependencies required to build the broker secret resolver. */
export interface SecretResolverDependencies {
  readonly store: SecretStore;
  readonly cipher: VaultCipher;
}

/** Create a broker-side resolver that decrypts stored secrets on demand. */
export function createSecretResolver(deps: SecretResolverDependencies): SecretResolver {
  const { store, cipher } = deps;

  return {
    async resolve(scope: VaultScope, name: string): Promise<string | null> {
      const stored = await store.findSecret(scope, name);
      if (stored === null) {
        return null;
      }

      return cipher.decrypt(stored, {
        householdId: scope.householdId,
        modId: scope.modId,
        name,
      });
    },
  };
}
