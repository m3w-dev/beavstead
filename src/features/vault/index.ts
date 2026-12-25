import 'server-only';

import type { DatabaseClient } from '../../platform/db/connection';
import { createSecretResolver as buildSecretResolver } from './application/secret-resolver';
import { createVaultWriter as buildVaultWriter } from './application/vault-service';
import type { SecretResolver, VaultWriter } from './application/ports';
import type { VaultKeyConfig } from './config';
import { createAesGcmCipher } from './data/crypto/aes-gcm-cipher';
import { createPostgresSecretStore } from './data/postgres/secret-store';

export { VaultKeyConfigError, readVaultKeyConfig } from './config';
export type { VaultKeyConfig } from './config';
export type {
  EncryptedSecret,
  SecretEncryptionContext,
  SecretMetadata,
  SecretResolver,
  SecretStore,
  StoredSecret,
  VaultCipher,
  VaultScope,
  VaultWriter,
  WriteSecretInput,
} from './application/ports';

/** Dependencies for a vault writer bound to the active environment config. */
export interface CreateVaultWriterOptions {
  readonly sql: DatabaseClient;
  readonly keyConfig: VaultKeyConfig;
}

/** Dependencies for a broker secret resolver bound to the active config. */
export interface CreateBrokerSecretResolverOptions {
  readonly sql: DatabaseClient;
  readonly keyConfig: VaultKeyConfig;
}

/** Create the write-only vault writer backed by PostgreSQL and AES-GCM. */
export function createVaultWriter(options: CreateVaultWriterOptions): VaultWriter {
  return buildVaultWriter({
    store: createPostgresSecretStore(options.sql),
    cipher: createAesGcmCipher(options.keyConfig),
  });
}

/** Create the broker secret resolver backed by PostgreSQL and AES-GCM. */
export function createBrokerSecretResolver(
  options: CreateBrokerSecretResolverOptions,
): SecretResolver {
  return buildSecretResolver({
    store: createPostgresSecretStore(options.sql),
    cipher: createAesGcmCipher(options.keyConfig),
  });
}
