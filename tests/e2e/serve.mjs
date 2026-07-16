// Zero-dependency server for the E2E suite: static fixtures PLUS a stub of the
// Orbiter intake API (projects / upload-presign / R2 PUT sink / intake POST)
// with introspection + failure-injection endpoints for the submit spec.
// Playwright's webServer boots this on :8788 (see playwright.config.ts).
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join, normalize, extname } from 'node:path'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), 'fixtures')
const PORT = 8788
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.png': 'image/png',
  '.json': 'application/json',
}

// --- stub Orbiter state -------------------------------------------------------

const state = {
  submissions: [],
  uploads: {}, // filename → byte length
  authHeaders: [],
  seenSessions: new Set(),
  failNextSubmit: false,
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

async function handleApi(req, res, path) {
  if (path === '/__e2e/reset' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req)).toString() || '{}')
    state.submissions = []
    state.uploads = {}
    state.authHeaders = []
    state.seenSessions = new Set()
    state.failNextSubmit = Boolean(body.failNextSubmit)
    return json(res, 200, { ok: true })
  }
  if (path === '/__e2e/state' && req.method === 'GET') {
    return json(res, 200, {
      submissions: state.submissions,
      uploads: state.uploads,
      authHeaders: state.authHeaders,
      failNextSubmit: state.failNextSubmit,
    })
  }
  if (path === '/api/v1/projects' && req.method === 'GET') {
    state.authHeaders.push(req.headers.authorization || '')
    return json(res, 200, {
      success: true,
      data: {
        projects: [{ id: 'a1b2c3d4e5f6a1b2c3d4e5f6', name: 'E2E Project' }],
        page: 1,
        limit: 100,
        total: 1,
      },
    })
  }
  if (path === '/api/v1/upload' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req)).toString())
    if (body.base64Data) {
      return json(res, 200, {
        success: true,
        data: {
          uploadUrl: null,
          fileKey: `inline/${body.filename}`,
          publicUrl: `data:image/png;base64,${body.base64Data}`,
          fallback: true,
        },
      })
    }
    return json(res, 200, {
      success: true,
      data: {
        uploadUrl: `http://localhost:${PORT}/r2/put/${body.filename}`,
        fileKey: `uploads/e2e/${body.filename}`,
        publicUrl: `http://localhost:${PORT}/r2/${body.filename}`,
      },
    })
  }
  if (path.startsWith('/r2/put/') && req.method === 'PUT') {
    const bytes = await readBody(req)
    state.uploads[path.slice('/r2/put/'.length)] = bytes.length
    return json(res, 200, { ok: true })
  }
  if (path === '/api/v1/intake/submissions' && req.method === 'POST') {
    state.authHeaders.push(req.headers.authorization || '')
    if (state.failNextSubmit) {
      state.failNextSubmit = false
      return json(res, 503, {
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'injected failure' },
      })
    }
    const body = JSON.parse((await readBody(req)).toString())
    const sessionId = body.bundle?.session_id
    const duplicate = state.seenSessions.has(sessionId)
    state.seenSessions.add(sessionId)
    if (!duplicate) state.submissions.push(body)
    return json(res, duplicate ? 200 : 201, {
      success: true,
      data: {
        submissionId: `sub-${state.submissions.length}`,
        duplicate,
        enrichmentStatus: 'pending',
        bugs: [{ id: 'e2e-bug-000001', title: '[Client report] E2E' }],
      },
    })
  }
  return json(res, 404, { success: false, error: { message: `no stub for ${req.method} ${path}` } })
}

// --- server -------------------------------------------------------------------

createServer(async (req, res) => {
  try {
    const path = decodeURIComponent((req.url || '/').split('?')[0])

    if (path.startsWith('/api/') || path.startsWith('/r2/') || path.startsWith('/__e2e/')) {
      await handleApi(req, res, path)
      return
    }

    const safe = normalize(path).replace(/^(\.\.[/\\])+/, '')
    // SPA fallback: the spa.html fixture pushState's to /spa-view-a and
    // /spa-view-b (client-side routes with no backing file). Rewrite those paths
    // to spa.html so a real load/reload of a deep link resolves instead of 404ing.
    const rewritten = safe.startsWith('/spa-view') ? '/spa.html' : safe
    const file = join(ROOT, rewritten === '/' ? 'testpage.html' : rewritten)
    const body = await readFile(file)
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' })
    res.end(body)
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' })
    res.end('not found')
  }
}).listen(PORT, () => console.log(`fixtures + orbiter stub served on http://localhost:${PORT}`))
