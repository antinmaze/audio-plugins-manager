// Opt-in local artwork discovery. Reads metadata/resources only; never loads a
// plugin binary, writes inside a plugin bundle, follows symlinks or uses network.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(
  await fs.readFile(
    path.join(root, 'src/assets/vendors/manifest.json'),
    'utf8',
  ),
);
const catalog = JSON.parse(
  await fs.readFile(path.join(root, 'src/shared/vendor-catalog.json'), 'utf8'),
);
const missing = catalog.brands.filter(
  (brand) => manifest.icons[brand.id]?.status !== 'collected',
);
const home = os.homedir();
const pluginRoots = ['Components', 'VST', 'VST3', 'CLAP'].flatMap((format) =>
  ['/Library', path.join(home, 'Library')].map((base) =>
    path.join(base, 'Audio/Plug-Ins', format),
  ),
);
pluginRoots.push(
  '/Library/Application Support/Avid/Audio/Plug-Ins',
  path.join(home, 'Library/Application Support/Avid/Audio/Plug-Ins'),
);
const hints = {
  'analog-obsession':
    /analog[ _-]*obsession|\b(?:BUSTERse|LALA|FETISH|CHANNEV|KONSOL|TREQ|TUKAN|FETCB)\b/i,
  'hy-plugins':
    /\bHY[-_ ](?:Plugins|Delay|Filter|Slicer|Seq|RPE|MPS|Poly|ESG|FX|MBDrive|Phaser|Chorus|Reverb|Reso)/i,
  audiomodern:
    /audiomodern|\b(?:Playbeat|Riffer|Chordjam|Filterstep|Gatelab|Panflow|Loopmix|Soundbox)\b/i,
  'exponential-audio':
    /exponential[ _-]*audio|\b(?:Nimbus|PhoenixVerb|Stratus|Symphony|R4|R2)\b/i,
  'dear-reality': /dear[ _-]*reality|\bdearVR/i,
  discodsp: /disco[ _-]*dsp|\b(?:OB-Xd|Discovery|Vertigo)\b/i,
  'two-notes-audio-engineering':
    /two[ _-]*notes|\b(?:GENOME|Wall of Sound|Torpedo)\b/i,
  supertone:
    /supertone|\b(?:Supertone Clear|Supertone Shift|Supertone Air|Goyo)\b/i,
  'variety-of-sound':
    /variety[ _-]*of[ _-]*sound|\b(?:FerricTDS|BootEQ|Densitymk|Tessla|NastyDLA)\b/i,
  'analog-empire': /analog[ _-]*empire/i,
};
async function entries(directory) {
  try {
    const stat = await fs.lstat(directory);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      (await fs.realpath(directory)) !== path.resolve(directory)
    )
      return [];
    return await fs.readdir(directory, { withFileTypes: true });
  } catch {
    return [];
  }
}
async function plist(bundle) {
  const file = path.join(bundle, 'Contents/Info.plist');
  try {
    const stat = await fs.lstat(file);
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      (await fs.realpath(file)) !== path.resolve(file) ||
      stat.size > 1024 * 1024 ||
      stat.size <= 0
    )
      return {};
    return await new Promise((resolve) => {
      const process = execFile(
        '/usr/bin/plutil',
        ['-convert', 'json', '-o', '-', '--', '-'],
        { timeout: 2000, maxBuffer: 2 * 1024 * 1024 },
        (error, stdout) => {
          try {
            resolve(error ? {} : JSON.parse(stdout));
          } catch {
            resolve({});
          }
        },
      );
      process.stdin?.on('error', () => {});
      fs.readFile(file)
        .then((data) => process.stdin?.end(data))
        .catch(() => process.stdin?.end());
    });
  } catch {
    return {};
  }
}
async function images(directory, depth = 0, output = []) {
  if (depth > 4 || output.length >= 100) return output;
  for (const entry of await entries(directory)) {
    if (entry.isSymbolicLink()) continue;
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (
        !/(?:MacOS|Frameworks|node_modules|Presets|Samples|Documentation)/i.test(
          entry.name,
        )
      )
        await images(file, depth + 1, output);
    } else if (
      entry.isFile() &&
      /\.(?:png|jpe?g|svg|icns|tiff?|ico)$/i.test(entry.name) &&
      (depth === 0 || /logo|icon|brand|splash|about/i.test(entry.name))
    ) {
      const stat = await fs.lstat(file);
      if (stat.size > 0 && stat.size <= 4 * 1024 * 1024)
        output.push({ path: file, bytes: stat.size });
    }
    if (output.length >= 100) break;
  }
  return output;
}
const candidates = [];
for (const directory of pluginRoots) {
  for (const entry of await entries(directory)) {
    if (
      !entry.isSymbolicLink() &&
      entry.isDirectory() &&
      /\.(?:component|vst|vstbundle|vst3|clap|aaxplugin)$/i.test(entry.name)
    )
      candidates.push({
        path: path.join(directory, entry.name),
        kind: 'plugin',
      });
  }
}
for (const base of ['/Applications', path.join(home, 'Applications')]) {
  const visit = async (directory, depth = 0) => {
    for (const entry of await entries(directory)) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      const file = path.join(directory, entry.name);
      if (entry.name.endsWith('.app')) {
        if (missing.some((brand) => hints[brand.id]?.test(file)))
          candidates.push({ path: file, kind: 'application' });
      } else if (depth < 2) await visit(file, depth + 1);
    }
  };
  await visit(base);
}
let next = 0;
let done = 0;
const found = [];
await Promise.all(
  Array.from({ length: 6 }, async () => {
    for (;;) {
      const candidate = candidates[next++];
      if (!candidate) return;
      const metadata = await plist(candidate.path);
      const content = [
        candidate.path,
        metadata.CFBundleIdentifier,
        metadata.NSHumanReadableCopyright,
        metadata.CFBundleGetInfoString,
      ]
        .filter((value) => typeof value === 'string')
        .join(' ');
      const brands = missing.filter((brand) => hints[brand.id]?.test(content));
      if (brands.length)
        found.push({
          ...candidate,
          candidateBrands: brands.map((brand) => brand.id),
          bundleIdentifier: metadata.CFBundleIdentifier ?? null,
          copyright: metadata.NSHumanReadableCopyright ?? null,
          declaredIcon: metadata.CFBundleIconFile ?? null,
          images: await images(path.join(candidate.path, 'Contents/Resources')),
        });
      done++;
      if (done % 100 === 0 || done === candidates.length)
        console.log(
          `[${done}/${candidates.length}] metadata checked; ${found.length} targeted bundles`,
        );
    }
  }),
);
const support = [];
for (const directory of [
  '/Library/Application Support',
  path.join(home, 'Library/Application Support'),
]) {
  for (const entry of await entries(directory)) {
    if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
    const brands = missing.filter((brand) => hints[brand.id]?.test(entry.name));
    if (brands.length)
      support.push({
        path: path.join(directory, entry.name),
        candidateBrands: brands.map((brand) => brand.id),
        images: await images(path.join(directory, entry.name)),
      });
  }
}
const report = {
  checkedBundles: candidates.length,
  brands: missing.map((brand) => ({
    id: brand.id,
    name: brand.name,
    matches: found.filter((item) => item.candidateBrands.includes(brand.id))
      .length,
  })),
  bundles: found,
  support,
};
const output = path.join(root, '.vite/local-vendor-icon-search.json');
await fs.mkdir(path.dirname(output), { recursive: true });
await fs.writeFile(output, JSON.stringify(report, null, 2));
console.log(
  JSON.stringify(
    {
      checkedBundles: candidates.length,
      targetBrands: report.brands,
      supportFolders: support.length,
      report: '.vite/local-vendor-icon-search.json',
    },
    null,
    2,
  ),
);
