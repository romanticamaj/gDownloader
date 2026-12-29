# Permissions and why each is needed

Changing a permission means changing four places together: `manifest.json`,
`EXPECTED` in `scripts/lib/package-check.mjs`, its test, and this file.

## Requested at install

| Permission | Why | What it does not do |
|---|---|---|
| `storage` | Keep the queue, history and settings | No sync to any server |
| `unlimitedStorage` | Staged video data is large and must not be evicted in the middle of a download | Does not grant access to anything outside the extension's own storage |
| `activeTab` | Look for videos on the current tab when you open the panel | No access to other tabs or to later visits |
| `scripting` | Run the detection script in a tab you invoked the extension on, or on a site you enabled; during a download, put a small relay in the page the video came from so a request can be made the way that page makes it | Nothing runs on sites you have not enabled. The relay answers only this extension's own pages, performs plain reads of web addresses, and never follows a redirect |
| `webRequest` | Notice which video manifests a page loads; and, for the extension's own download requests, read where a server's "go to another address" points, so that address can be checked before the extension asks there. Observation only, and only on sites you enabled | A page's requests are never blocked, changed or redirected |
| `declarativeNetRequestWithHostAccess` | One rule, for the extension's own download requests only: when a server answers "go to another address", the extension is shown that answer instead of the browser acting on it. The extension does not follow addresses it has not checked, and without the rule Chrome keeps the refused connection open until the site can no longer be reached | No request made by a web page is touched; nothing is blocked or sent elsewhere; no effect on sites you have not enabled; no install warning |

No site access is requested at install.

## Asked for when you use the feature

| Permission | Asked when | Why |
|---|---|---|
| Access to a site (`http://*/*`, `https://*/*`, granted per site or for all sites) | You choose "Watch this site" in the panel or "Watch all sites" in settings | Automatic detection on that site and downloading with your signed-in session |
| `downloads` | You choose Chrome's Downloads folder as the destination | Hand the finished file to Chrome and learn when it is saved |
| `notifications` | You turn on "Tell me when a download finishes or needs me" in settings | A notice from the system when a download finishes, waits or fails while the downloads page is not the tab in front. Off by default; nothing is shown and nothing is saved until the browser's own question is answered with yes |

## What per-site access does and does not cover

Access to one site covers that site's own pages and addresses. A video whose playlist
is served from another address (a content network) is still found, because the page
itself lists what it loaded, and is read through that page: the request is made as the
page would make it, without cookies for the other address, and the browser applies the
same limits to it that it applies to the page. Access is given up per site in settings; "all sites" is given up
as a whole. When access is taken away, the extension forgets what it had noted about
that site's open tabs and tells the scripts in them to stop.
