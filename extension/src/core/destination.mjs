// Where a finished download is saved, and what counts as proof that it was (ADR 0002).
// Two kinds, kept apart: a subfolder of Chrome's Downloads, or a folder the user chose.
// A chosen folder is held as a reference to a stored handle, never as a path.

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const ILLEGAL = /[<>:"|?*\u0000-\u001f\u007f]/g;
const MAX_DEPTH = 4;
const MAX_FOLDER_LENGTH = 120;
const REF = /^[A-Za-z0-9_-]{1,64}$/;
const bad = (what) => new Error(`Invalid ${what}`);

/** A relative subfolder of Downloads made of safe names; '' for Downloads itself. Throws on anything that could leave it. */
export function cleanFolder(value) {
  if (typeof value !== 'string') throw bad('folder');
  const text = value.trim();
  if (/^[\\/]/.test(text)) throw bad('folder: absolute path');
  const parts = text.split(/[\\/]/).map((part) => part.trim()).filter((part) => part !== '' && part !== '.');
  if (parts.some((part) => part === '..' || part === '~') || /^[A-Za-z]:$/.test(parts[0] ?? '')) throw bad('folder: not inside Downloads');
  const names = parts.map((part) => {
    const name = part.replace(ILLEGAL, '').replace(/[. ]+$/, '');
    if (!name) throw bad('folder name');
    return RESERVED.test(name) ? `_${name}` : name;
  });
  const folder = names.join('/');
  if (names.length > MAX_DEPTH || folder.length > MAX_FOLDER_LENGTH) throw bad('folder: too deep or too long');
  return folder;
}

/** The stored or received form of a destination, reduced to what is meant. Throws when it is neither kind. */
export function normalizeDestination(value) {
  if (value?.backend === 'downloads') return { backend: 'downloads', folder: cleanFolder(value.folder ?? '') };
  if (value?.backend === 'directory' && typeof value.ref === 'string' && REF.test(value.ref)) return { backend: 'directory', ref: value.ref };
  throw bad('destination');
}

const singleName = (name) => typeof name === 'string' && name !== '' && name !== '.' && name !== '..' && !/[\\/]/.test(name);

/** The name handed to Chrome: relative to Downloads, forward slashes. */
export function downloadsPath(destination, fileName) {
  if (!singleName(fileName)) throw bad('file name');
  return destination.folder ? `${destination.folder}/${fileName}` : fileName;
}

/** Is this the word of the job's own destination that the file is there? */
export function isReceipt(receipt, job) {
  if (!receipt || typeof receipt !== 'object' || receipt.backend !== job.destination.backend) return false;
  if (!singleName(receipt.name) || !Number.isInteger(receipt.bytes) || receipt.bytes < 0) return false;
  if (receipt.backend === 'downloads') return Number.isInteger(receipt.downloadId);
  if (receipt.backend === 'directory') return receipt.ref === job.destination.ref;
  return false;
}

const INTERRUPTS = {
  FILE_NO_SPACE: ['quota', 'disk'], FILE_ACCESS_DENIED: ['target', 'access-denied'], USER_CANCELED: ['target', 'canceled'],
  FILE_NAME_TOO_LONG: ['target', 'name-too-long'], FILE_TOO_LARGE: ['target', 'too-large'],
  FILE_VIRUS_INFECTED: ['target', 'blocked'], FILE_BLOCKED: ['target', 'blocked'], FILE_SECURITY_CHECK_FAILED: ['target', 'blocked'],
  USER_SHUTDOWN: ['target', 'interrupted'], CRASH: ['target', 'interrupted'],
};

/** Why Chrome stopped a save (its interrupt reason), as what the job should wait for. */
export function exportFailure(code) {
  const [kind, detail] = INTERRUPTS[code] ?? ['target', 'failed'];
  return { kind, detail };
}

/** Where the file went, for display: the place as the user knows it and the name. Never a path of the machine. */
export function receiptLabel(receipt) {
  if (receipt?.backend === 'downloads') return ['Downloads', receipt.folder, receipt.name].filter(Boolean).join('/');
  if (receipt?.backend === 'directory') return [receipt.folderName, receipt.name].filter(Boolean).join('/');
  return null;
}
