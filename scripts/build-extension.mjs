// There is no build step: the extension directory is the product. This script
// checks it and, for a release, zips exactly the checked files.
//   node scripts/build-extension.mjs --check
//   node scripts/build-extension.mjs --release
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPackage, makeZip, readTree } from './lib/package-check.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = readTree(path.join(root, 'extension'));
const problems = checkPackage(files);
if (problems.length) {
  console.error(problems.map((line) => `  ${line}`).join('\n'));
  console.error(`Extension package check: FAIL (${problems.length})`);
  process.exit(1);
}
const bytes = [...files.values()].reduce((sum, data) => sum + data.length, 0);
console.log(`Extension package check: PASS (${files.size} files, ${bytes} bytes)`);

if (process.argv.includes('--release')) {
  const { version } = JSON.parse(files.get('manifest.json').toString('utf8'));
  const zip = makeZip(files);
  const out = path.join(root, 'dist');
  fs.mkdirSync(out, { recursive: true });
  const target = path.join(out, `gdownloader-${version}.zip`);
  fs.writeFileSync(target, zip);
  console.log(`${path.relative(root, target)}  ${zip.length} bytes  sha256 ${crypto.createHash('sha256').update(zip).digest('hex')}`);
}
