/**
 * Integration-test support for the auth feature.
 *
 * Split by concern so no support module grows past the project's file limits:
 * `harness` boots isolated databases and auth instances, `fixtures` reads rows
 * and drives flows, `cookies` parses responses, `mailer` captures codes, and
 * `cli` runs the operator CLI against a migrated database.
 *
 * Nothing here is a test: Vitest's `include` pattern only picks up `*.test.ts`.
 */
export * from './cli';
export * from './cookies';
export * from './fixtures';
export * from './harness';
export * from './mailer';
