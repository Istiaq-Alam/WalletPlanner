/**
 * Copy the version from package.json to the web app files:
 * - public/js/version.js (shown in Settings -> About)
 * - public/sw.js (service-worker cache name, so a new release gets a new cache)
 */
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const version = pkg.version;
if (!version) throw new Error('package.json has no version');

const versionFile = join(root, 'public/js/version.js');
const versionSource = `/**
 * One version number for the whole web app.
 * It comes from \`package.json\`; \`npm run check\` copies it here.
 * The service-worker cache name in \`public/sw.js\` follows the same release.
 */
export const APP_VERSION = '${version}';
`;
await writeFile(versionFile, versionSource);

const swFile = join(root, 'public/sw.js');
const sw = await readFile(swFile, 'utf8');
const next = sw.replace(/const VERSION = '[^']*';/, `const VERSION = 'wallet-planner-v${version}';`);
if (next === sw && !sw.includes(`const VERSION = 'wallet-planner-v${version}';`)) {
  throw new Error('Could not find VERSION in public/sw.js');
}
if (next !== sw) await writeFile(swFile, next);
