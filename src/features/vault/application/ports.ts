import 'server-only';

/** Scope identifying which household and mod own a secret. */
export interface VaultScope {
  readonly householdId: string;
  readonly modId: string;
}

/** Context bound into ciphertext authentication for one secret. */
export interface SecretEncryptionContext {
  readonly householdId: string;
  readonly modId: string;
  readonly name: string;
}

/** Ciphertext and key version produced by a {@link VaultCipher}. */
export interface EncryptedSecret {
  readonly ciphertext: Uint8Array;
  readonly keyVersion: number;
}

/** Encrypts and decrypts secrets using versioned vault keys. */
export interface VaultCipher {
  encrypt(plaintext: string, context: SecretEncryptionContext): EncryptedSecret;
  decrypt(encrypted: EncryptedSecret, context: SecretEncryptionContext): string;
}

/** Thrown when an encrypted vault secret cannot be decrypted safely. */
export class VaultDecryptError extends Error {
  constructor(message = 'Unable to decrypt vault secret', options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'VaultDecryptError';
  }
}

/** Input for writing a secret value into a scoped vault entry. */
export interface WriteSecretInput extends VaultScope {
  readonly name: string;
  readonly value: string;
}

/** Non-sensitive metadata describing a stored secret. */
export interface SecretMetadata {
  readonly name: string;
  readonly keyVersion: number;
  readonly updatedAt: Date;
}

/** Stored ciphertext and key version for one secret. */
export interface StoredSecret {
  readonly ciphertext: Uint8Array;
  readonly keyVersion: number;
}

/** Persistence for encrypted secrets scoped by household and mod. */
export interface SecretStore {
  upsertSecret(
    scope: VaultScope,
    name: string,
    stored: StoredSecret,
  ): Promise<SecretMetadata>;
  findSecret(scope: VaultScope, name: string): Promise<StoredSecret | null>;
  listSecrets(scope: VaultScope): Promise<readonly SecretMetadata[]>;
  deleteSecret(scope: VaultScope, name: string): Promise<boolean>;
}

/** Write-only vault API exposing metadata without any way to read values. */
export interface VaultWriter {
  write(input: WriteSecretInput): Promise<SecretMetadata>;
  list(scope: VaultScope): Promise<readonly SecretMetadata[]>;
  remove(scope: VaultScope, name: string): Promise<boolean>;
}

/** Broker-side seam for resolving a stored secret to plaintext. */
export interface SecretResolver {
  resolve(scope: VaultScope, name: string): Promise<string | null>;
}
