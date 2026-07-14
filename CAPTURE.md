# CAPTURE.md — making your app legible to Annotate

Annotate bundles (schema 1.3+) record per page **which build the feedback was
given against**, **which environment it ran in**, and **what the page did**
(console errors, failed requests). The first one needs a single line of
cooperation from the target app; the other two work out of the box.

## Build identity (one line per app)

Expose the deployed commit SHA via a meta tag in the document head. For a
Next.js app, add this to the root layout:

```tsx
<meta
  name="build-sha"
  content={process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA ?? "dev"}
/>
```

Also accepted (checked second, e.g. for non-Next apps or when you can't touch
the head):

```html
<script>window.__BUILD_SHA__ = "a3f9c21…";</script>
```

At capture time the extension reads the meta tag first, then
`window.__BUILD_SHA__`, else records `null`. Each page in a session carries its
own value — pages from different apps/builds in one session are recorded
per-page:

```json
"build": { "sha": "a3f9c21…", "source": "meta" }
```

`source` is `"meta"`, `"window"`, or `null` when neither was found.

## Environment classification

Each captured page's URL is classified into `"environment"`:

| Value | Rule |
|---|---|
| `local` | `localhost`, `*.localhost`, `127.0.0.1`, `[::1]` |
| `staging` | hostname (or a subdomain of one) in the extension options' Staging list |
| `production` | hostname (or a subdomain of one) in the Production list |
| `preview` | `*.vercel.app` (Vercel git-branch / deployment previews) |
| `unknown` | anything else |

Precedence is top-to-bottom: `local` always wins; the configured lists win over
the `vercel.app` heuristic (so an app actually served in production from
`myapp.vercel.app` can be pinned by listing it under Production). Both lists
default to empty — configure them in the extension's options page, one hostname
per line.

## Console and network log

A tiny collector runs on every http(s) page at `document_start` (MAIN world, so
it sees the app's own console and fetch/XHR). It keeps a ring buffer of the
**last 50** of:

- `console.error` / `console.warn`
- uncaught exceptions and unhandled promise rejections
- failed network requests: fetch/XHR with status ≥ 400 or outright network
  failure, plus other resources (img/script/css) with an HTTP error status

On page capture the buffer is snapshotted into the page's `"console_log"`; each
note is also stamped with `errors_in_last_10s` so triage can tell "cosmetic
complaint" from "something broke while they were looking at it."

**Privacy guards:** request/response bodies and headers are never recorded,
URLs are query-stripped, and each message is capped at 500 chars. The buffer
lives only inside the page and leaves it exclusively when the user captures a
page during a feedback session.

**Failure isolation:** the collector never breaks a host page; if it can't run
somewhere, bundles record `"console_log": null` plus a `"collector_error"`
string — capture still completes.

## What downstream tooling can rely on

- `manifest.json` in every bundle carries `source: "extension"`,
  `extension_version`, and a `pages` index (`page_id`, `url`, `environment`,
  `build_sha`, `error_count`) — route without parsing annotations.json.
- `notes.md` page headers include `build a3f9c21 · local · 3 console errors`.
- Schema changes are additive: 1.1 and 1.2 bundles stay parseable, and 1.3
  fields are `null` (never absent) on pages where a value couldn't be read.
