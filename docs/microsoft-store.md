# Publishing GDM to the Microsoft Store

GDM can be listed on the Microsoft Store for Windows 10/11. Two routes are
possible; **Route A is recommended** because it keeps the browser integration
working exactly as users expect.

## Route A (recommended): unpackaged Win32 EXE

Microsoft Store accepts classic installers (EXE/MSI). Everything works
unchanged — NSIS installer, native messaging with Chrome/Edge/Firefox, registry
registration, auto-launch.

1. Build the installer:
   ```
   npm run dist:win        # -> release/GDM-0.1.0-setup.exe
   ```
2. In [Partner Center](https://partner.microsoft.com/dashboard) create a new
   **Windows app** and pick the **MSI or EXE** packaging option.
3. Upload `release/GDM-<version>-setup.exe` (zipped, if asked).
4. Fill in the listing (description, screenshots, categories, age rating) and
   submit for certification.

Notes for certification:

- The app installs per-user under `%LOCALAPPDATA%\Programs` and writes only to
  `HKCU`, which is what reviewers expect from a per-user utility.
- GDM does not run in the background without a window, does not auto-start with
  Windows by itself and does not change browser settings, so it passes the
  "unexpected behavior" checks.
- Keep the NSIS build's `perMachine: false` (already set) so no admin rights are
  needed.

## Route B: MSIX package

Use this if you want the fully packaged Store experience (Store-signed,
containerized, Store-managed updates):

1. Reserve your app name in Partner Center and open
   **Product identity** — copy `Package/Identity/Name` and
   `Package/Identity/Publisher`.
2. Put those values into `package.json`:
   ```json
   "appx": {
     "identityName": "<Package/Identity/Name>",
     "publisher": "<Package/Identity/Publisher>",
     ...
   }
   ```
   (These two fields currently contain `YOURPARTNERID...` placeholders — the
   build fails certification until they are replaced.)
3. Build the upload package:
   ```
   npm run dist:store      # -> release/GDM-0.1.0.appx (upload package)
   ```
4. Choose **Store-managed signing** in Partner Center and upload the package.

### Browser integration under MSIX

MSIX runs the app in an MSIX container and virtualizes `HKCU` writes, so
entries the app makes for Chrome/Edge native messaging are not visible to the
browsers. To keep the extension takeover working in a packaged build:

- Declare the `unvirtualizedResources` restricted capability in the manifest and
  request approval from Microsoft when you submit (routinely granted for
  utilities that must interoperate with non-packaged software), **or**
- Ship the native-host registration as a separate small installer the user runs
  once (a `.cmd` that calls `reg add`), which Store policy allows as a
  documented setup step, **or**
- Fall back to the HTTP-only mode of the extension: the GDM bridge on
  `127.0.0.1:46713` works even when the native host cannot be registered — the
  extension then takes over downloads while GDM is running, and leaves them to
  the browser when it is not.

## Checklist before submitting either build

- [ ] App name reserved; identity values filled in (Route B).
- [ ] Screenshots at 1366×768 or larger (the main list view is enough).
- [ ] Age rating questionnaire completed (it is a download utility: no content).
- [ ] Privacy policy URL listed (the app stores task metadata locally only).
- [ ] Support website/email listed.
- [ ] Version bumped in `package.json` (Store requires a strictly increasing
      version on updates).

## Also useful

- The Store does not deliver updates for Route A builds; you can keep
  distributing the installer from GitHub Releases in parallel.
- For signed Route B packages for direct distribution, add a code-signing
  certificate and set `CSC_LINK` / `CSC_KEY_PASSWORD` when building.
