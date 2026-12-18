/** Number of digits in a valid PIN. */
export const PIN_LENGTH = 6;

const PIN_PATTERN = new RegExp(`^[0-9]{${PIN_LENGTH}}$`);

/** Thrown when a PIN does not match the expected {@link PIN_LENGTH} ASCII digits. */
export class InvalidPinError extends Error {
  /** The rejected PIN value. */
  readonly value: string;

  constructor(value: string) {
    super(`Invalid PIN: expected exactly ${PIN_LENGTH} ASCII digits`);
    this.name = 'InvalidPinError';
    this.value = value;
  }
}

/** Whether `pin` is exactly six ASCII digits. */
export function isValidPin(pin: string): boolean {
  return PIN_PATTERN.test(pin);
}
