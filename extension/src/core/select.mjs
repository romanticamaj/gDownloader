// Highest bitrate at or below the height limit; the lowest one when none fits.
export const atOrBelow = (items, maxHeight) => {
  const sorted = items.slice().sort((a, b) => b.bandwidth - a.bandwidth);
  return sorted.find(item => !maxHeight || !item.height || item.height <= maxHeight) || sorted.at(-1);
};

export const positive = value => { const n = Number(value); return Number.isFinite(n) && n > 0 ? n : null; };
