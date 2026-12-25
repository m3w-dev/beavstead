import { describe, expect, it } from 'vitest';
import {
  canonicalOriginOf,
  isOriginAllowed,
  normalizeAllowlist,
  normalizeAllowlistEntry,
  resolveSameOriginRedirect,
  validateEgressUrl,
} from '../../../../src/features/egress/domain/url-policy';
import { expectEgressError } from '../support/egress-error';

describe('T-011 https-only egress URLs', () => {
  it.each([
    'http://allowed.test/path',
    'ws://allowed.test/path',
    'ftp://allowed.test/file',
    'file:///etc/passwd',
  ])('refuses non-https URL %s', (raw) => {
    expectEgressError(() => validateEgressUrl(raw), 'HTTPS_REQUIRED');
  });

  it('accepts an https URL and returns the parsed URL', () => {
    const url = validateEgressUrl('https://allowed.test/path?x=1#frag');

    expect(url).toBeInstanceOf(URL);
    expect(url.protocol).toBe('https:');
    expect(url.hostname).toBe('allowed.test');
    expect(url.pathname).toBe('/path');
  });
});

describe('T-019 egress URL and allowlist parser', () => {
  describe('validateEgressUrl', () => {
    it.each([
      '',
      'not a url',
      '//evil.test',
      'https://',
      'https://*',
      'https://*.allowed.test',
    ])('rejects malformed or wildcard URL %j as INVALID_URL', (raw) => {
      expectEgressError(() => validateEgressUrl(raw), 'INVALID_URL');
    });

    it.each([
      'https://user@allowed.test/path',
      'https://user:pass@allowed.test/path',
      'https://:pass@allowed.test/path',
      'https://allowed.test@evil.test/path',
    ])('rejects userinfo URL %s', (raw) => {
      expectEgressError(() => validateEgressUrl(raw), 'USERINFO_NOT_ALLOWED');
    });

    it.each([
      'https://allowed.test:8443/path',
      'https://allowed.test:80/path',
    ])('rejects explicit non-default port %s', (raw) => {
      expectEgressError(() => validateEgressUrl(raw), 'PORT_NOT_ALLOWED');
    });

    it('accepts explicit :443 because https canonicalizes it away', () => {
      const url = validateEgressUrl('https://allowed.test:443/path');

      expect(url.port).toBe('');
      expect(canonicalOriginOf(url)).toBe('https://allowed.test');
    });
  });

  describe('canonicalOriginOf', () => {
    it('lowercases the host, strips one trailing dot, and drops default port', () => {
      expect(canonicalOriginOf(new URL('https://ALLOWED.TEST./path'))).toBe(
        'https://allowed.test',
      );
      expect(canonicalOriginOf(new URL('https://allowed.test:443/path'))).toBe(
        'https://allowed.test',
      );
    });

    it('canonicalizes a numeric IPv4 alias to its dotted-quad host', () => {
      const url = validateEgressUrl('https://2130706433/');

      expect(url.hostname).toBe('127.0.0.1');
      expect(canonicalOriginOf(url)).toBe('https://127.0.0.1');
    });

    it('preserves IPv6 brackets', () => {
      expect(
        canonicalOriginOf(new URL('https://[2606:2800:220:1:248:1893:25c8:1946]/')),
      ).toBe('https://[2606:2800:220:1:248:1893:25c8:1946]');
    });

    it.each(['https://allowed.test../path', 'https://./', 'https://../'])(
      'rejects double trailing dot or empty host %s',
      (raw) => {
        expectEgressError(
          () => canonicalOriginOf(new URL(raw)),
          'INVALID_URL',
        );
      },
    );

    it('rejects non-https URLs and explicit non-default ports', () => {
      expectEgressError(
        () => canonicalOriginOf(new URL('http://allowed.test/')),
        'HTTPS_REQUIRED',
      );
      expectEgressError(
        () => canonicalOriginOf(new URL('https://allowed.test:8443/')),
        'PORT_NOT_ALLOWED',
      );
    });
  });

  describe('normalizeAllowlistEntry', () => {
    it.each([
      ['https://allowed.test', 'https://allowed.test'],
      ['https://allowed.test/', 'https://allowed.test'],
      ['https://ALLOWED.TEST/', 'https://allowed.test'],
      ['https://allowed.test:443/', 'https://allowed.test'],
      ['https://allowed.test.', 'https://allowed.test'],
      ['https://Allowed.Test.:443/', 'https://allowed.test'],
      ['https://2130706433/', 'https://127.0.0.1'],
      [
        'https://[2606:2800:220:1:248:1893:25c8:1946]/',
        'https://[2606:2800:220:1:248:1893:25c8:1946]',
      ],
    ])('normalizes %s to %s', (raw, expected) => {
      expect(normalizeAllowlistEntry(raw)).toBe(expected);
    });

    it.each([null, undefined, 42, {}, [], true])(
      'rejects non-string entry %j',
      (raw) => {
        expectEgressError(
          () => normalizeAllowlistEntry(raw),
          'INVALID_ALLOWLIST_ENTRY',
        );
      },
    );

    it.each([
      '',
      'not a url',
      '//allowed.test',
      'http://allowed.test',
      'https://user@allowed.test',
      'https://user:pass@allowed.test',
      'https://allowed.test@evil.test',
      'https://*.allowed.test',
      '*',
      'https://allowed.test:8443',
      'https://allowed.test/path',
      'https://allowed.test/?x=1',
      'https://allowed.test/#frag',
      'https://',
      'https://./',
      'https://../',
      'https://allowed.test../',
    ])('rejects invalid entry %j', (raw) => {
      expectEgressError(
        () => normalizeAllowlistEntry(raw),
        'INVALID_ALLOWLIST_ENTRY',
      );
    });
  });

  describe('normalizeAllowlist', () => {
    it('accepts an empty allowlist', () => {
      expect(normalizeAllowlist([])).toEqual([]);
    });

    it('normalizes entries while preserving manifest order', () => {
      expect(
        normalizeAllowlist([
          'https://B.test/',
          'https://a.test:443',
          'https://C.TEST.',
        ]),
      ).toEqual(['https://b.test', 'https://a.test', 'https://c.test']);
    });

    it.each([null, undefined, 'https://allowed.test', {}, 42])(
      'rejects non-array manifest %j',
      (entries) => {
        expectEgressError(
          () => normalizeAllowlist(entries),
          'INVALID_ALLOWLIST_ENTRY',
        );
      },
    );

    it.each([
      { entries: ['https://allowed.test/path'] },
      { entries: ['https://allowed.test/?x=1'] },
      { entries: ['https://allowed.test/#frag'] },
      {
        entries: ['https://allowed.test', 'https://other.test/path'],
      },
      {
        entries: ['https://allowed.test', 'https://*.allowed.test'],
      },
    ])(
      'invalidates the whole manifest when any entry is bad: %j',
      ({ entries }) => {
        expectEgressError(
          () => normalizeAllowlist(entries),
          'INVALID_ALLOWLIST_ENTRY',
        );
      },
    );
  });

  describe('isOriginAllowed', () => {
    const allowlist = ['https://allowed.test'];

    it('allows an exact canonical origin match', () => {
      expect(isOriginAllowed('https://allowed.test', allowlist)).toBe(true);
    });

    it.each([
      'https://evil-allowed.test',
      'https://allowed.test.evil.test',
      'https://sub.allowed.test',
      'http://allowed.test',
      'https://allowed.test:8443',
      'https://allowed.test/path',
    ])('does not allow non-matching origin %s', (origin) => {
      expect(isOriginAllowed(origin, allowlist)).toBe(false);
    });
  });

  describe('resolveSameOriginRedirect', () => {
    const current = new URL('https://allowed.test/start');

    it('accepts same-origin relative locations resolved against currentUrl', () => {
      expect(resolveSameOriginRedirect(current, '/next?x=1#frag').href).toBe(
        'https://allowed.test/next?x=1#frag',
      );
      expect(resolveSameOriginRedirect(current, 'next').href).toBe(
        'https://allowed.test/next',
      );
    });

    it('accepts absolute same-origin locations with uppercase, trailing dot, and :443', () => {
      expect(
        resolveSameOriginRedirect(current, 'https://allowed.test/next').href,
      ).toBe('https://allowed.test/next');

      const normalized = resolveSameOriginRedirect(
        current,
        'https://ALLOWED.TEST.:443/next',
      );
      expect(normalized.protocol).toBe('https:');
      expect(normalized.pathname).toBe('/next');
      expect(canonicalOriginOf(normalized)).toBe('https://allowed.test');
    });

    it('accepts a same-origin self redirect because loop detection is not policy here', () => {
      expect(resolveSameOriginRedirect(current, '/start').href).toBe(
        'https://allowed.test/start',
      );
    });

    it.each([
      '',
      '//evil.test/path',
      '/\\evil.test/path',
      'https://evil.test/path',
      'https://sub.allowed.test/path',
      'https://allowed.test:8443/path',
      'http://allowed.test/path',
      'javascript:alert(1)',
    ])('rejects unsafe or cross-origin location %j', (location) => {
      expectEgressError(
        () => resolveSameOriginRedirect(current, location),
        'REDIRECT_NOT_ALLOWED',
      );
    });

    it.each([
      'https://allowed.test/{{secret:token}}',
      '/next?token={{secret:token}}',
    ])('refuses a secret reference in Location %s', (location) => {
      expectEgressError(
        () => resolveSameOriginRedirect(current, location),
        'SECRET_REF_OUTSIDE_HEADERS',
      );
    });
  });
});
