import { describe, expect, it } from 'vitest';
import { buildHealthPayload, hostedBootNotice } from '../../src/platform/health';

describe('buildHealthPayload', () => {
  it('reports selfhosted with hosted features disabled', () => {
    expect(buildHealthPayload({ profile: 'selfhosted' }, '0.1.0')).toEqual({
      status: 'ok',
      profile: 'selfhosted',
      version: '0.1.0',
      hostedFeatures: 'disabled',
    });
  });

  it('reports hosted without claiming unavailable features', () => {
    expect(buildHealthPayload({ profile: 'hosted' }, '0.1.0')).toEqual({
      status: 'ok',
      profile: 'hosted',
      version: '0.1.0',
      hostedFeatures: 'disabled',
    });
  });

  it('echoes the version verbatim', () => {
    const payload = buildHealthPayload({ profile: 'selfhosted' }, '9.9.9-test');
    expect(payload.version).toBe('9.9.9-test');
  });
});

describe('hostedBootNotice', () => {
  it('warns that hosted-only features are disabled for hosted', () => {
    const notice = hostedBootNotice('hosted');
    expect(notice).not.toBeNull();
    expect(typeof notice).toBe('string');
    expect(notice).toContain('hosted-only features are disabled');
  });

  it('returns null for selfhosted', () => {
    expect(hostedBootNotice('selfhosted')).toBeNull();
  });
});
