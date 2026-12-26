import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import catalog from '../src/shared/vendor-catalog.json';
import manifest from '../src/assets/vendors/manifest.json';
import { identifyVendor, vendorBrands } from '../src/renderer/vendor-brands';
import { pluginIcon } from '../src/renderer/plugin-icons';
import type { PluginInstallation } from '../src/shared/plugin';

interface IconRecord {
  status: string;
  file?: string;
  reason?: string;
  sourcePage: string | null;
  sourceUrl?: string;
  checkedAt: string;
  kind?: string;
  background?: string;
  localSource?: {
    bundleName: string;
    bundleIdentifier: string;
    resource: string;
    extraction: string;
  };
}

const icons: Record<string, IconRecord> = manifest.icons;
const assetDirectory = fileURLToPath(
  new URL('../src/assets/vendors/', import.meta.url),
);
const assetFiles = readdirSync(assetDirectory).filter((file) =>
  /\.(?:png|svg)$/i.test(file),
);
// Exercise Vite's real transform, not a mock of the renderer or its asset glob.
const bundledAssets = import.meta.glob<string>(
  '../src/assets/vendors/*.{png,svg}',
  { eager: true, query: '?url', import: 'default' },
);
const publisherNames = catalog.brands.flatMap((brand) =>
  [brand.name, ...brand.aliases].map((name) => ({ id: brand.id, name })),
);
const collectedIcons = Object.entries(icons).filter(
  ([, icon]) => icon.status === 'collected',
);
const maxPngBytes = 128 * 1024;
const maxSvgBytes = 150_000;
const maxDimension = 2048;

