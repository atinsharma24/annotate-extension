// src/options/main.ts
// Options page wiring: textareas (one hostname per line) ↔ EnvConfig storage.
import { loadEnvConfig, saveEnvConfig } from '../shared/options'

const stagingEl = document.getElementById('staging') as HTMLTextAreaElement
const productionEl = document.getElementById('production') as HTMLTextAreaElement
const saveEl = document.getElementById('save') as HTMLButtonElement
const statusEl = document.getElementById('status') as HTMLSpanElement

function toLines(list: string[]): string {
  return list.join('\n')
}

function fromLines(text: string): string[] {
  return text.split('\n').map((l) => l.trim()).filter(Boolean)
}

async function init(): Promise<void> {
  const cfg = await loadEnvConfig()
  stagingEl.value = toLines(cfg.staging)
  productionEl.value = toLines(cfg.production)
}

saveEl.addEventListener('click', () => {
  void (async () => {
    await saveEnvConfig({
      staging: fromLines(stagingEl.value),
      production: fromLines(productionEl.value),
    })
    statusEl.hidden = false
    setTimeout(() => {
      statusEl.hidden = true
    }, 1500)
  })()
})

void init()
