import { expect } from 'vitest';
import {
  EgressError,
  type EgressErrorCode,
} from '../../../../src/features/egress/domain/errors';

export function expectEgressError(
  fn: () => unknown,
  code: EgressErrorCode,
): EgressError {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(EgressError);
  if (!(caught instanceof EgressError)) {
    throw new Error(`expected EgressError with code ${code}, got ${String(caught)}`);
  }
  const error = caught as EgressError;
  expect(error.name).toBe('EgressError');
  expect(error.code).toBe(code);
  return error;
}
