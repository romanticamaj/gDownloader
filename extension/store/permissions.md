# Permissions and why each is needed

Changing a permission means changing four places together: `manifest.json`,
`EXPECTED` in `scripts/lib/package-check.mjs`, its test, and this file.

## Requested at install

| Permission | Why | What it does not do |
|---|---|---|
| `storage` | Keep the queue, history and settings | No sync to any server |
| `unlimitedStorage` | Staged video data is large and must not be evicted in the middle of a download | Does not grant access to anything outside the extension's own storage |
| `activeTab` | Look for videos on the current tab when you open the panel | No access to other tabs or to later visits |
| `scripting` | Run the detection script in a tab you invoked the extension on, or on a site you enabled | Nothing runs on sites you have not enabled |
| `webRequest` | Notice which video manifests a page loads. Observation only, and only on sites you enabled | Requests are never blocked, changed or redirected |

No site access is requested at install.

## Asked for when you use the feature

| Permission | Asked when | Why |
|---|---|---|
| Access to a site (`http://*/*`, `https://*/*`, granted per site or for all sites) | You choose "Enable on this site" or "All sites" | Automatic detection on that site and downloading with your signed-in session |
| `downloads` | You choose Chrome's Downloads folder as the destination | Hand the finished file to Chrome and learn when it is saved |
| `notifications` | You turn on completion notices | Tell you when a download finishes or needs attention |
