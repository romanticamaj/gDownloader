import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EXPECTED, checkPackage, makeZip, readTree } from '../../scripts/lib/package-check.mjs';
import { extensionDir } from '../e2e/helpers/extension.mjs';

const tree = () => readTree(extensionDir);
const text = (files, name) => files.get(name).toString('utf8');
const withFile = (files, name, content) => new Map(files).set(name, Buffer.from(content));
const editJson = (files, name, edit) => { const value = JSON.parse(text(files, name)); edit(value); return withFile(files, name, JSON.stringify(value)); };

test('the real extension passes the package check', () => {
  assert.deepEqual(checkPackage(tree()), []);
});

test('a permission change must be made in the manifest and the expected list together', () => {
  const more = editJson(tree(), 'manifest.json', (m) => { m.permissions.push('tabs'); });
  assert.match(checkPackage(more).join('\n'), /permissions.*tabs/);
  const hosts = editJson(tree(), 'manifest.json', (m) => { m.host_permissions = ['<all_urls>']; });
  assert.match(checkPackage(hosts).join('\n'), /host_permissions/);
  const fewer = editJson(tree(), 'manifest.json', (m) => { m.optional_permissions = []; });
  assert.match(checkPackage(fewer).join('\n'), /optional_permissions/);
  assert.deepEqual(EXPECTED.host_permissions, []);
  // Changes answers to the extension's own requests only (one rule, own-requests.mjs); no install warning, no site access by itself.
  assert.deepEqual(EXPECTED.permissions, ['activeTab', 'declarativeNetRequestWithHostAccess', 'scripting', 'storage', 'unlimitedStorage', 'webRequest']);
});

test('core purity, missing references and remote code are reported', () => {
  assert.match(checkPackage(withFile(tree(), 'src/core/bad.mjs', 'export const x = window.name;')).join('\n'), /src\/core\/bad\.mjs.*window/);
  assert.match(checkPackage(withFile(tree(), 'app.html', '<script type="module" src="src/app/missing.mjs"></script>')).join('\n'), /missing\.mjs/);
  assert.match(checkPackage(withFile(tree(), 'panel.html', '<script src="https://cdn.example/x.js"></script>')).join('\n'), /remote/);
  assert.match(checkPackage(withFile(tree(), 'src/app/x.mjs', "import('https://cdn.example/x.mjs');")).join('\n'), /remote/);
  assert.match(checkPackage(withFile(tree(), 'src/app/y.mjs', 'const f = new Function("return 1"); eval("1");')).join('\n'), /eval|Function/);
  assert.match(checkPackage(withFile(tree(), 'src/app/z.mjs', "import { a } from './nowhere.mjs';")).join('\n'), /nowhere\.mjs/);
});

test('locales must define the same keys, and vendored files must match their recorded hash', () => {
  const lost = editJson(tree(), '_locales/zh_TW/messages.json', (m) => { delete m.actionTitle; });
  assert.match(checkPackage(lost).join('\n'), /zh_TW.*actionTitle/);
  const tampered = withFile(tree(), 'vendor/mediabunny/mediabunny.min.mjs', 'export const x = 1;');
  assert.match(checkPackage(tampered).join('\n'), /mediabunny.*hash differs/);
});

test('files that do not belong in a package are refused', () => {
  for (const name of ['notes.map', 'src/app/a.test.mjs', '.DS_Store', 'video.mp4', 'secret.env']) {
    assert.match(checkPackage(withFile(tree(), name, 'x')).join('\n'), new RegExp(name.replace('.', '\\.')), name);
  }
});

test('the zip is reproducible and holds exactly the checked files', () => {
  const files = new Map([['b.txt', Buffer.from('bbb')], ['a/a.txt', Buffer.from('a'.repeat(5000))]]);
  const first = makeZip(files);
  assert.equal(crypto.createHash('sha256').update(first).digest('hex'), crypto.createHash('sha256').update(makeZip(new Map([...files].reverse()))).digest('hex'));
  assert.equal(first.readUInt32LE(0), 0x04034b50);
  const end = first.length - 22;
  assert.equal(first.readUInt32LE(end), 0x06054b50);
  assert.equal(first.readUInt16LE(end + 10), 2);
  const nameLength = first.readUInt16LE(26), extra = first.readUInt16LE(28), size = first.readUInt32LE(18);
  assert.equal(first.toString('utf8', 30, 30 + nameLength), 'a/a.txt');
  const body = first.subarray(30 + nameLength + extra, 30 + nameLength + extra + size);
  assert.equal(zlib.inflateRawSync(body).toString(), 'a'.repeat(5000));
});

test('manifest keys that widen what the extension can touch are pinned', () => {
  const add = (edit) => checkPackage(editJson(tree(), 'manifest.json', edit)).join('\n');
  assert.match(add((m) => { m.content_scripts = [{ matches: ['<all_urls>'], js: ['sw.js'] }]; }), /content_scripts/);
  assert.match(add((m) => { m.externally_connectable = { matches: ['https://evil.example/*'] }; }), /externally_connectable/);
  assert.match(add((m) => { m.web_accessible_resources = [{ resources: ['app.html'], matches: ['<all_urls>'] }]; }), /web_accessible_resources/);
  assert.match(add((m) => { m.content_security_policy.extension_pages = "script-src 'self' 'unsafe-eval'"; }), /content_security_policy/);
  assert.match(add((m) => { m.key = 'abc'; }), /unexpected manifest key: key/);
  assert.match(add((m) => { delete m.content_security_policy; }), /content_security_policy/);
});

test('every vendored file needs a recorded hash', () => {
  assert.match(checkPackage(withFile(tree(), 'vendor/mediabunny/extra.mjs', 'export const y = 2;')).join('\n'), /vendor\/mediabunny\/extra\.mjs.*no recorded hash/);
  assert.match(checkPackage(withFile(tree(), 'vendor/other/lib.mjs', 'export const y = 2;')).join('\n'), /vendor\/other\/lib\.mjs.*no recorded hash/);
});

test('symbolic links are refused instead of followed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-tree-'));
  try {
    fs.writeFileSync(path.join(dir, 'real.txt'), 'x');
    fs.symlinkSync(os.tmpdir(), path.join(dir, 'link'));
    assert.throws(() => readTree(dir), /link.*not a regular file/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