// Independent source fixture: position is the original 1-based row number.
// Product labels and repeated rows must not silently become extra publishers.
const expectedSourceRows = `
Universal Audio (UAD)|universal-audio
Waves Audio|waves-audio
FabFilter|fabfilter
Softube|softube
Plugin Alliance|plugin-alliance
Brainworx|brainworx
SSL (Solid State Logic)|solid-state-logic
iZotope|izotope
Slate Digital|slate-digital
Acustica Audio|acustica-audio
Sonnox|sonnox
McDSP|mcdsp
PSP Audioware|psp-audioware
Tokyo Dawn Labs (TDR)|tokyo-dawn-labs
DMG Audio|dmg-audio
Tone Projects|tone-projects
Pulsar Audio|pulsar-audio
Black Rooster Audio|black-rooster-audio
Overloud|overloud
IK Multimedia|ik-multimedia
HOFA-Plugins|hofa-plugins
MAAT|maat
NUGEN Audio|nugen-audio
Flux::|flux
A.O.M.|aom
TBProAudio|tbproaudio
ToneBoosters|toneboosters
Voxengo|voxengo
MeldaProduction|meldaproduction
DDMF|ddmf
Sonimus|sonimus
Analog Obsession|analog-obsession
Kiive Audio|kiive-audio
Lindell Audio|lindell-audio
Vertigo Sound|vertigo-sound
SPL|spl
elysia|elysia
Bettermaker|bettermaker
Dangerous Music|dangerous-music
Kazrog|kazrog
Soundtoys|soundtoys
Eventide|eventide
Valhalla DSP|valhalla-dsp
Baby Audio|baby-audio
D16 Group|d16-group
AudioThing|audiothing
Minimal Audio|minimal-audio
Cableguys|cableguys
Sugar Bytes|sugar-bytes
Devious Machines|devious-machines
Freakshow Industries|freakshow-industries
Unfiltered Audio|unfiltered-audio
Glitchmachines|glitchmachines
Kilohearts|kilohearts
Polyverse Music|polyverse-music
Output|output
Aberrant DSP|aberrant-dsp
Goodhertz|goodhertz
Denise Audio|denise-audio
XLN Audio|xln-audio
Cymatics|cymatics
Wavesfactory|wavesfactory
United Plugins|united-plugins
Zynaptiq|zynaptiq
Inear Display|inear-display
Sinevibes|sinevibes
HY-Plugins|hy-plugins
Audiomodern|audiomodern
UJAM|ujam
Sound Particles|sound-particles
LiquidSonics|liquidsonics
Relab Development|relab-development
Exponential Audio|exponential-audio
2CAudio|2caudio
Audio Ease|audio-ease
Lexicon|lexicon
TC Electronic|tc-electronic
EastWest|eastwest
Dear Reality|dear-reality
SPAT Revolution / FLUX::|flux
IRCAM|ircam
Acon Digital|acon-digital
HOLOPLOT|holoplot
Sound Particles|sound-particles
Auburn Sounds|auburn-sounds
Native Instruments|native-instruments
Arturia|arturia
Spectrasonics|spectrasonics
u-he|u-he
Xfer Records|xfer-records
Korg|korg
Roland|roland
UVI|uvi
Cherry Audio|cherry-audio
GForce Software|gforce-software
Synapse Audio|synapse-audio
Reveal Sound|reveal-sound
LennarDigital|lennardigital
KV331 Audio|kv331-audio
Rob Papen|rob-papen
Waldorf Music|waldorf-music
TAL Software|tal-software
Applied Acoustics Systems|applied-acoustics-systems
Tracktion|tracktion
discoDSP|discodsp
Full Bucket Music|full-bucket-music
Audio Damage|audio-damage
Madrona Labs|madrona-labs
Newfangled Audio|newfangled-audio
Sonic Academy|sonic-academy
VPS / Vengeance Sound|vengeance-sound
Initial Audio|initial-audio
Sampleson|sampleson
Samples From Mars|samples-from-mars
IK Multimedia|ik-multimedia
Neural DSP|neural-dsp
Positive Grid|positive-grid
IK Multimedia|ik-multimedia
Line 6|line-6
STL Tones|stl-tones
Bogren Digital|bogren-digital
ML Sound Lab|ml-sound-lab
Mercuriall Audio|mercuriall-audio
Nembrini Audio|nembrini-audio
Kuassa|kuassa
Audio Assault|audio-assault
Aurora DSP|aurora-dsp
Lancaster Audio|lancaster-audio
Two Notes Audio Engineering|two-notes-audio-engineering
Scuffham Amps|scuffham-amps
STL / Ignite Amps|ignite-amps
TSE Audio|tse-audio
Kazrog|kazrog
Overloud|overloud
Native Instruments|native-instruments
Antares|antares
Celemony|celemony
Synchro Arts|synchro-arts
Waves Audio|waves-audio
iZotope|izotope
Auburn Sounds|auburn-sounds
Soundtoys|soundtoys
Polyverse Music|polyverse-music
Zynaptiq|zynaptiq
Sonible|sonible
Accentize|accentize
Supertone|supertone
CrumplePop|crumplepop
Wavesfactory|wavesfactory
Baby Audio|baby-audio
Toontrack|toontrack
XLN Audio|xln-audio
Steven Slate Drums|steven-slate-drums
BFD Drums|bfd-drums
GetGood Drums|getgood-drums
MixWave|mixwave
Drumforge|drumforge
UJAM|ujam
Spitfire Audio|spitfire-audio
Orchestral Tools|orchestral-tools
Vienna Symphonic Library|vienna-symphonic-library
EastWest|eastwest
Audio Imperia|audio-imperia
Heavyocity|heavyocity
8Dio|8dio
Impact Soundworks|impact-soundworks
Best Service|best-service
ProjectSAM|projectsam
Soniccouture|soniccouture
Modartt|modartt
oeksound|oeksound
Sound Radix|sound-radix
Auto-Align|sound-radix
Leapwing Audio|leapwing-audio
Mastering The Mix|mastering-the-mix
Sonible|sonible
Fuse Audio Labs|fuse-audio-labs
Audified|audified
Harrison Audio|harrison-audio
Metric Halo|metric-halo
Crave DSP|crave-dsp
Three-Body Technology|three-body-technology
Kush Audio|kush-audio
Sly-Fi Digital|sly-fi-digital
Empirical Labs|empirical-labs
Klanghelm|klanghelm
Tokyo Dawn Records|tokyo-dawn-labs
Variety of Sound|variety-of-sound
Airwindows|airwindows
Analog Empire|analog-empire
Audio Ollie|audio-ollie
Sampleson|sampleson
Sample Logic|sample-logic
Soundiron|soundiron
Strezov Sampling|strezov-sampling
Zero-G|zero-g
Audiobro|audiobro
Orange Tree Samples|orange-tree-samples
Ample Sound|ample-sound
MusicLab|musiclab
Prominy|prominy
Submission Audio|submission-audio
Solemn Tones|solemn-tones
Spectre Digital|spectre-digital
Audio Modeling|audio-modeling
SWAM|audio-modeling
Physical Audio|physical-audio
Rhizomatic Software|rhizomatic-software
Fors|fors
Sugar Bytes|sugar-bytes
`
  .trim()
  .split('\n')
  .map((row, index) => {
    const [label, brandId] = row.split('|');
    return { number: index + 1, label, brandId };
  });

