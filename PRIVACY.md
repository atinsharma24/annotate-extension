# Privacy

Annotate is a feedback tool: it records what you deliberately annotate on the
pages you choose, and sends it **only** to the Orbiter instance you configure,
authenticated with **your** API key. Nothing is sent anywhere else, and no
analytics or third‑party trackers are bundled.

## What is recorded, and when

Recording happens only inside an **active annotation session that you start**, on
the pages you capture:

- **Screenshots** of the pages you annotate (uploaded to your Orbiter's R2, or
  inlined in the bundle when R2 is unconfigured).
- **DOM context** for pinned elements — selector, tag, classes, bounding boxes, a
  short text excerpt, and a bounded set of computed styles. Metadata is truncated
  and the whole bundle is size‑bounded.
- **Your annotations** — notes (with optional priority), drawings, and pins.
- **Build + environment** — the page's build sha (if the app exposes one; see
  [CAPTURE.md](./CAPTURE.md)) and a deployment tier (`local`/`staging`/`production`/
  `preview`/`unknown`) classified from the URL against your configured domains.
- **Console & network errors** — see below.

The bundle leaves the browser **only** when you click *Send to Orbiter* (or export
it as a zip yourself). Until then it lives in this browser profile's local storage.

## The console/network collector

A small collector runs at `document_start` on `http(s)` pages so it can observe
the page's own `console` and `fetch`/`XHR`. It keeps a **ring buffer of the last
50** entries: `console.error`/`console.warn`, uncaught exceptions and unhandled
rejections, and failed network requests (status ≥ 400 or a network failure).

**Guarantees:**
- Request/response **bodies and headers are never recorded**.
- Logged URLs are **query‑stripped** (no query‑string secrets).
- Each message is **capped at 500 characters**.
- The buffer stays **inside the page** and is snapshotted into a bundle **only**
  when you capture that page during a session.
- The collector never breaks a host page; if it can't run, the bundle records
  `console_log: null` and a `collector_error` string, and capture still completes.

## Permissions — why each is requested

| Permission | Why |
|---|---|
| `activeTab`, `scripting` | Inject the annotation overlay into the tab **you** start a session on (on demand — never automatically). |
| `storage`, `unlimitedStorage` | Store your session (annotations + screenshots) and your Orbiter connection settings locally. `unlimitedStorage` accommodates screenshot data. |
| `downloads` | Save a feedback bundle as a `.zip` when you choose *Export*. |
| `tabs` | Support multi‑page sessions — detect navigation and track which tabs are annotating. |
| `alarms` | Drive the durable retry of a queued submission (backoff heartbeat) so a report isn't lost if the network hiccups. |
| `host_permissions: <all_urls>` | So you can annotate **any** page you choose. The on‑page overlay is injected only when you start a session; the MAIN‑world collector runs on `http(s)` pages but, per above, keeps its buffer in‑page until you capture. |

## Where your data goes

Feedback bundles are sent to the **Orbiter base URL you configure**, using **your
API key**, over HTTPS. Annotate has no backend of its own and contacts no other
host. Your API key is stored locally and never leaves this browser profile except
as the `Authorization` header on requests to your Orbiter.
