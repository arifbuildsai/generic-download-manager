# Privacy Policy — GDM Integration (browser extension)

_Last updated: December 11, 2026_

GDM Integration ("the extension") connects your browser to the GDM (Generic
Download Manager) desktop application ("the app"). This policy explains exactly
what data the extension handles and where it goes.

## The short version

**All data stays on your computer.** The extension sends download metadata only
to the GDM app running locally on your machine (127.0.0.1). It has no servers,
no analytics, no telemetry, and no advertising. Nothing is uploaded to us or to
any third party.

## What the extension handles

When you start a download in your browser (or right-click and choose
"Download with GDM"), the extension forwards the following to the GDM app on
your own device:

- the **file URL** being downloaded
- the site's **session cookies** for that URL (so downloads from sites you are
  signed in to keep working)
- the **referrer** and **user agent** of the request
- the suggested **file name**

## How the data is used

- The data is delivered exclusively to the locally installed GDM app over a
  local connection (`127.0.0.1:46713`) or through the browser's native
  messaging mechanism. It is never sent over the internet by the extension.
- The GDM app uses it to download the file you requested, with your
  authentication intact.
- The extension itself does not store cookies, URLs, or page content beyond
  what is needed to perform the hand-off (a small settings flag, e.g. whether
  takeover is enabled, is stored via `chrome.storage`).

## What the extension does NOT do

- It does **not** collect personally identifiable information.
- It does **not** track browsing history, activity, or location.
- It does **not** read or modify page content.
- It does **not** sell, transfer, or share data with any third party.
- It does **not** use data for advertising, creditworthiness, or lending.

## Host permissions

The extension requests broad host permissions because a download can be
started from any website. Permission to act on all sites is used only to
observe download events and link targets you explicitly invoke, and to read
the cookies needed for the specific download you requested.

## Contact

Questions about this policy: open an issue at
https://github.com/arifbuildsai/generic-download-manager/issues
