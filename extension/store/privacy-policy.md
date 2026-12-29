# Privacy policy (draft)

Status: **draft, 待站長確認**. Written from the code as of 2026-12-29; not reviewed by a
lawyer, not published, and no store listing exists. Each statement below names where it
can be checked. When the code changes what is kept or sent, this file changes with it.

## In short

gDownloader saves videos from pages you choose to your own disk. It has no server. It
sends nothing about you or your browsing to its authors or to anyone else: no
analytics, no crash reports, no remote configuration, no account.

繁體中文摘要：gDownloader 把你選的影片存到你自己的磁碟。它沒有伺服器，不會把你的資料或瀏覽
紀錄傳給作者或任何第三方：沒有統計、沒有錯誤回報、沒有遠端設定、不需要帳號。所有紀錄只留在
這個瀏覽器裡，移除擴充功能就一併刪除。

## What the extension reads

| What | When | Why | Kept |
|---|---|---|---|
| The video elements of a page, its title, and the addresses of video playlists and files the page loads | Only on the tab you opened the panel on, or on a site you chose to watch | To list what can be downloaded | In the browser's session storage, per tab; cleared when the tab navigates or closes and when the browser closes |
| The response headers of those media requests (content type and length only) | Same | To tell a video playlist from other traffic | Same |
| The playlists and the video data themselves | When you look at a video in the panel (a few small requests to measure it) and when you download it | To show its size and to save it | The video data stays in the extension's private storage until the file is saved, then it is deleted |

The extension does not read page text, forms, passwords, cookies or browsing history.
It holds no `cookies`, `history` or `tabs` permission (`extension/manifest.json`;
`npm run check:ext` fails if a permission is added without its rationale).

## What is stored, and where

Everything is stored in this browser profile, on this device.

- **Queue and history**: for each download, the title you gave it, the address of the
  page it came from, the addresses of its media (these can contain access tokens the
  site put there), the file name and where it was saved. Removing an entry from the
  history deletes its record.
- **Settings**: language, theme, destination, preferred quality, how many downloads
  run together, whether notices are on.
- **A chosen folder**: the browser's own reference to it, so the same folder can be
  used again. The extension never learns the folder's full path.
- **Parts of unfinished downloads**: in the extension's private file storage. Deleted
  when the download is saved, cancelled or removed; leftovers can be deleted in
  Settings and are listed by the Doctor.

Web pages cannot read any of this: the extension's storage is closed to page scripts
(`test/e2e/boundary.e2e.mjs`). Removing the extension deletes all of it. Saved video
files are ordinary files of yours and stay where you saved them.

## What is sent, and to whom

Only requests for the video itself, to the addresses the page named:

- to the site you are on, with your signed-in session for that site, the way the
  browser would send them for the page itself;
- to another address the page loaded its video from, or that the video's own playlist
  names (a content network), without your cookies for that address.

Nothing else is sent. The extension contains no address of its own to send anything
to (the only web address in the package is the project's home page in the manifest),
loads no code from the network, and follows no redirect to an address it has not
checked (`docs/decisions/0006-checked-redirects.md`).

## Permissions

Listed one by one, with what each is not used for, in
[permissions.md](permissions.md). Site access is given per site, by you, and can be
taken back in Settings; when it is, what was noted about that site's open tabs is
forgotten.

## What the extension will not do

It does not remove copy protection (DRM), does not work around a platform's private
addressing, and says so in the panel instead of trying. Whether you may save a given
video is between you and the site and its terms; the extension does not check that
for you.

## Changes and contact

Changes to this policy are made in this file, in the public repository, with the
change that causes them. Questions and reports: the repository's issue tracker.

## Open points for the owner (待站長確認)

1. Whether the wording above is acceptable as the public policy, and where it will be
   hosted if the extension is ever listed (a listing needs a public address for it).
2. A contact other than the issue tracker, if one is wanted.
3. Review by someone qualified, if the extension is offered where that is required.
