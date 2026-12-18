# In Case of Cyberattack

A mobile-friendly, offline household preparedness planner, adapted from the supplied Government Digital Disruption Checklist. It populates the **unchanged six-page fillable PDF template**, entirely on the user's device.

## Use it

1. Open the website and create a long, unique passphrase (at least 12 characters).
2. Type or paste information into the six sections. Normal phone text selection works, and each text field has a Copy button.
3. Changes are encrypted and saved in this browser. Use **Save & lock** before handing your device to someone else. Unlock with the same passphrase to resume.
4. Choose **Download filled PDF** to download the original template populated with your entries and checkboxes. The downloaded PDF remains editable in a PDF reader. PDF exports are password protected using AES-256 revision 6 encryption. PDFs automatically use the same passphrase as the saved session. The passphrase is held only in memory while unlocked and cleared on lock; it is never persisted or uploaded.
5. Download an **encrypted backup** periodically. A backup can be restored locally with its passphrase, including on another device you choose.

All 133 PDF text fields and checkboxes are mapped in `schema.json`. Text that cannot fit at a readable size is flagged before export, never silently truncated. A bundled Unicode font supports many additional scripts; unsupported characters produce a clear message rather than disappearing.

## Offline use

- Wait for **Ready offline**. All public app files, fonts, libraries, the PDF template and the separate offline app are cached by the service worker.
- On Android, use Chrome's Install app/Add to Home screen. On iOS, open in Safari and use Share → Add to Home Screen. Open the installed app once online to confirm readiness.
- **Download offline app** saves a self-contained HTML file. It makes no network requests and includes only the empty app, never the user's saved information. Open it in a browser that supports running local HTML apps. Some mobile file viewers do not; home-screen installation is recommended on phones.
- Installed apps, the website and downloaded copies may use separate storage. Transfer a plan between them using an encrypted backup, not an unprotected JSON file.
- Browser caches can be evicted. Keep the offline HTML, an encrypted backup and a printed plan if continuity is important.

## Privacy and security design

There is no backend, account system, analytics, third-party runtime service, form submission, remote PDF generation or online plan storage. Dependencies are vendored and available offline. The only website requests are for public static files. GitHub receives ordinary website-request metadata, such as IP addresses, but the app never sends entries, passphrases or saved plans.

Saved sessions and downloaded `.cyberplan` backups use:

- AES-256-GCM with a new random 96-bit IV for each save and authenticated format context.
- PBKDF2-SHA256 with 600,000 iterations and a random 128-bit salt for each new vault.
- A non-extractable key and the session passphrase held only in JavaScript memory while unlocked. The passphrase is needed for PDF exports using the same password. Both are cleared on lock; neither is persisted.
- An authenticated, versioned envelope. Corrupted data, incorrect passphrases and unsupported backup formats are rejected.
- No cleartext form entries in localStorage, IndexedDB, service-worker caches, URLs or logs.
- Automatic locking after five minutes without activity or one minute in the background. Sensitive editor DOM is removed when locked.
- Detection of saves from another tab to avoid silently overwriting a newer plan.
- A restrictive Content Security Policy; the separate offline HTML blocks all network connections.

This is **encryption**, not a digital signature. A signature by itself verifies authenticity; it does not hide the contents. There is no server-side recovery or password reset. Do not forget the passphrase.

### Practical boundaries

The saved plan is protected at rest, not while an authorized user has it unlocked. Someone with the passphrase and encrypted file can decrypt it. Device malware, browser extensions, a compromised app update or a compromised device can defeat browser protections. This has not received an independent security audit.

Exported PDFs require the saved-session passphrase used when the PDF was exported. There is no recovery for a forgotten PDF password. Clipboard contents, downloads and OS backups follow device settings and may sync if the user has enabled that. Static sites hosted under the same GitHub Pages origin share browser-origin privileges; encryption protects stored ciphertext, but a custom domain dedicated to this app is preferable when stronger origin isolation is needed. Do not use a shared passphrase across unrelated sites.

