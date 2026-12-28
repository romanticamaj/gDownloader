// A pair of connected message ports as the browser gives an extension page and a
// content script. Messages are copied through JSON, as extension messaging does, and
// delivered on a later turn. `sent` counts what each side posted.
export function portPair(name, sender) {
  const make = () => ({ name, listeners: [], gone: [], open: true, sent: [] });
  const a = make();
  const b = make();
  const face = (self, other, extra = {}) => ({
    name, ...extra,
    postMessage(message) {
      if (!self.open) throw new Error('Attempting to use a disconnected port object');
      self.sent.push(message);
      const copy = JSON.parse(JSON.stringify(message));
      setImmediate(() => { if (other.open) for (const listener of [...other.listeners]) listener(copy); });
    },
    disconnect() {
      if (!self.open) return;
      self.open = false;
      setImmediate(() => { if (other.open) { other.open = false; for (const listener of [...other.gone]) listener(); } });
    },
    onMessage: { addListener: (fn) => self.listeners.push(fn) },
    onDisconnect: { addListener: (fn) => self.gone.push(fn) },
  });
  return { near: face(a, b), far: face(b, a, { sender }), nearState: a, farState: b };
}
