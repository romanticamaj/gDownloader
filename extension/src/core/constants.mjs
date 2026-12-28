// Limits for untrusted input. A manifest is a few kilobytes that can describe
// unbounded work, so every expansion and every read is capped.
export const MAX_SEGMENTS = 100000;
export const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
export const MAX_SEGMENT_BYTES = 64 * 1024 * 1024;
export const MAX_RANGE_BYTES = 8 * 1024 * 1024;
export const MAX_URL_LENGTH = 8192;
export const MAX_TEMPLATE_WIDTH = 20;
