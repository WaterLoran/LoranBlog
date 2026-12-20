#!/usr/bin/env node
/** Download approved doocs/md marketplace themes for deterministic local export. */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const THEME_DIR = join(ROOT, 'themes', 'doocs-community')
const API = 'https://md-api.doocs.org/marketplace/themes?sort=popular&page=1&pageSize=50'

function assertSafeCss(css, name) {
  if (typeof css !== 'string' || !css.trim()) throw new Error(`${name} 缺少 CSS`)
  if (Buffer.byteLength(css) > 200 * 1024) throw new Error(`${name} CSS 超过 200 KB`)
  if (/@import\b/i.test(css) || /url\s*\(\s*["']?https?:\/\//i.test(css)) throw new Error(`${name} 含有不允许的外部 CSS 引用`)
}

async function getJson(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`请求主题市场失败：${response.status}`)
  return response.json()
}

async function main() {
  const listing = await getJson(API)
  const approved = listing.items.filter(item => item.type === 'theme' && item.status === 'approved')
  const records = []
  await mkdir(THEME_DIR, { recursive: true })
  for (const summary of approved) {
    const item = await getJson(`https://md-api.doocs.org/marketplace/${summary.id}`)
    assertSafeCss(item.payload, item.name)
    await writeFile(join(THEME_DIR, `${item.slug}.css`), `${item.payload.trim()}\n`)
    records.push({ id: item.id, slug: item.slug, name: item.name, description: item.description, version: item.version, primaryColor: item.primaryColor, author: item.author?.login ?? null })
  }
  await writeFile(join(THEME_DIR, 'manifest.json'), `${JSON.stringify({ source: 'doocs/md marketplace', syncedAt: new Date().toISOString(), themes: records }, null, 2)}\n`)
  console.log(`已同步 ${records.length} 个 doocs/md 社区主题到 themes/doocs-community`)
}

main().catch(error => { console.error(`sync-doocs-themes: ${error.message}`); process.exitCode = 1 })
