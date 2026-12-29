// What may ship in the extension package, checked on the files themselves.
// A permission change is made in four places together: manifest.json, EXPECTED
// below, the test that pins it, and extension/store/permissions.md.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { coreViolations } from './core-purity.mjs';

export const EXPECTED = {
  permissions: ['activeTab', 'declarativeNetRequestWithHostAccess', 'scripting', 'storage', 'unlimitedStorage', 'webRequest'],
  optional_permissions: ['downloads', 'notifications'],
  host_permissions: [],
  optional_host_permissions: ['http://*/*', 'https://*/*'],
};

// Keys that decide what the extension can reach are pinned to exact values; any
// key not listed here at all is refused, so a new capability cannot arrive unnoticed.
export const PINNED = {
  content_scripts: undefined,
  externally_connectable: undefined,
  web_accessible_resources: undefined,
  content_security_policy: { extension_pages: "script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'" },
  background: { service_worker: 'sw.js', type: 'module' },
};
const OTHER_KEYS = ['manifest_version', 'name', 'short_name', 'description', 'version', 'default_locale',
  'minimum_chrome_version', 'homepage_url', 'icons', 'action'];

const ALLOWED = /\.(json|js|mjs|html|css|png|svg|woff2|txt|md)$|(^|\/)LICENSE$/;
const REFUSED = /\.test\.|\.e2e\.|\.map$|(^|\/)\.[^/]+$/;
const TEXT = /\.(js|mjs|html|css|json|svg)$/;
const VENDOR = /^vendor\//;

export function readTree(dir) {
  const files = new Map();
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) files.set(path.relative(dir, full).split(path.sep).join('/'), fs.readFileSync(full));
      else throw new Error(`${path.relative(dir, full)}: not a regular file or directory; links are not followed`);
    }
  };
  walk(dir);
  return files;
}

const sameList = (a, b) => JSON.stringify([...(a ?? [])].sort()) === JSON.stringify([...b].sort());

