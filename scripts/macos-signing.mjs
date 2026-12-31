// Only names of an installed identity and an existing Keychain profile are read.
// Credentials stay in the OS Keychain, never in source or build logs.
export function macosSigningConfiguration(environment = process.env) {
  const identity = environment.AUDIOPLUGINS_SIGNING_IDENTITY?.trim();
  const profile = environment.AUDIOPLUGINS_NOTARIZATION_PROFILE?.trim();
  const required = environment.AUDIOPLUGINS_REQUIRE_NOTARIZATION === '1';
  if (identity && !identity.startsWith('Developer ID Application: '))
    throw new Error(
      'Configured distribution signing requires an installed Developer ID Application identity.',
    );
  if ((profile || required) && !identity)
    throw new Error(
      'Notarization requires a Developer ID signing identity; ad-hoc fallback is forbidden.',
    );
  if (required && !profile)
    throw new Error(
      'Required notarization needs an existing Keychain profile.',
    );

  return {
    osxSign: {
      identity: identity || '-',
      identityValidation: Boolean(identity),
      continueOnError: false,
      preAutoEntitlements: false,
      preEmbedProvisioningProfile: false,
      // Ad-hoc signing has no Team ID for Hardened Runtime library validation.
      // Real Developer ID builds retain secure timestamps and Hardened Runtime.
      optionsForFile: () =>
        identity
          ? { hardenedRuntime: true }
          : { hardenedRuntime: false, timestamp: 'none' },
    },
    ...(profile ? { osxNotarize: { keychainProfile: profile } } : {}),
  };
}
