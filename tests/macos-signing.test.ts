import { describe, expect, it } from 'vitest';
import { macosSigningConfiguration } from '../scripts/macos-signing.mjs';

describe('explicit macOS distribution signing configuration', () => {
  it('keeps the existing ad-hoc preview explicit without claiming notarization', () => {
    const config = macosSigningConfiguration({});
    expect(config.osxSign.identity).toBe('-');
    expect(config.osxSign.continueOnError).toBe(false);
    expect(config.osxSign.optionsForFile()).toEqual({
      hardenedRuntime: false,
      timestamp: 'none',
    });
    expect(config).not.toHaveProperty('osxNotarize');
  });

  it('enables validated Developer ID signing, Hardened Runtime and keychain-profile notarization together', () => {
    const config = macosSigningConfiguration({
      AUDIOPLUGINS_SIGNING_IDENTITY:
        'Developer ID Application: Example (TESTTEAM)',
      AUDIOPLUGINS_NOTARIZATION_PROFILE: 'existing-notary-profile',
      AUDIOPLUGINS_REQUIRE_NOTARIZATION: '1',
    });
    expect(config.osxSign.identityValidation).toBe(true);
    expect(config.osxSign.continueOnError).toBe(false);
    expect(config.osxSign.optionsForFile()).toEqual({ hardenedRuntime: true });
    expect(config.osxNotarize).toEqual({
      keychainProfile: 'existing-notary-profile',
    });
  });

  it.each([
    { AUDIOPLUGINS_REQUIRE_NOTARIZATION: '1' },
    { AUDIOPLUGINS_NOTARIZATION_PROFILE: 'profile' },
    {
      AUDIOPLUGINS_SIGNING_IDENTITY: '-',
      AUDIOPLUGINS_NOTARIZATION_PROFILE: 'profile',
    },
    {
      AUDIOPLUGINS_SIGNING_IDENTITY: 'Apple Development: Example',
      AUDIOPLUGINS_NOTARIZATION_PROFILE: 'profile',
    },
    {
      AUDIOPLUGINS_SIGNING_IDENTITY: 'Developer ID Application: Example',
      AUDIOPLUGINS_REQUIRE_NOTARIZATION: '1',
    },
  ])(
    'refuses incomplete trusted-release credentials %# rather than downgrading silently',
    (env) => {
      expect(() => macosSigningConfiguration(env)).toThrow();
    },
  );
});
