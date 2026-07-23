# Annotate

A Chrome extension (Manifest V3) that turns visual UI feedback into structured,
AI‑readable bundles and files them straight into **Orbiter's** intake inbox as
draft tickets. Point at what's broken, jot a note, and publish — Annotate
attaches the screenshot, the DOM context, the build sha, the deployment
environment, and the page's own console/network errors automatically.

## Install (internal / unlisted)

This is an internal tool distributed unlisted — not a public Web Store listing.

**From a packaged build (recommended):**
1. Download `annotate-<version>.zip` (or run `npm run package` to produce it).
2. Unzip it.
3. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**,
   and select the unzipped folder.

**From source (development):**
```bash
npm install
npm run build      # emits dist/
```
Then **Load unpacked** and select the `dist/` folder.

## Connect to Orbiter

1. Right‑click the Annotate toolbar icon → **Options** (or open it from the popup's
   "Connect to Orbiter…").
2. Paste your **Orbiter URL** and **API key**, click **Test connection**, then **Save**.
   Credentials are stored locally in this browser profile only.
3. *(Optional)* Set **Environment domains** (staging / production hostnames, one per
   line) so feedback is tagged by deployment tier, and pick a **Theme**.

You choose the **destination project per submission** in the popup at send time —
there is no single hard‑wired default, so a report can never silently land in the
wrong (or a since‑revoked) project.

## Use it

1. Click the toolbar icon → **Start annotating this page**. A floating toolbar
   appears over the page.
2. **Draw** shapes, **pin** elements, or add **notes** (with P1/P2/P3 priority).
   Browse and annotate across as many pages as you like — the session persists.
3. Click **Send to Orbiter**, pick the destination project, and send — or **Export
   zip** to download the bundle. A failed submit queues and retries automatically;
   the popup surfaces the status and a recovery path.

See **[CAPTURE.md](./CAPTURE.md)** to make your app maximally legible (expose a
build sha, configure environments) and **[PRIVACY.md](./PRIVACY.md)** for exactly
what is recorded and why each permission is requested.

## Develop

```bash
npm run dev         # Vite dev build (HMR)
npm run typecheck   # tsc --noEmit
npm test            # vitest (unit + integration)
npm run test:e2e    # Playwright against a built extension
npm run build       # production build → dist/
npm run package     # build, then zip dist/ → annotate-<version>.zip
```

- **Architecture:** `src/content/` (the closed‑shadow‑root overlay + modes),
  `src/background/` (service worker: capture, submit, durable outbox),
  `src/popup/` + `src/options/` (the apps), `src/shared/` (api, config, export,
  types), `src/manifest.ts`.
- Screenshots upload to Orbiter's R2 (presigned PUT) with an inline‑base64
  fallback; the submission bundle is `schema_version: "1.3"`.

## License

**UNLICENSED** — proprietary. See [LICENSE](./LICENSE) and [NOTICE](./NOTICE).