If localStorage is blocked, the plan can still be edited and encrypted in memory, but it will not survive closing the page. The UI warns the user to download an encrypted backup. Clearing browser storage can delete saved plans; deleting the app does not delete previously downloaded PDFs or backups.

## Development

The site is plain HTML, CSS and JavaScript modules. Building needs Node.js 22 or later and **no production dependency downloads**.

```sh
node --test tests/crypto.test.mjs
node scripts/build.mjs
node scripts/serve.mjs
```

Open `http://127.0.0.1:4173`. The build creates `offline-app.html`, a content-versioned `sw.js` and a `dist/` directory containing only public app assets. It never includes browser storage, test downloads or completed user forms.

For the isolated browser integration tests:

```sh
npm install
npx playwright install chromium
npm run test:browser
```

The development server must already be running. Alternatively, set `PLAYWRIGHT_MODULE` to an existing Playwright installation and `CHROME_PATH` to a Chromium executable. Tests cover field mapping, clipboard operations, local encryption, saved-session reopening, rejection of incorrect passphrases, PDF exports, long-entry handling, Unicode, mobile layout, backup restoration, service-worker offline use and the zero-network standalone app. They use synthetic data and an isolated browser profile.

## GitHub Pages

In repository **Settings → Pages**, select **GitHub Actions** as the build/deployment source. The included workflow tests encryption, builds the offline package, and deploys only `dist/` on pushes to `main`. No secrets are required for the app. Hosting and deployment permissions are separate from user plan data, which is never stored in the repository.

Expected URL: https://cl6040.github.io/in-case-of-cyberattack/

## Template and dependencies

`assets/template.pdf` is the blank fillable form created for this project. Its six-page design and field positions are preserved in every exported PDF. The checklist is an informational source; this independent tool is not an official government service.

Bundled dependencies: pdf-lib 1.17.1 (MIT) and @libpdf/core 0.5.3 (MIT, with Apache-2.0 fontbox components), @pdf-lib/fontkit 1.1.1 (MIT), and DejaVu Sans (Bitstream Vera/Arev font permissions). License texts are included under `vendor/` and `assets/`. The application source is licensed under MIT; third-party assets retain their own licenses.

## Change the saved-session passphrase

While unlocked, select **Change passphrase** in the tools below the form. Enter the current passphrase and confirm a new one with at least 12 characters. The app derives a fresh key with a fresh salt and re-encrypts the plan locally, replacing the saved vault only after the write succeeds. Future PDFs and encrypted backups use the new passphrase. Existing PDFs and backup files keep their previous passwords; download a fresh backup after changing it.

## Delete a saved plan

Choose **Delete saved plan** while unlocked, or on the locked welcome screen. Type DELETE and confirm. The app removes its encrypted vault from this browser’s localStorage, discards pending saves, clears the unlocked plan, keys and document review, and clears other open tabs via storage events. Cancel leaves everything intact. This does not erase downloaded PDFs, encrypted backups, OS backups, clipboard contents or other devices/browsers, and is not a claim of forensic erasure.

## Import from documents

Choose **Import from a document**. Text PDFs (up to 20 pages), TXT/CSV and PNG/JPEG/WebP images (up to 15 MB) are processed locally. English OCR uses bundled Tesseract.js 6.0.1 and Tesseract.js-core, plus English traineddata; no remote OCR service is used. Scanned PDFs must be imported as individual page images. Review and edit provider, account/policy reference and contact suggestions, choose a destination section/row, and explicitly approve replacing existing values. Only selected reviewed fields enter the encrypted plan. Original documents and extracted text are held temporarily in memory, never cached, saved or uploaded, and cleared on closing import, locking or deletion. Other details can be copied from the extracted text into form fields. Extraction uses deterministic patterns, may be inaccurate, and never executes document instructions.

OCR licenses (Apache-2.0) are included in vendor/document-ocr-LICENSE.txt. The standalone offline HTML includes the OCR worker, WASM engine and English model. Its larger download contains only public app resources, not user documents.
