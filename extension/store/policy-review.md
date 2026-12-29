# Store policy review

Status: **review for the owner, 待站長確認**. No listing exists and decision D3 keeps it
that way for now: the extension is installed by hand. This review is what would have
to hold before that changes. It is a reading by the project, not a ruling by the store.

Read on 2026-12-29: the Chrome Web Store program policies and the Manifest V3
requirements, as published at `developer.chrome.com/docs/webstore/program-policies/`
(`policies` and `mv3-requirements`). Neither page shows a date. The pages they link to
(user-data FAQ, Limited Use, the dashboard's privacy fields) were not read.

## Policy by policy

| Policy area | What it asks, in short | Where the extension stands | Risk |
|---|---|---|---|
| Single purpose | One narrow purpose that is easy to understand | One purpose: save a video from the page you are on. Queue, history, settings and the Doctor all serve it | Low |
| Use of permissions | The narrowest permissions that do the job | No site access at install; access per site, on request; `downloads` and `notifications` only when their feature is turned on. Each permission has a written reason and a list of what it is not used for ([permissions.md](permissions.md)); `npm run check:ext` fails on a permission without one | Medium: see 1 and 2 below |
| User data, privacy policy, limited use | A posted policy when user data is handled; disclosure; browsing activity used only for a feature the user sees | A draft exists ([privacy-policy.md](privacy-policy.md)). Page addresses and media addresses are read only to list and save videos, kept in the browser, sent nowhere | Medium: see 3 |
| Code readability, no remote code | Everything the extension does must be in the submitted package; no fetched logic | No bundler, no minified code of its own, no `eval`, no fetched script; the page policy is `script-src 'self'`. One vendored library, pinned by hash, with its licence ([vendor/VENDOR.md](../vendor/mediabunny/VENDOR.md)) | Low: see 4 |
| Unauthorised access to content | No circumventing paywalls or login restrictions | The extension requests what the signed-in page itself may request, with the user's own session, and nothing more. It does not remove encryption it has no key for, and refuses protected streams by name | Medium: see 5 |
| Unauthorised download of copyrighted media | No encouraging or enabling it | The store's own text says video downloaders do not by themselves break the policies, and may be kept out of featured placement. What the user saves is the user's responsibility; the listing text must not suggest otherwise | Medium: see 5 and 6 |
| API use | Chrome APIs for their intended purpose | `declarativeNetRequest` is used for one rule on the extension's own requests ([ADR 0005](../../docs/decisions/0005-redirects-as-answers.md)); `webRequest` observes only | Low to medium: see 2 |

## Points that need a decision or a careful sentence

1. **Access to all sites.** `http://*/*` and `https://*/*` are optional and granted
   per site, but "Watch all sites" exists. Broad access is what reviewers look at
   first. The justification is the single purpose itself: a video can be on any site.
   Alternative if it is refused: drop "all sites" and keep per-site access only; the
   code already works that way.
2. **`declarativeNetRequestWithHostAccess`.** An unusual permission for a downloader.
   The reason is a measured browser behaviour, written up in ADR 0005, and the rule
   touches only requests the extension itself makes. The store sentence for it is in
   permissions.md and was changed in task 5.4; it needs the owner's eye.
3. **Privacy policy.** A listing needs it posted at a public address and linked in the
   dashboard, and the dashboard's data-use questions answered to match it. Neither
   exists yet. The draft says job records can hold media addresses with access tokens
   in them; they stay in the browser.
4. **The vendored library** is shipped minified as its authors publish it. Its source,
   version and hash are recorded. If a reviewer asks for readable code, the unminified
   build of the same version is the answer; that swap has not been tried.
5. **The words "any site".** The extension must not be described as working
   everywhere, and is not: protected streams, platforms with private addressing and
   live streams are refused with a reason. Listing text, screenshots and the README
   must keep saying so. No screenshot or example may show a commercial site's content.
6. **A named platform.** The policies read do not name any video platform. A
   platform's own terms can still forbid downloading, and the extension does not
   attempt the platforms it would have to work around. This stays "Not planned".
7. **Notices.** The permission is optional and asked for only when the setting is
   turned on. Automation cannot answer the browser's question, so the first-time
   prompt is on the owner's manual list.

## Not done here

No listing, no store account action, no submission, no screenshots or promotional
images for a listing, no dashboard answers. Publishing is outside what this work was
authorised to do.
