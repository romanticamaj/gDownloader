// Numbers as people read them. Locale-neutral on purpose: sizes, clocks and
// resolutions look the same in every language the interface offers.

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];
const valid = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;

export function formatBytes(bytes) {
  if (!valid(bytes)) return null;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) { value /= 1024; unit += 1; }
  const shown = unit === 0 || value >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${shown} ${UNITS[unit]}`;
}

export function formatDuration(seconds) {
  if (!valid(seconds)) return null;
  const whole = Math.floor(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = String(whole % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

export function formatRate(bytesPerSecond) {
  return valid(bytesPerSecond) && bytesPerSecond > 0 ? `${formatBytes(bytesPerSecond)}/s` : null;
}

export function formatResolution({ width, height } = {}) {
  if (valid(width) && valid(height) && width && height) return `${width}×${height}`;
  return valid(height) && height ? `${height}p` : null;
}

// The rail draws what is on disk. With segments it is a map (which parts exist);
// with only a byte fraction it fills from the left. Each cell is 0..1.
export function railCells({ total, done, fraction }, cells) {
  if (total === undefined) {
    const filled = valid(fraction) ? Math.min(1, fraction) * cells : 0;
    return Array.from({ length: cells }, (_, index) => Math.max(0, Math.min(1, filled - index)));
  }
  const count = Math.min(cells, total);
  const sums = new Array(count).fill(0);
  const sizes = new Array(count).fill(0);
  for (let unit = 0; unit < total; unit += 1) sizes[Math.floor((unit * count) / total)] += 1;
  for (const unit of done) if (unit >= 0 && unit < total) sums[Math.floor((unit * count) / total)] += 1;
  return sums.map((sum, index) => sum / sizes[index]);
}
