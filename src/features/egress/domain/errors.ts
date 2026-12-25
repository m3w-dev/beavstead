/** Error codes raised by egress policy and transport boundaries. */
export type EgressErrorCode =
  | 'INVALID_URL'
  | 'HTTPS_REQUIRED'
  | 'USERINFO_NOT_ALLOWED'
  | 'PORT_NOT_ALLOWED'
  | 'INVALID_ALLOWLIST_ENTRY'
  | 'HOST_NOT_ALLOWED'
  | 'REDIRECT_NOT_ALLOWED'
  | 'REDIRECT_LIMIT_EXCEEDED'
  | 'ADDRESS_DENIED'
  | 'SECRET_REF_INVALID'
  | 'SECRET_REF_RESIDUE'
  | 'SECRET_REF_OUTSIDE_HEADERS'
  | 'SECRET_UNAVAILABLE'
  | 'INVALID_HEADER_VALUE'
  | 'FORBIDDEN_HEADER'
  | 'BODY_TOO_LARGE'
  | 'RESPONSE_TOO_LARGE'
  | 'TIMEOUT'
  | 'TRANSPORT_ERROR';

/**
 * Error thrown for egress policy violations and transport failures.
 *
 * Messages must remain static and safe: never include secret values or
 * untrusted payload content.
 */
export class EgressError extends Error {
  readonly code: EgressErrorCode;

  constructor(code: EgressErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
    this.name = 'EgressError';
  }
}
