// What an HTTP answer has to look like before its bytes are stored. Pure: the
// caller passes status and header values in. A server's word about ranges is
// checked against what was asked, because storing the wrong bytes under the right
// name would only show up as a broken video much later.
import { MAX_RANGE_BYTES, MAX_SEGMENTS } from './constants.mjs';

const RANGE = /^bytes (\d+)-(\d+)\/(\d+|\*)$/;
const whole = (value) => Number.isSafeInteger(value) && value >= 0;

/** Cut a file of `total` bytes into ranges. Larger files get larger ranges rather than more than the unit limit. */
export function fileUnits(total, size = MAX_RANGE_BYTES) {
  if (!whole(total) || total === 0) throw new Error('Invalid file size');
  const length = Math.max(size, Math.ceil(total / MAX_SEGMENTS));
  const units = [];
  for (let offset = 0; offset < total; offset += length) units.push({ offset, length: Math.min(length, total - offset) });
  return units;
}

/** The value to send as If-Range: a strong entity tag, else the modification date, else nothing. */
export function validatorOf({ etag, lastModified } = {}) {
  const usable = (value) => typeof value === 'string' && value.length > 0 && value.length <= 512;
  if (usable(etag) && !etag.startsWith('W/')) return etag;
  return usable(lastModified) ? lastModified : null;
}

/** Read the answer to a request for the first byte: size, whether ranges work, and the validator. */
export function describeProbe({ status, contentRange, contentLength, etag, lastModified, contentType } = {}) {
  const none = { total: null, ranged: false, validator: null, type: contentType ?? null };
  if (status === 206) {
    const match = RANGE.exec(contentRange ?? '');
    if (!match || match[1] !== '0' || match[2] !== '0' || match[3] === '*' || Number(match[3]) === 0 || !whole(Number(match[3]))) return none;
    return { total: Number(match[3]), ranged: true, validator: validatorOf({ etag, lastModified }), type: contentType ?? null };
  }
  if (status !== 200) return none;
  const length = /^\d+$/.test(contentLength ?? '') ? Number(contentLength) : null;
  return { ...none, total: length !== null && whole(length) && length > 0 ? length : null };
}

/**
 * Why a response to a range request must not be stored, or null when it is exactly
 * the range asked for. `total` is the file size learned earlier, when known.
 * `hidden`: the caller knows the browser withholds Content-Range from it (a page reading
 * another origin sees only the status and the length). Then a partial answer of exactly
 * the asked length is accepted; that is weaker proof and callers record it as such.
 */
export function checkPartial({ status, contentRange, contentLength } = {}, { offset, length }, { total = null, hidden = false } = {}) {
  if (status === 200) return 'range-ignored';
  if (status === 416) return 'range-unsatisfiable';
  if (hidden && status === 206 && (contentRange ?? null) === null) return contentLength === String(length) ? null : 'range-mismatch';
  const match = status === 206 ? RANGE.exec(contentRange ?? '') : null;
  if (!match || Number(match[1]) !== offset || Number(match[2]) !== offset + length - 1) return 'range-mismatch';
  if (total !== null && match[3] !== '*' && Number(match[3]) !== total) return 'changed';
  return null;
}