const verifiedNamespaces = [
  { namespace: 'com.analogobsession', id: 'analog-obsession' },
  { namespace: 'com.uaudio', id: 'universal-audio' },
  { namespace: 'com.universalaudio', id: 'universal-audio' },
  { namespace: 'com.fabfilter', id: 'fabfilter' },
  { namespace: 'com.arturia', id: 'arturia' },
  { namespace: 'com.native-instruments', id: 'native-instruments' },
  { namespace: 'com.nativeinstruments', id: 'native-instruments' },
];

function expectHttps(value: string): void {
  const url = new URL(value);
  expect(url.protocol).toBe('https:');
  expect(url.hostname).not.toBe('');
  expect(url.username).toBe('');
  expect(url.password).toBe('');
}

function duplicateRows(
  rows: typeof expectedSourceRows,
): Record<string, number[]> {
  const grouped: Record<string, number[]> = {};
  for (const row of rows) (grouped[row.brandId] ??= []).push(row.number);
  return Object.fromEntries(
    Object.entries(grouped).filter(([, numbers]) => numbers.length > 1),
  );
}

function expectPng(bytes: Buffer): void {
  expect(bytes.length).toBeGreaterThanOrEqual(33);
  expect(bytes.subarray(0, 8)).toEqual(
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  );
  expect(bytes.readUInt32BE(8)).toBe(13);
  expect(bytes.toString('ascii', 12, 16)).toBe('IHDR');
  for (const dimension of [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]) {
    expect(Number.isFinite(dimension)).toBe(true);
    expect(dimension).toBeGreaterThan(0);
    expect(dimension).toBeLessThanOrEqual(maxDimension);
  }
  const bitDepths: Record<number, number[]> = {
    0: [1, 2, 4, 8, 16],
    2: [8, 16],
    3: [1, 2, 4, 8],
    4: [8, 16],
    6: [8, 16],
  };
  expect(bitDepths[bytes[25]]).toContain(bytes[24]);
  expect(bytes[26]).toBe(0);
  expect(bytes[27]).toBe(0);
  expect([0, 1]).toContain(bytes[28]);
  const chunks: string[] = [];
  for (let offset = 8; offset < bytes.length; ) {
    expect(bytes.length - offset).toBeGreaterThanOrEqual(12);
    const length = bytes.readUInt32BE(offset);
    expect(offset + length + 12).toBeLessThanOrEqual(bytes.length);
    chunks.push(bytes.toString('ascii', offset + 4, offset + 8));
    offset += length + 12;
  }
  expect(chunks.filter((chunk) => chunk === 'IHDR')).toHaveLength(1);
  expect(chunks).toContain('IDAT');
  expect(chunks.at(-1)).toBe('IEND');
  expect(bytes.subarray(-12)).toEqual(
    Buffer.from('0000000049454e44ae426082', 'hex'),
  );
}

