// The shared core must run unchanged in Node tests and in the extension, so it may
// not name any browser, network or Node API. Checked on raw text, comments included,
// by the unit test and by the package check.
export const CORE_FORBIDDEN = [
  /\bchrome\./, /\bwindow\b/, /\bdocument\b/, /\bnavigator\b/, /\bglobalThis\b/, /\bfetch\(/,
  /\bXMLHttpRequest\b/, /\bWebSocket\b/, /\bWorker\b/, /\bindexedDB\b/, /\blocalStorage\b/,
  /['"]node:/, /\brequire\(/, /\bprocess\./,
];

export function coreViolations(source) {
  const found = [];
  source.split('\n').forEach((line, index) => {
    for (const pattern of CORE_FORBIDDEN) if (pattern.test(line)) found.push(`${index + 1}: ${pattern.source}`);
  });
  return found;
}
