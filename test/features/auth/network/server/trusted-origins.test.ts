import { describe, expect, it } from 'vitest';
import {
  buildTrustedOrigins,
} from '../../../../../src/features/auth/network/server/trusted-origins';

function requestWithHost(url: string, host: string): Request {
  return new Request(url, { headers: { host } });
}

describe('buildTrustedOrigins', () => {
  it('dedupes the request URL and Host origins when they agree', () => {
    const request = requestWithHost(
      'http://127.0.0.1:8347/api/auth/email-otp/send-verification-otp',
      '127.0.0.1:8347',
    );

    expect(buildTrustedOrigins({}, request)).toEqual(['http://127.0.0.1:8347']);
  });

  it('includes both request URL and Host origins when they differ', () => {
    const request = requestWithHost(
      'http://localhost:8347/api/auth/email-otp/send-verification-otp',
      '127.0.0.1:8347',
    );

    const origins = buildTrustedOrigins({}, request);
    expect(origins).toHaveLength(2);
    expect(origins).toEqual(
      expect.arrayContaining(['http://localhost:8347', 'http://127.0.0.1:8347']),
    );
  });

  it('returns only the configured origin, ignoring the request', () => {
    const request = requestWithHost(
      'http://internal:8347/api/auth/email-otp/send-verification-otp',
      'internal:8347',
    );

    expect(
      buildTrustedOrigins({ baseURL: 'https://app.example.com' }, request),
    ).toEqual(['https://app.example.com']);
  });

  it('returns no origins when neither a baseURL nor a request exists', () => {
    expect(buildTrustedOrigins({})).toEqual([]);
  });

  it('normalizes a baseURL with a path to its origin', () => {
    expect(
      buildTrustedOrigins({ baseURL: 'https://app.example.com/tenant?x=1#fragment' }),
    ).toEqual(['https://app.example.com']);
  });
});
