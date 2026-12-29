// Is a finished download's file still where it was saved? Asked of whoever saved it, and
// only as far as that can be known without bothering the user: 'present', 'missing' or
// 'unknown'. A file moved afterwards is not a failed download (QUEUE-03).

export async function fileState({ chrome, handles }, receipt) {
  try {
    if (receipt?.backend === 'downloads') {
      if (!(await chrome.permissions.contains({ permissions: ['downloads'] }))) return 'unknown';
      const [item] = await chrome.downloads.search({ id: receipt.downloadId });
      if (!item) return 'unknown';
      return item.exists === false ? 'missing' : 'present';
    }
    if (receipt?.backend === 'directory') {
      const dir = await handles.get(receipt.ref);
      if (!dir || (await dir.queryPermission({ mode: 'read' })) !== 'granted') return 'unknown';
      try { await dir.getFileHandle(receipt.name); return 'present'; } catch (error) { return error?.name === 'NotFoundError' ? 'missing' : 'unknown'; }
    }
  } catch { /* not knowable */ }
  return 'unknown';
}
