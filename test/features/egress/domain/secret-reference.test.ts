import { describe, expect, it } from 'vitest';
import {
  SECRET_NAME_PATTERN,
  assertNoSecretReferenceOutsideHeaders,
  extractSecretReferenceNames,
  renderHeaderValue,
} from '../../../../src/features/egress/domain/secret-reference';
import { expectEgressError } from '../support/egress-error';

describe('T-012 header secret interpolation', () => {
  it('substitutes single and multiple references with surrounding text intact', () => {
    const secrets = new Map([
      ['api_key', 'sk-live-123'],
      ['tenant', 'acme'],
    ]);

    expect(renderHeaderValue('Bearer {{secret:api_key}}', secrets)).toBe(
      'Bearer sk-live-123',
    );
    expect(
      renderHeaderValue(
        '{{secret:tenant}}:{{secret:api_key}}:{{secret:tenant}}',
        secrets,
      ),
    ).toBe('acme:sk-live-123:acme');
  });

  it('throws SECRET_UNAVAILABLE for an unknown secret without leaking values', () => {
    const secretValue = 'sk-live-must-not-leak';
    const error = expectEgressError(
      () =>
        renderHeaderValue(
          '{{secret:present}} {{secret:missing}}',
          new Map([['present', secretValue]]),
        ),
      'SECRET_UNAVAILABLE',
    );

    expect(error.message).not.toContain(secretValue);
  });

  it.each([
    '{{secret:}}',
    '{{secret:api_key',
    '{{secret:api_key}',
    '{{secret:api key}}',
    '{{secret:api/key}}',
    '{{secret:outer{{secret:inner}}}}',
    `{{secret:${'a'.repeat(129)}}}`,
  ])('throws SECRET_REF_INVALID for malformed template %j', (template) => {
    expectEgressError(
      () => renderHeaderValue(template, new Map([['api_key', 'value']])),
      'SECRET_REF_INVALID',
    );
  });

  it('does not recursively expand a secret value containing another reference', () => {
    const secretValue = 'prefix-{{secret:second}}-suffix';
    const secrets = new Map([
      ['first', secretValue],
      ['second', 'must-not-be-resolved'],
    ]);
    const error = expectEgressError(
      () => renderHeaderValue('{{secret:first}}', secrets),
      'SECRET_REF_RESIDUE',
    );

    expect(error.message).not.toContain(secretValue);
    expect(error.message).not.toContain('must-not-be-resolved');
  });

  it('throws SECRET_REF_RESIDUE for a remaining non-secret {{ literal', () => {
    expectEgressError(
      () => renderHeaderValue('plain {{ literal', new Map<string, string>()),
      'SECRET_REF_RESIDUE',
    );
    expectEgressError(
      () =>
        renderHeaderValue(
          '{{secret:api_key}} {{',
          new Map([['api_key', 'value']]),
        ),
      'SECRET_REF_RESIDUE',
    );
  });

  it.each([
    'line\nbreak',
    'line\rbreak',
    '{{secret:api_key}}\r\nX-Evil: 1',
  ])('throws INVALID_HEADER_VALUE for CR/LF in template %j', (template) => {
    expectEgressError(
      () => renderHeaderValue(template, new Map([['api_key', 'value']])),
      'INVALID_HEADER_VALUE',
    );
  });

  it('throws INVALID_HEADER_VALUE for CR/LF in a resolved secret without leaking it', () => {
    const secretValue = 'value\r\nX-Injected: 1';
    const error = expectEgressError(
      () =>
        renderHeaderValue(
          '{{secret:api_key}}',
          new Map([['api_key', secretValue]]),
        ),
      'INVALID_HEADER_VALUE',
    );

    expect(error.message).not.toContain(secretValue);
  });
});

describe('T-012 secret reference extraction and name validation', () => {
  it('returns unique names in first-seen order', () => {
    expect(
      extractSecretReferenceNames(
        '{{secret:b}} {{secret:a}} {{secret:b}} {{secret:key_1.a-b}}',
      ),
    ).toEqual(['b', 'a', 'key_1.a-b']);
  });

  it('accepts a 128-character name and rejects a 129-character name via the pattern', () => {
    const name = 'a'.repeat(128);

    expect(SECRET_NAME_PATTERN.test(name)).toBe(true);
    expect(SECRET_NAME_PATTERN.test(`${name}b`)).toBe(false);
    expect(extractSecretReferenceNames(`{{secret:${name}}}`)).toEqual([name]);
  });

  it('leaves non-secret {{ literals alone for residue checks', () => {
    expect(
      extractSecretReferenceNames('plain {{ literal and {{notsecret}}'),
    ).toEqual([]);
  });

  it.each([
    '{{secret:}}',
    '{{secret:api_key',
    '{{secret:api key}}',
    '{{secret:a{{secret:b}}}}',
  ])('throws SECRET_REF_INVALID for malformed reference %j', (value) => {
    expectEgressError(
      () => extractSecretReferenceNames(value),
      'SECRET_REF_INVALID',
    );
  });

  it.each(['line\nbreak', 'line\rbreak'])(
    'throws INVALID_HEADER_VALUE for CR/LF in value %j',
    (value) => {
      expectEgressError(
        () => extractSecretReferenceNames(value),
        'INVALID_HEADER_VALUE',
      );
    },
  );
});

describe('T-013 secret references outside headers are refused', () => {
  it.each([
    'https://allowed.test/{{secret:api_key}}',
    'https://allowed.test/search?q={{secret:api_key}}',
    '{"token":"{{secret:api_key}}"}',
    'https://allowed.test/{{SeCrEt:api_key}}',
    'prefix {{secret:',
  ])('refuses literal secret reference in %s', (value) => {
    expectEgressError(
      () => assertNoSecretReferenceOutsideHeaders(value),
      'SECRET_REF_OUTSIDE_HEADERS',
    );
  });

  it.each([
    '',
    'https://allowed.test/path',
    'plain body with {{ literal',
    '{{notsecret}}',
    '{{ secret:api_key}}',
  ])('allows text without the literal marker: %j', (value) => {
    expect(() => assertNoSecretReferenceOutsideHeaders(value)).not.toThrow();
  });
});
