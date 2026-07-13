// Zero-dependency static file server for the E2E fixtures dir. Playwright's
// webServer boots this on :8788 (see playwright.config.ts). No new deps.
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

createServer(async (req, res) => {
  try {
    const path = decodeURIComponent((req.url || '/').split('?')[0])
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
}).listen(PORT, () => console.log(`fixtures served on http://localhost:${PORT}`))
