import { expect } from 'vitest';
import {
  EgressError,
  type EgressErrorCode,
} from '../../../../src/features/egress/domain/errors';

function assertEgressError(
  caught: unknown,
  code: EgressErrorCode,
): EgressError {
  expect(caught).toBeInstanceOf(EgressError);
  if (!(caught instanceof EgressError)) {
    throw new Error(`expected EgressError with code ${code}, got ${String(caught)}`);
  }
  const error = caught as EgressError;
  expect(error.name).toBe('EgressError');
  expect(error.code).toBe(code);
  expect(error.cause).toBeUndefined();
  return error;
}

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
  return assertEgressError(caught, code);
}

export async function expectEgressErrorAsync(
  fn: () => Promise<unknown>,
  code: EgressErrorCode,
): Promise<EgressError> {
  let caught: unknown;
  try {
    await fn();
  } catch (error) {
    caught = error;
  }
  return assertEgressError(caught, code);
}
