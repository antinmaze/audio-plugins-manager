import { describe, expect, it } from 'vitest';
import { identifyVendor } from '../src/renderer/vendor-brands';
import { pluginIcon, rejectPluginArtwork } from '../src/renderer/plugin-icons';
import manifest from '../src/assets/vendors/manifest.json';

describe('publisher identification', () => {
  it('uses the verified local Analog Obsession wordmark without inventing a web source', () => {
    const record = manifest.icons['analog-obsession'];
    expect(record.status).toBe('collected');
    expect(record.kind).toBe('local-bundle-artwork');
    expect(record.localSource.bundleIdentifier).toBe(
      'com.AnalogObsession.audiounit.BUSTERse',
    );
    expect(record.localSource.resource).toBe('Contents/Resources/OVER@2x.png');
    const brand = identifyVendor({
      bundleIdentifier: 'com.AnalogObsession.audiounit.BUSTERse',
    });
    expect(brand?.id).toBe('analog-obsession');
    expect(brand?.logo).toBeTruthy();
    expect(
      identifyVendor({ bundleIdentifier: 'com.analogobsession-fake.Test' }),
    ).toBeNull();
    expect(
      pluginIcon({
        format: 'AU',
        bundleIdentifier: 'com.AnalogObsession.audiounit.BUSTERse',
      }),
    ).toContain('data-icon-source="publisher"');
  });
  it('does not replace publisher artwork with a platform, partner or successor logo', () => {
    expect(manifest.icons['hofa-plugins'].sourceUrl).toContain(
      'cdn.hofa-plugins.de',
    );
    expect(manifest.icons.meldaproduction.sourceUrl).toContain(
      'meldaproduction-logo',
    );
    for (const id of ['variety-of-sound', 'exponential-audio', 'supertone']) {
      expect(manifest.icons[id as keyof typeof manifest.icons].status).toBe(
        'unavailable',
      );
    }
    expect(identifyVendor({ vendor: 'HOFA-Plugins' })?.logo).toBeTruthy();
    expect(identifyVendor({ vendor: 'Variety of Sound' })?.logo).toBeNull();
    expect(identifyVendor({ vendor: 'Supertone' })?.logo).toBeNull();
  });
  it.each([
    ['com.uaudio.UADx1176', 'Universal Audio'],
    ['com.universalaudio.effects.Echo', 'Universal Audio'],
    ['com.fabfilter.Pro-Q-4', 'FabFilter'],
    ['com.arturia.pkg.Filter', 'Arturia'],
    ['com.native-instruments.Kontakt', 'Native Instruments'],
    ['com.nativeinstruments.Kontakt', 'Native Instruments'],
  ])(
    'identifies the bounded publisher namespace %s',
    (bundleIdentifier, expected) => {
      expect(identifyVendor({ bundleIdentifier })?.name).toBe(expected);
    },
  );

  it.each([
    ['Copyright © 2026 Universal Audio, Inc.', 'Universal Audio'],
    ['UAUDIO', 'Universal Audio'],
    ['Copyright FabFilter Software Instruments', 'FabFilter'],
    ['Arturia S.A.', 'Arturia'],
    ['Native Instruments GmbH', 'Native Instruments'],
  ])('recognizes explicit publisher metadata %s', (vendor, expected) => {
    expect(identifyVendor({ vendor })?.name).toBe(expected);
  });

  it.each([
    'com.uaudio-fake.plugin',
    'org.other.com.uaudio.plugin',
    'com.fabfilterevil.plugin',
    'net.unknown.plugin',
  ])(
    'does not match partial or unrelated identifiers %s',
    (bundleIdentifier) => {
      expect(identifyVendor({ bundleIdentifier })).toBeNull();
    },
  );

  it('does not infer publishers from short initials or ambiguous copyright text', () => {
    for (const vendor of [
      'UA',
      'NI',
      'UA compatible',
      'Native Instruments & Arturia',
      'notfabfilter',
      null,
    ])
      expect(identifyVendor({ vendor })).toBeNull();
    expect(identifyVendor({})).toBeNull();
    expect(
      identifyVendor({ bundleIdentifier: 'com.uaudio.Test', vendor: 'Arturia' })
        ?.name,
    ).toBe('Universal Audio');
  });

  it('uses a bundled publisher logo only when product artwork is unavailable', () => {
    const plugin = {
      format: 'AU' as const,
      bundleIdentifier: 'com.uaudio.Test',
    };
    const publisher = pluginIcon(plugin);
    expect(publisher).toContain('data-icon-source="publisher"');
    expect(publisher).toContain(
      'Universal Audio — publisher logo, not product artwork',
    );
    expect(publisher).not.toContain('src="https:');
    expect(
      pluginIcon({ ...plugin, iconDataUrl: 'data:image/png;base64,AAAA' }),
    ).toContain('data-icon-source="embedded"');
    const failed = 'data:image/png;base64,YmFkLWJyYW5kLXRlc3Q=';
    rejectPluginArtwork(failed);
    expect(pluginIcon({ ...plugin, iconDataUrl: failed })).toContain(
      'data-icon-source="publisher"',
    );
  });
});
