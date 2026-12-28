// Entry point of the toolbar panel: the list of videos on the current page.
const root = document.getElementById('panel');
const open = document.createElement('button');
open.type = 'button';
open.id = 'open-app';
open.textContent = 'Downloads';
open.addEventListener('click', () => chrome.runtime.sendMessage({ type: 'open-app' }));
root.append(open);
root.dataset.ready = 'true';