export function checkPackage(files) {
  const problems = [];
  const text = (name) => files.get(name).toString('utf8');
  const resolve = (from, target) => path.posix.normalize(path.posix.join(path.posix.dirname(from), target));

  for (const name of files.keys()) {
    if (!ALLOWED.test(name) || REFUSED.test(name)) problems.push(`${name}: file type does not belong in the package`);
  }

  let manifest = {};
  try { manifest = JSON.parse(text('manifest.json')); } catch { problems.push('manifest.json: missing or not JSON'); }
  for (const [key, expected] of Object.entries(EXPECTED)) {
    if (!sameList(manifest[key], expected)) problems.push(`manifest.json: ${key} is ${JSON.stringify(manifest[key] ?? [])}, expected ${JSON.stringify(expected)}`);
  }
  for (const [key, expected] of Object.entries(PINNED)) {
    if (JSON.stringify(manifest[key]) !== JSON.stringify(expected)) problems.push(`manifest.json: ${key} must be ${JSON.stringify(expected) ?? 'absent'}`);
  }
  const known = [...Object.keys(EXPECTED), ...Object.keys(PINNED), ...OTHER_KEYS];
  for (const key of Object.keys(manifest)) if (!known.includes(key)) problems.push(`manifest.json: unexpected manifest key: ${key}`);
  if (manifest.manifest_version !== 3) problems.push('manifest.json: manifest_version must be 3');
  if (!/^\d+\.\d+\.\d+$/.test(manifest.version || '')) problems.push('manifest.json: version must be x.y.z');
  const referenced = [manifest.background?.service_worker, manifest.action?.default_popup,
    ...Object.values(manifest.icons ?? {}), ...Object.values(manifest.action?.default_icon ?? {}),
    ...(manifest.content_scripts ?? []).flatMap((script) => script.js ?? [])].filter(Boolean);
  for (const name of referenced) if (!files.has(name)) problems.push(`manifest.json: references missing file ${name}`);

  // Vendored files are exempt from the source checks only once their hash is verified.
  const verified = new Set();
  for (const name of [...files.keys()].filter((entry) => /^vendor\/[^/]+\/VENDOR\.md$/.test(entry))) {
    const record = text(name);
    const file = /\| File \| `(?:dist\/bundles\/)?([^`]+)` \|/.exec(record)?.[1];
    const hash = /\| SHA-256 \| `([0-9a-f]{64})` \|/.exec(record)?.[1];
    const target = file && path.posix.join(path.posix.dirname(name), path.posix.basename(file));
    if (!target || !hash || !files.has(target)) { problems.push(`${name}: vendored file or hash not recorded`); continue; }
    if (crypto.createHash('sha256').update(files.get(target)).digest('hex') !== hash) problems.push(`${target}: hash differs from ${name}`);
    else verified.add(target);
    if (!files.has(path.posix.join(path.posix.dirname(name), 'LICENSE'))) problems.push(`${name}: LICENSE missing beside vendored file`);
  }
  for (const name of files.keys()) {
    if (VENDOR.test(name) && !verified.has(name) && !/\/(LICENSE|VENDOR\.md)$/.test(name) && !problems.some((line) => line.startsWith(`${name}: hash differs`))) {
      problems.push(`${name}: vendored file has no recorded hash`);
    }
  }

  for (const name of files.keys()) {
    if (!TEXT.test(name) || verified.has(name)) continue;
    const source = text(name);
    if (name.startsWith('src/core/')) for (const hit of coreViolations(source)) problems.push(`${name}: core must stay pure (${hit})`);
    if (/\.(js|mjs|html)$/.test(name)) {
      if (/(?:src|href)\s*=\s*["']\s*(?:https?:)?\/\//i.test(source) && name.endsWith('.html')) problems.push(`${name}: remote resource in markup`);
      if (/\bimport\s*\(\s*["'`]https?:|\bfrom\s+["']https?:|importScripts\s*\(\s*["']https?:/.test(source)) problems.push(`${name}: remote code import`);
      if (/\beval\s*\(|\bnew\s+Function\s*\(/.test(source)) problems.push(`${name}: eval or new Function is not allowed`);
    }
    if (name.endsWith('.html')) {
      for (const match of source.matchAll(/<(?:script|link)[^>]*?(?:src|href)\s*=\s*["']([^"']+)["']/gi)) {
        if (/^(https?:)?\/\//.test(match[1])) continue;
        if (!files.has(resolve(name, match[1]))) problems.push(`${name}: references missing file ${match[1]}`);
      }
    }
    if (/\.m?js$/.test(name)) {
      for (const match of source.matchAll(/(?:\bfrom\s+|\bimport\s+|\bimport\s*\(\s*)["'](\.{1,2}\/[^"']+)["']/g)) {
        if (!files.has(resolve(name, match[1]))) problems.push(`${name}: imports missing file ${match[1]}`);
      }
    }
  }

  const locales = [...files.keys()].filter((name) => /^_locales\/[^/]+\/messages\.json$/.test(name));
  const keysOf = (name) => { try { return Object.keys(JSON.parse(text(name))).sort(); } catch { problems.push(`${name}: not JSON`); return []; } };
  const reference = locales.find((name) => name.includes(`/${manifest.default_locale}/`));
  if (!reference) problems.push('_locales: default locale is missing');
  else {
    const wanted = keysOf(reference);
    for (const name of locales) {
      const have = keysOf(name);
      for (const key of wanted) if (!have.includes(key)) problems.push(`${name}: missing key ${key}`);
      for (const key of have) if (!wanted.includes(key)) problems.push(`${name}: extra key ${key}`);
    }
  }

  return problems;
}

// A deterministic zip: sorted names, fixed timestamps, no extra fields.
export function makeZip(files) {
  const names = [...files.keys()].sort();
  const local = [];
  const central = [];
  let offset = 0;
  for (const name of names) {
    const data = files.get(name);
    const packed = zlib.deflateRawSync(data, { level: 9 });
    const nameBytes = Buffer.from(name, 'utf8');
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);          // version needed
    common.writeUInt16LE(0x0800, 2);      // UTF-8 names
    common.writeUInt16LE(8, 4);           // deflate
    common.writeUInt16LE(0, 6);           // time
    common.writeUInt16LE(0x0021, 8);      // date: 1980-01-01
    common.writeUInt32LE(zlib.crc32(data), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(nameBytes.length, 22);
    common.writeUInt16LE(0, 24);
    const head = Buffer.alloc(4);
    head.writeUInt32LE(0x04034b50, 0);
    local.push(head, common, nameBytes, packed);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    common.copy(entry, 6);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBytes);
    offset += 4 + common.length + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
