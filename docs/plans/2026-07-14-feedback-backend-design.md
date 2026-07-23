# Feedback Backend — GitHub-Only Triage Pipeline

**Date:** 2026-07-14
**Status:** Validated design (brainstorming session), not yet implemented
**Scope decisions:** Agent triages bundles into **GitHub Issues** (no code changes in v1). Audience is **just me / my team** — no accounts, no billing, no servers.

## Summary

The Annotate extension already exports a self-contained, AI-readable zip bundle
(`manifest.json`, `annotations.json`, `notes.md` with P1/P2/P3 priorities,
badge-burned screenshots). This design adds the pipeline that gets a bundle
from the browser into an agent's hands — using GitHub as the entire backend:

```
Extension ──PUT zip──▶ feedback-inbox repo ──push trigger──▶ GitHub Actions
                                                                  │
                                                     headless Claude (claude -p)
                                                                  │
                                              ──▶ GitHub Issues in target repo
```

No AWS/GCP, no servers. Costs: Claude API usage only. Everything auditable in
git history. If product ambition materializes later, the bundle format and
triage prompt carry over unchanged to a serverless backend (rejected
alternatives below).

## Rejected alternatives

- **B: Thin serverless backend** (Cloudflare Worker/Lambda + R2/S3 + dispatch):
  better upload auth and multi-user story, but running infrastructure for a
  single-user tool. Revisit for design partners.
- **C: Dedicated agent service** (container on Cloud Run/Fly behind webhook +
  queue): most control, most ops. What B grows into; premature now.

## Section 1 — Moving pieces and data flow

### 1. Extension: new "Send" flow

- A **Send** button beside today's Export button builds the exact same zip via
  `buildZip()`, then PUTs it to the inbox repo with the GitHub Contents API:
  `PUT /repos/{owner}/feedback-inbox/contents/inbox/{session-id}.zip`
  (body is base64 — convenient, screenshots are already base64 data URLs).
- **Auth:** a fine-grained PAT scoped to *only* the inbox repo with Contents
  read/write, stored in `chrome.storage.local`, entered once in popup settings.
- **Targeting:** popup settings map annotated origin → target repo
  (e.g. `localhost:3000` → `aman/my-app`). The mapping travels inside the
  bundle as a `target_repo` field in `manifest.json`.

### 2. `feedback-inbox` repo (private)

Pure plumbing:
- `inbox/` — incoming zips
- `processed/{session-id}/` — unpacked bundles after the run; screenshots live
  here permanently so issues can hot-link them via `raw.githubusercontent.com`
  (solves image attachment, which the Issues API doesn't support directly)
- `.github/workflows/triage.yml` — the pipeline
- `PROMPT.md` — the triage prompt, versioned like code
- `fixtures/` — a sample bundle for prompt iteration

### 3. Workflow

Triggers on push to `inbox/**`. One bundle = one workflow run = one atomic
commit trail. The extension never talks to Anthropic; the API key lives only
as an Actions secret. The PAT in the browser can touch nothing but the inbox
repo.

## Section 2 — The agent run

The workflow is deliberately dumb; all intelligence lives in the prompt.

### Workflow steps

1. Checkout.
2. Detect which zip(s) landed in `inbox/` from the push diff.
3. Unzip each into `processed/{session-id}/`.
4. **Commit `processed/` and delete the zip — BEFORE the agent runs** (image
   links in issues 404 otherwise).
5. Run the agent.
6. Write a job summary linking created issues.

### Agent invocation

Headless Claude Code:

```
claude -p --allowedTools "Read,Glob,Bash(gh issue create:*),Bash(gh issue list:*)"
```

run inside the unpacked bundle directory. Same engine as the Agent SDK with
zero glue code; the multimodal Read tool means the agent genuinely *looks* at
each screenshot (E/N/D badges), not just the JSON.

**Secrets:** `ANTHROPIC_API_KEY`, plus a second PAT with issue-write on target
repos (as `GH_TOKEN` for `gh`).

### Triage prompt (PROMPT.md) instructs the agent to:

1. Read `manifest.json` for `target_repo`, then `annotations.json` +
   `notes.md`, then view every screenshot.
2. **Group intelligently** — one issue per *problem*, not per note. Three
   notes describing the same broken header become one issue citing all three
   note IDs.
3. For each issue:
   - Title from the note text.
   - Body: page URL, CSS selector(s) + text excerpts, reporter's exact words
     quoted, embedded screenshot via
     `raw.githubusercontent.com/{owner}/feedback-inbox/main/processed/{session}/screenshots/page-NN.png`.
   - Labels: `annotate` + `P1`/`P2`/`P3`.
4. **Dedupe first:** `gh issue list --label annotate`; comment on an existing
   issue instead of double-filing.

## Section 3 — Extension changes, error handling, testing

### Extension changes (~3 files touched)

- `src/shared/types.ts` + `export.ts`: add `target_repo` to the manifest,
  sourced from the origin→repo mapping in settings.
- `src/popup`: settings section (PAT, inbox repo name, origin→repo mappings)
  and the Send button. Send states: uploading → workflow triggered → done,
  with a link to the Actions run.
- `src/background`: `sendBundle()` beside the existing download path — same
  `buildZip()`, then one `fetch` PUT to the Contents API. No new dependencies.

### Error handling, by failure point

| Failure | Behavior |
|---|---|
| Upload fails (bad PAT, offline, >100MB zip) | Surface GitHub error in popup; offer "Download instead" — bundle never lost, local export always works. |
| Workflow fails (API outage, bad bundle) | Zip stays in `inbox/`; re-running the workflow retries. GitHub emails on workflow failure for free. |
| Agent files junk issues | Every issue carries the `annotate` label → `gh issue list --label annotate` + bulk close is the undo button. Run summary lists everything created. |
| Duplicate sends | Session ID in the zip filename → re-send overwrites, not duplicates; agent dedupe catches re-filed problems. |

### Testing

- **Unit (vitest, exists):** manifest/`target_repo` serialization.
- **E2E (Playwright, exists):** Send button produces a correct PUT payload
  against a mocked fetch.
- **Workflow:** `fixtures/` bundle in the inbox repo + a manual
  `workflow_dispatch` trigger, so the prompt can be iterated without touching
  the extension.