function expectStaticSvg(bytes: Buffer): void {
  const svg = bytes.toString('utf8').trim();
  expect(svg).toMatch(/^<svg\b[\s\S]*<\/svg>$/);
  expect(svg).not.toMatch(/<!DOCTYPE|<!ENTITY|<\?/i);
  // Namespace declarations are identifiers, not fetched references. In
  // particular xmlns="http://www.w3.org/2000/svg" is legitimate here.
  expect(svg).not.toMatch(/\s(?:[\w.-]+:)?on[\w.-]+\s*=/i);
  expect(svg).not.toMatch(/(?:\b(?:href|src)|xml:base)\s*=/i);
  expect(svg).not.toMatch(
    /\b(?:url|expression)\s*\(|@import|(?:java|vb)script\s*:|data\s*:|\\|&#/i,
  );
  const staticElements = new Set([
    'svg',
    'g',
    'path',
    'rect',
    'circle',
    'ellipse',
    'line',
    'polyline',
    'polygon',
    'defs',
    'title',
    'desc',
    'linearGradient',
    'radialGradient',
    'stop',
    'clipPath',
    'mask',
  ]);
  for (const [, element] of svg.matchAll(/<\/?([\w:.-]+)\b/g))
    expect(
      staticElements.has(element),
      `Unexpected SVG element: ${element}`,
    ).toBe(true);
}

function expectLocalAssetUrl(importedUrl: string, file: string): void {
  const bytes = readFileSync(join(assetDirectory, file));
  if (importedUrl.startsWith('data:')) {
    // Vite may inline small packaged files. These are trusted build inputs,
    // unlike arbitrary SVG data supplied by plugin metadata.
    const comma = importedUrl.indexOf(',');
    const header = importedUrl.slice(0, comma);
    const mime = file.endsWith('.png') ? 'image/png' : 'image/svg+xml';
    expect([`data:${mime}`, `data:${mime};base64`]).toContain(header);
    const payload = importedUrl.slice(comma + 1);
    const decoded = header.endsWith(';base64')
      ? Buffer.from(payload, 'base64')
      : Buffer.from(decodeURIComponent(payload));
    if (file.endsWith('.png')) expect(decoded).toEqual(bytes);
    else {
      expectStaticSvg(decoded);
      // Vite compacts SVG whitespace and changes attribute quote style.
      const compact = (value: Buffer) =>
        value.toString('utf8').replace(/['"]/g, '"').replace(/\s+/g, '');
      expect(compact(decoded)).toBe(compact(bytes));
    }
  } else {
    expect(importedUrl).toMatch(/^\/(?!\/)/);
    const localUrl = new URL(importedUrl, 'https://bundled.invalid');
    expect(localUrl.origin).toBe('https://bundled.invalid');
    expect(decodeURIComponent(localUrl.pathname)).toBe(
      `/src/assets/vendors/${file}`,
    );
  }
}

describe('vendor catalog integrity and source provenance', () => {
  it('retains exactly 186 unique canonical publishers and matching manifest keys', () => {
    expect(catalog.version).toBe(1);
    expect(manifest.version).toBe(1);
    expect(catalog.brands).toHaveLength(186);
    const ids = catalog.brands.map(({ id }) => id);
    expect(new Set(ids).size).toBe(186);
    expect(
      new Set(catalog.brands.map(({ name }) => name.toLowerCase())).size,
    ).toBe(186);
    expect(Object.keys(icons).sort()).toEqual([...ids].sort());
    expect(
      vendorBrands.map(
        ({ logo: _logo, background: _background, ...brand }) => brand,
      ),
    ).toEqual(catalog.brands);
  });

  it.each(catalog.brands)('has safe, nonempty metadata for $id', (brand) => {
    expect(brand.id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect(brand.name.trim()).toBe(brand.name);
    expect(brand.name.length).toBeGreaterThan(0);
    expect(new Set(brand.aliases).size).toBe(brand.aliases.length);
    for (const alias of brand.aliases) {
      expect(alias.trim()).toBe(alias);
      expect(alias.length).toBeGreaterThan(0);
    }
    if (brand.website !== null) expectHttps(brand.website);
  });

  it('preserves every original row, in order, exactly once from 1 through 210', () => {
    expect(expectedSourceRows).toHaveLength(210);
    expect(catalog.sourceEntries).toHaveLength(210);
    expect(catalog.sourceEntries.map(({ number }) => number)).toEqual(
      Array.from({ length: 210 }, (_, index) => index + 1),
    );
    expect(
      catalog.sourceEntries.map(({ number, label, brandId }) => ({
        number,
        label,
        brandId,
      })),
    ).toEqual(expectedSourceRows);
    expect(
      [...new Set(catalog.sourceEntries.map(({ brandId }) => brandId))].sort(),
    ).toEqual(catalog.brands.map(({ id }) => id).sort());
  });

  it.each(expectedSourceRows)(
    'maps source row $number ($label) to $brandId',
    (expected) => {
      expect(catalog.sourceEntries[expected.number - 1]).toMatchObject(
        expected,
      );
      expect(catalog.brands.some(({ id }) => id === expected.brandId)).toBe(
        true,
      );
    },
  );

  it('preserves all duplicate mappings rather than inventing duplicate brands', () => {
    expect(duplicateRows(catalog.sourceEntries)).toEqual(
      duplicateRows(expectedSourceRows),
    );
    expect(duplicateRows(catalog.sourceEntries)).toMatchObject({
      'ik-multimedia': [20, 115, 118],
      'tokyo-dawn-labs': [14, 187],
      'sound-particles': [70, 84],
      'sugar-bytes': [49, 210],
      'sound-radix': [172, 173],
      'audio-modeling': [205, 206],
      flux: [24, 80],
    });
  });

  it.each([
    {
      number: 80,
      label: 'SPAT Revolution / FLUX::',
      product: 'SPAT Revolution',
      brandId: 'flux',
    },
    {
      number: 173,
      label: 'Auto-Align',
      product: 'Auto-Align',
      brandId: 'sound-radix',
    },
    { number: 206, label: 'SWAM', product: 'SWAM', brandId: 'audio-modeling' },
  ])(
    'documents the product-only source mapping $product → $brandId',
    (expected) => {
      const row = catalog.sourceEntries[expected.number - 1];
      expect(row).toMatchObject({
        number: expected.number,
        label: expected.label,
        brandId: expected.brandId,
      });
      expect(row.note).toMatch(/product|technology/i);
      expect(
        publisherNames.map(({ name }) => name.toLowerCase()),
      ).not.toContain(expected.product.toLowerCase());
      expect(identifyVendor({ vendor: expected.product })).toBeNull();
    },
  );
});

describe('exhaustive publisher identification', () => {
  it.each(catalog.brands)(
    'identifies canonical publisher $name as $id',
    ({ name, id }) => {
      expect(identifyVendor({ vendor: name })?.id).toBe(id);
    },
  );

  it.each(
    catalog.brands.flatMap(({ id, aliases }) =>
      aliases.map((name) => ({ id, name })),
    ),
  )('identifies explicit alias $name as $id', ({ name, id }) => {
    expect(identifyVendor({ vendor: name })?.id).toBe(id);
  });

  it.each(publisherNames)(
    'normalizes case, whitespace and NFKC for $name',
    ({ name, id }) => {
      const variants = [
        ` \t${name.toUpperCase().replace(/ /g, '   ')}\n`,
        name.replace(/[!-~]/g, (character) =>
          String.fromCharCode(character.charCodeAt(0) + 0xfee0),
        ),
      ];
      for (const vendor of variants)
        expect(identifyVendor({ vendor })?.id, vendor).toBe(id);
    },
  );

  it.each(publisherNames)(
    'recognizes copyright/legal wrappers around $name',
    ({ name, id }) => {
      for (const vendor of [
        `Copyright ${name}`,
        `© 2026 ${name}`,
        `(c) 2020-2026 ${name}, LLC.`,
        `Copyright 2020–2026 ${name}. All rights reserved.`,
        `Copyright © 2026 ${name}. All rights reserved.`,
      ])
        expect.soft(identifyVendor({ vendor })?.id, vendor).toBe(id);
    },
  );

  it.each(publisherNames)(
    'rejects substring lookalikes of $name',
    ({ name }) => {
      // Fuse all tokens: wrapping an alias such as "SSL (Solid State Logic)"
      // in other text would still leave its full canonical name bounded.
      const fusedName = name.replace(/[^\p{L}\p{N}]+/gu, '');
      expect(identifyVendor({ vendor: `not${fusedName}imposter` })).toBeNull();
    },
  );

  it.each([
    'Audio output routing',
    'Output compatible',
    'myOutputPlugin',
    'Made for Output instruments',
    'flux capacitor',
    'influx',
    'Made with FLUX:: technology',
    'Forsaken Audio',
    'forsynthesis',
    'Built for Fors devices',
    'SPL compatible',
    'UVI compatible',
    'Korg compatible',
    'Roland compatible',
    'MAAT compatible',
    '8Dio compatible',
    'Prominy compatible',
  ])(
    'does not turn a generic/short brand mention into a publisher: %s',
    (vendor) => {
      expect(identifyVendor({ vendor })).toBeNull();
    },
  );

  it.each([
    'UA',
    'UAD',
    'NI',
    'SSL',
    'TDR',
    'VPS',
    'STL',
    'AAS',
    'PA',
    'IK',
    'Initial',
    'SPAT',
    'Auto-Align',
    'SWAM',
  ])('does not invent a publisher alias for %s', (vendor) =>
    expect(identifyVendor({ vendor })).toBeNull(),
  );

  it.each(publisherNames)(
    'never infers $name from a product name or filesystem path',
    ({ name }) => {
      for (const metadata of [
        { name, path: '/Library/Audio/Plug-Ins/Components/Unlisted.component' },
        {
          name: 'Unlisted Product',
          path: `/Library/Audio/Plug-Ins/Components/${name}/Test.component`,
        },
      ]) {
        for (const vendor of [null, '', 'Unlisted Publisher']) {
          const plugin: Partial<PluginInstallation> & { format: 'AU' } = {
            ...metadata,
            format: 'AU',
            vendor,
            bundleIdentifier: 'org.example.unlisted',
          };
          expect(identifyVendor(plugin)).toBeNull();
          const html = pluginIcon(plugin);
          expect(html).toContain('data-icon-source="format"');
          expect(html).not.toContain('<img');
          expect(html).not.toContain('data-icon-source="publisher"');
        }
      }
    },
  );

  it.each([undefined, null, '', ' \t\n', 'Unlisted Publisher'])(
    'returns null for missing or unknown publisher %s',
    (vendor) => expect(identifyVendor({ vendor })).toBeNull(),
  );

  it.each(publisherNames)(
    'rejects ambiguous metadata mentioning $name and another publisher',
    ({ name, id }) => {
      const other = id === 'fabfilter' ? 'Arturia' : 'FabFilter';
      for (const vendor of [
        `${name} & ${other}`,
        `Copyright 2026 ${other}; ${name}. All rights reserved.`,
      ])
        expect.soft(identifyVendor({ vendor }), vendor).toBeNull();
    },
  );

  it.each([
    'Native Instruments & Arturia',
    'Plugin Alliance / Brainworx',
    'iZotope & Exponential Audio',
    'Sound Radix / Audio Modeling',
    'Output & FLUX:: & Fors',
  ])(
    'rejects multiple explicit publishers without a verified namespace: %s',
    (vendor) => {
      expect(identifyVendor({ vendor })).toBeNull();
    },
  );

  it('limits namespace matching to the independently verified allowlist', () => {
    expect(
      catalog.brands.flatMap(({ id, namespaces }) =>
        namespaces.map((namespace) => ({ id, namespace })),
      ),
    ).toEqual(expect.arrayContaining(verifiedNamespaces));
    expect(catalog.brands.flatMap(({ namespaces }) => namespaces)).toHaveLength(
      verifiedNamespaces.length,
    );
  });

  it.each(verifiedNamespaces)(
    'prioritizes the bounded namespace $namespace for $id',
    ({ namespace, id }) => {
      for (const bundleIdentifier of [
        namespace,
        `${namespace}.Product`,
        ` \t${namespace.toUpperCase()}.PRODUCT\n`,
      ]) {
        for (const vendor of [
          undefined,
          'Unlisted Publisher',
          'Native Instruments & Arturia',
          'Output & FLUX:: & Fors',
        ])
          expect(identifyVendor({ bundleIdentifier, vendor })?.id).toBe(id);
      }
    },
  );

  it.each(verifiedNamespaces)(
    'rejects unverified lookalikes of $namespace',
    ({ namespace }) => {
      for (const bundleIdentifier of [
        `${namespace}evil.Product`,
        `${namespace}-fake.Product`,
        `org.other.${namespace}.Product`,
      ]) {
        expect(identifyVendor({ bundleIdentifier })).toBeNull();
        expect(
          identifyVendor({
            bundleIdentifier,
            vendor: 'Output & FLUX:: & Fors',
          }),
        ).toBeNull();
        expect(
          identifyVendor({ bundleIdentifier, vendor: 'FabFilter' })?.id,
        ).toBe('fabfilter');
      }
    },
  );
});

describe('offline manifest and bundled artwork audit', () => {
  it('audits at least 170 collected icons without freezing collection progress', () => {
    expect(collectedIcons.length).toBeGreaterThanOrEqual(170);
    expect(collectedIcons.length).toBeLessThanOrEqual(catalog.brands.length);
    const filenames = collectedIcons.map(([, icon]) => icon.file);
    expect(new Set(filenames).size).toBe(filenames.length);
    expect(assetFiles.length).toBeGreaterThanOrEqual(collectedIcons.length);
    expect(Object.keys(bundledAssets).sort()).toEqual(
      assetFiles.map((file) => `../src/assets/vendors/${file}`).sort(),
    );
    const totalBytes = assetFiles.reduce(
      (sum, file) => sum + lstatSync(join(assetDirectory, file)).size,
      0,
    );
    expect(Number.isFinite(totalBytes)).toBe(true);
    expect(totalBytes).toBeGreaterThan(0);
    expect(totalBytes).toBeLessThanOrEqual(5 * 1024 * 1024);
  });

  it.each(catalog.brands)(
    'has explicit source provenance and a real check date for $id',
    (brand) => {
      const icon = icons[brand.id];
      expect(icon).toBeDefined();
      expect(['collected', 'unavailable']).toContain(icon.status);
      expect(icon.checkedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      const checkedAt = new Date(`${icon.checkedAt}T00:00:00.000Z`);
      expect(Number.isFinite(checkedAt.getTime())).toBe(true);
      expect(checkedAt.toISOString().slice(0, 10)).toBe(icon.checkedAt);
      expect(icon.checkedAt <= new Date().toISOString().slice(0, 10)).toBe(
        true,
      );
      if (icon.sourcePage === null) {
        expect(brand.website).toBeNull();
        expect(icon.status).toBe('unavailable');
      } else expectHttps(icon.sourcePage);
      if (icon.sourceUrl !== undefined) expectHttps(icon.sourceUrl);
    },
  );

  it.each(catalog.brands)(
    'resolves $id to its real local logo or an explicit format fallback',
    (brand) => {
      const icon = icons[brand.id];
      const resolved = vendorBrands.find(({ id }) => id === brand.id);
      expect(resolved).toBeDefined();
      if (!resolved) throw new Error(`Missing renderer brand: ${brand.id}`);
      expect(resolved.background).toBe(
        icon.background === 'dark' ? 'dark' : 'light',
      );
      if (icon.background !== undefined)
        expect(['light', 'dark']).toContain(icon.background);
      if (icon.status === 'collected') {
        expect(['official-site-icon', 'local-bundle-artwork']).toContain(
          icon.kind,
        );
        expect(typeof icon.file).toBe('string');
        if (typeof icon.file !== 'string')
          throw new Error(`Missing collected filename: ${brand.id}`);
        expect(icon.file).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*\.(?:png|svg)$/);
        expect(basename(icon.file)).toBe(icon.file);
        expect(icon.file.replace(/\.(?:png|svg)$/, '')).toBe(brand.id);
        expect(typeof icon.sourcePage).toBe('string');
        if (icon.kind === 'local-bundle-artwork') {
          expect(icon.sourceUrl).toBeUndefined();
          expect(icon.localSource?.bundleName).toMatch(
            /^[^/\\]+\.(?:component|vst3?|clap|aaxplugin|app)$/,
          );
          expect(icon.localSource?.bundleIdentifier).toMatch(
            /^[a-z0-9][a-z0-9 ._-]+$/i,
          );
          expect(icon.localSource?.resource).toMatch(
            /^Contents\/Resources\/(?!.*(?:\.\.|\\))[^\0]+$/,
          );
          expect(icon.localSource?.extraction.length).toBeGreaterThan(20);
          expect(JSON.stringify(icon.localSource)).not.toContain('/Users/');
        } else expect(typeof icon.sourceUrl).toBe('string');
        const importedUrl = bundledAssets[`../src/assets/vendors/${icon.file}`];
        expect(typeof importedUrl).toBe('string');
        expect(resolved.logo).toBe(importedUrl);
        expectLocalAssetUrl(importedUrl, icon.file);
        expect(assetFiles).toContain(icon.file);
        const html = pluginIcon({ format: 'AU', vendor: brand.name });
        expect(html).toContain('data-icon-source="publisher"');
        const escapedUrl = importedUrl
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
        expect(html).toContain(`src="${escapedUrl}"`);
        expect(html).toContain('publisher logo, not product artwork');
        expect(html).not.toMatch(/src="(?:https?:|file:|\/\/)/i);
      } else {
        expect(icon.status).toBe('unavailable');
        expect(typeof icon.reason).toBe('string');
        if (typeof icon.reason !== 'string')
          throw new Error(`Missing unavailable reason: ${brand.id}`);
        expect(icon.reason.trim().length).toBeGreaterThan(0);
        expect(icon.file).toBeUndefined();
        expect(resolved.logo).toBeNull();
        for (const vendor of [brand.name, ...brand.aliases]) {
          expect(identifyVendor({ vendor })?.id).toBe(brand.id);
          const html = pluginIcon({ format: 'VST3', vendor });
          expect(html).toContain('data-icon-source="format"');
          expect(html).toContain('data-plugin-format="VST3"');
          expect(html).not.toContain('data-icon-source="publisher"');
          expect(html).not.toContain('has-artwork');
          expect(html).not.toContain('<img');
        }
      }
    },
  );

  it.each(assetFiles)(
    'audits the packaged bytes of %s without network access',
    (file) => {
      expect(file).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*\.(?:png|svg)$/);
      const assetPath = join(assetDirectory, file);
      const info = lstatSync(assetPath);
      expect(info.isSymbolicLink()).toBe(false);
      expect(info.isFile()).toBe(true);
      expect(dirname(realpathSync(assetPath))).toBe(
        realpathSync(assetDirectory),
      );
      expect(Number.isFinite(info.size)).toBe(true);
      expect(info.size).toBeGreaterThan(0);
      expect(info.size).toBeLessThanOrEqual(
        file.endsWith('.png') ? maxPngBytes : maxSvgBytes,
      );
      const bytes = readFileSync(assetPath);
      expect(bytes.length).toBe(info.size);
      if (file.endsWith('.png')) expectPng(bytes);
      else expectStaticSvg(bytes);
    },
  );
});
