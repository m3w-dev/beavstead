/** Roles a household member can hold. */
export type Role = 'admin' | 'member' | 'limited';

/**
 * Reserved address for the single household device account.
 *
 * The device user pairs with a PIN rather than an emailed sign-in code, so it
 * must never be invited or used for an interactive login.
 */
export const DEVICE_EMAIL = 'device@beavstead.invalid';

/** Display name shown for the reserved device account. */
export const DEVICE_DISPLAY_NAME = 'Household display';
