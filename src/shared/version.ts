/**
 * Runtime version, kept in lockstep with the `version` field in `package.json`.
 *
 * A test reads `package.json` and asserts equality, so this constant is the
 * single runtime source of truth for the reported version.
 */
export const VERSION = '0.1.0';
