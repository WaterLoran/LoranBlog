#!/usr/bin/env node
/**
 * Build an illustrated Markdown article into a WeChat-ready rich-text artifact.
 *
 * The source Markdown is never changed. Image URLs are rewritten only in memory,
 * then rendered by the pinned doocs/md runtime and written beneath richText/.
 */
import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { readFile, writeFile, mkdir, rm, rename, stat, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, dirname, extname, join, normalize, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const RICH_TEXT_ROOT = join(ROOT, 'richText')
const PUBLIC_ROOT = join(ROOT, 'docs/.vuepress/public')
const COMMUNITY_THEME_ROOT = join(ROOT, 'themes', 'doocs-community')
const CACHE_FILE = join(RICH_TEXT_ROOT, '.cache', 'images.json')
const DOOCS_COMMIT = '7622b816dbe8019ca2c8fc3d90c33a4aa8589836'

function usage() {
  console.log(`Usage:\n  pnpm richtext check <article.md>\n  pnpm richtext build <article.md> [--dry-run] [--no-upload] [--image-base-url URL] [--theme grace|simple|default|<community-slug>]\n  pnpm richtext open <article.md>`) 
}

function fail(message) { throw new Error(message) }

function parseArgs(argv) {
  const [command, article, ...rest] = argv
  const options = { dryRun: false, noUpload: false, imageBaseUrl: process.env.RICH_TEXT_IMAGE_BASE_URL, theme: 'grace' }
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--dry-run') options.dryRun = true
    else if (rest[i] === '--no-upload') options.noUpload = true
    else if (rest[i] === '--image-base-url') options.imageBaseUrl = rest[++i]
    else if (rest[i] === '--theme') options.theme = rest[++i]
    else fail(`未知选项：${rest[i]}`)
  }
  if (!['check', 'build', 'open'].includes(command) || !article) {
    usage(); process.exitCode = 1; return null
  }
  if (!/^(simple|default|grace|[a-z0-9][a-z0-9-]{0,46})$/.test(options.theme)) fail(`不支持的主题名称：${options.theme}`)
  return { command, article: resolve(ROOT, article), options }
}

async function resolveTheme(options) {
  if (['simple', 'default', 'grace'].includes(options.theme)) return options
  const manifestFile = join(COMMUNITY_THEME_ROOT, 'manifest.json')
  if (!existsSync(manifestFile)) fail(`未同步社区主题。请先执行：node tools/sync-doocs-community-themes.mjs`)
  const manifest = JSON.parse(await readFile(manifestFile, 'utf8'))
  const community = manifest.themes?.find(item => item.slug === options.theme)
  const cssFile = join(COMMUNITY_THEME_ROOT, `${options.theme}.css`)
  if (!community || !existsSync(cssFile)) fail(`找不到社区主题：${options.theme}`)
  return { ...options, themeCss: await readFile(cssFile, 'utf8'), primaryColor: community.primaryColor || '#3F5F8F' }
}

function titleFrom(markdown, article) {
  return markdown.match(/^#\s+(.+)$/m)?.[1]?.trim() || basename(article, extname(article))
}

function slugFrom(article) { return basename(article, extname(article)).replace(/[\\/:*?"<>|]/g, '-') }

function extractImageReferences(markdown) {
  const refs = []
  const markdownImage = /!\[([^\]]*)\]\(([^\s)]+)(?:\s+['"][^'"]*['"])?\)/g
  const htmlImage = /<img\b[^>]*?\bsrc\s*=\s*(["'])(.*?)\1[^>]*>/gi
  for (const match of markdown.matchAll(markdownImage)) refs.push({ ref: match[2], syntax: 'markdown' })
  for (const match of markdown.matchAll(htmlImage)) refs.push({ ref: match[2], syntax: 'html' })
  return [...new Map(refs.map(item => [item.ref, item])).values()]
}

function isRemote(ref) { return /^https?:\/\//i.test(ref) }

function resolveAsset(ref, article) {
  if (isRemote(ref)) return { ref, remote: true }
  if (/^(?:data:|#)/i.test(ref)) return { ref, unsupported: true }
  const decoded = decodeURI(ref.split(/[?#]/, 1)[0])
  const diskPath = decoded.startsWith('/images/')
    ? join(PUBLIC_ROOT, decoded.slice(1))
    : resolve(dirname(article), decoded)
  const normalized = normalize(diskPath)
  if (!normalized.startsWith(normalize(ROOT) + '/')) fail(`图片路径越出仓库：${ref}`)
  return { ref, diskPath: normalized, remote: false }
}

async function sha256(path) { return createHash('sha256').update(await readFile(path)).digest('hex') }

async function loadCache() {
  try { return JSON.parse(await readFile(CACHE_FILE, 'utf8')) } catch { return { version: 1, images: {} } }
}

async function saveCache(cache) {
  await mkdir(dirname(CACHE_FILE), { recursive: true })
  await writeFile(CACHE_FILE, `${JSON.stringify(cache, null, 2)}\n`)
}

function mappedUrl(base, ref) {
  return `${base.replace(/\/$/, '')}/${ref.replace(/^\//, '').split('/').map(encodeURIComponent).join('/')}`
}

async function loadWechatCredentials() {
  const appId = process.env.WECHAT_APP_ID
  let secret = process.env.WECHAT_APP_SECRET
  if (!secret && existsSync(join(ROOT, '.password'))) {
    const content = (await readFile(join(ROOT, '.password'), 'utf8')).trim()
    // Both a raw AppSecret and KEY=VALUE format are supported. Never print it.
    secret = content.match(/(?:WECHAT_APP_SECRET|APPSECRET)\s*[:=]\s*([^\s#]+)/i)?.[1] || content.split(/\s+/)[0]
  }
  if (!appId || !secret) fail('本地图片需要 WECHAT_APP_ID / WECHAT_APP_SECRET，或传入 --image-base-url。')
  return { appId, secret }
}

async function wechatUpload(asset) {
  const { appId, secret } = await loadWechatCredentials()
  const tokenResponse = await fetch('https://api.weixin.qq.com/cgi-bin/stable_token', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ grant_type: 'client_credential', appid: appId, secret }),
  })
  const token = await tokenResponse.json()
  if (!token.access_token) fail(`获取公众号 token 失败：${token.errmsg || token.errcode || 'unknown error'}`)
  // The WeChat content-image API accepts common raster formats but rejects WebP.
  // Keep WebP for the site while preferentially uploading the matching source PNG.
  let uploadPath = asset.diskPath
  if (extname(uploadPath).toLowerCase() === '.webp') {
    const sourcePng = join(ROOT, 'assets-src', relative(PUBLIC_ROOT, uploadPath)).replace(/\.webp$/i, '.png')
    if (existsSync(sourcePng)) uploadPath = sourcePng
  }
  const bytes = await readFile(uploadPath)
  const form = new FormData()
  form.append('media', new Blob([bytes]), basename(uploadPath))
  const response = await fetch(`https://api.weixin.qq.com/cgi-bin/media/uploadimg?access_token=${encodeURIComponent(token.access_token)}`, { method: 'POST', body: form })
  const body = await response.json()
  if (!body.url) fail(`上传图片失败：${asset.ref}（${body.errmsg || body.errcode || 'unknown error'}）`)
  return { url: body.url, mediaId: body.media_id }
}

async function rewriteImages(markdown, article, options) {
  const refs = extractImageReferences(markdown)
  const cache = await loadCache()
  const replacements = new Map()
  const manifestAssets = []
  const errors = []
  for (const item of refs) {
    const asset = resolveAsset(item.ref, article)
    if (asset.unsupported) { errors.push(`不支持的图片引用：${item.ref}`); continue }
    if (asset.remote) { replacements.set(item.ref, item.ref); manifestAssets.push({ originalRef: item.ref, uploadedUrl: item.ref, remote: true }); continue }
    try { await stat(asset.diskPath) } catch { errors.push(`找不到图片：${item.ref} → ${asset.diskPath}`); continue }
    const digest = await sha256(asset.diskPath)
    if (options.validateOnly) {
      manifestAssets.push({ originalRef: item.ref, localPath: relative(ROOT, asset.diskPath), sha256: digest, strategy: 'local-check' })
      continue
    }
    let uploadedUrl; let mediaId; let strategy
    if (options.imageBaseUrl) { uploadedUrl = mappedUrl(options.imageBaseUrl, item.ref); strategy = 'base-url' }
    else if (cache.images[digest]?.url) ({ url: uploadedUrl, mediaId } = cache.images[digest], strategy = 'cache')
    else if (options.noUpload) errors.push(`图片尚未转存：${item.ref}`)
    else if (options.dryRun) { uploadedUrl = `https://pending-upload.invalid/${digest}`; strategy = 'dry-run' }
    else ({ url: uploadedUrl, mediaId } = await wechatUpload(asset), strategy = 'wechat')
    if (!uploadedUrl) continue
    replacements.set(item.ref, uploadedUrl)
    manifestAssets.push({ originalRef: item.ref, localPath: relative(ROOT, asset.diskPath), sha256: digest, uploadedUrl, mediaId, strategy })
    if (!options.dryRun && strategy === 'wechat') cache.images[digest] = { url: uploadedUrl, mediaId, uploadedAt: new Date().toISOString() }
  }
  if (errors.length) fail(`图片检查失败：\n- ${errors.join('\n- ')}`)
  if (!options.dryRun) await saveCache(cache)
  const rewritten = markdown
    .replace(/!\[([^\]]*)\]\(([^\s)]+)(\s+['"][^'"]*['"])?\)/g, (all, alt, ref, suffix = '') => replacements.has(ref) ? `![${alt}](${replacements.get(ref)}${suffix})` : all)
    .replace(/(<img\b[^>]*?\bsrc\s*=\s*["'])(.*?)(["'])/gi, (all, before, ref, after) => replacements.has(ref) ? `${before}${replacements.get(ref)}${after}` : all)
  return { rewritten, manifestAssets, references: refs }
}

function findDoocsHome() {
  const candidates = [process.env.DOOCS_MD_HOME, join(ROOT, 'vendor/doocs-md'), join(process.env.HOME || '', '.graphify/repos/doocs/md')].filter(Boolean)
  return candidates.find(candidate => existsSync(join(candidate, 'packages/mcp-server/src/render-article.ts')))
}

async function renderWithDoocs(markdown, options) {
  const doocsHome = findDoocsHome()
  if (!doocsHome) fail('未找到 doocs/md 运行时。请设置 DOOCS_MD_HOME，或将固定提交的上游仓库放到 vendor/doocs-md。')
  if (!existsSync(join(doocsHome, 'node_modules'))) fail(`doocs/md 依赖未安装：${doocsHome}\n请执行：pnpm --dir "${doocsHome}" install --frozen-lockfile`)
  const runner = join(ROOT, 'tools/richtext-doocs-runner.mts')
  const pnpmStore = join(doocsHome, 'node_modules/.pnpm')
  const tsxFolder = (await readdir(pnpmStore)).find(name => name.startsWith('tsx@'))
  if (!tsxFolder) fail(`doocs/md 缺少 tsx 运行时：${doocsHome}\n请执行：pnpm --dir "${doocsHome}" install --frozen-lockfile`)
  const tsxCli = join(pnpmStore, tsxFolder, 'node_modules/tsx/dist/cli.mjs')
  const child = spawn(process.execPath, [tsxCli, runner, doocsHome], { cwd: doocsHome, stdio: ['pipe', 'pipe', 'pipe'] })
  const stdout = []; const stderr = []
  child.stdout.on('data', data => stdout.push(data)); child.stderr.on('data', data => stderr.push(data))
  child.stdin.end(JSON.stringify({ markdown, theme: options.theme, themeCss: options.themeCss, primaryColor: options.primaryColor }))
  const code = await new Promise(resolveChild => child.on('close', resolveChild))
  if (code !== 0) fail(`doocs/md 渲染失败：${Buffer.concat(stderr).toString().trim()}`)
  try { return JSON.parse(Buffer.concat(stdout).toString()) } catch { fail(`doocs/md 返回了无效结果：${Buffer.concat(stderr).toString().trim()}`) }
}

function escapeHtml(value) { return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]) }

function previewPage(title, html) {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>${escapeHtml(title)} · 公众号富文本</title><style>body{max-width:760px;margin:32px auto;padding:0 16px;font-family:system-ui,sans-serif}.toolbar{position:sticky;top:0;padding:12px;background:#fff;border-bottom:1px solid #eee;display:flex;gap:12px}button{border:0;border-radius:6px;background:#3F5F8F;color:#fff;padding:8px 14px;cursor:pointer}#status{color:#666;font-size:14px}</style><body><div class="toolbar"><button id="copy">复制到公众号</button><span id="status">复制后直接粘贴到公众号编辑器</span></div><main id="article">${html}</main><script>document.getElementById('copy').onclick=async()=>{const h=document.getElementById('article').innerHTML;const t=document.getElementById('article').innerText;try{await navigator.clipboard.write([new ClipboardItem({'text/html':new Blob([h],{type:'text/html'}),'text/plain':new Blob([t],{type:'text/plain'})});document.getElementById('status').textContent='已复制富文本';}catch(e){document.getElementById('status').textContent='复制失败：请通过 richtext open 打开本页';}};</script></body></html>`
}

async function writeArtifacts(article, source, render, assets, options) {
  const slug = slugFrom(article)
  const output = join(RICH_TEXT_ROOT, slug)
  const temp = join(RICH_TEXT_ROOT, `.tmp-${slug}-${process.pid}`)
  await rm(temp, { recursive: true, force: true }); await mkdir(temp, { recursive: true })
  const manifest = { schemaVersion: 1, source: relative(ROOT, article), sourceSha256: createHash('sha256').update(source).digest('hex'), builtAt: new Date().toISOString(), doocs: { commit: DOOCS_COMMIT, theme: options.theme }, assets, outputs: { preview: 'article.html', wechatHtml: 'article.wechat.html', rewrittenMarkdown: 'source.rewritten.md' } }
  await Promise.all([
    writeFile(join(temp, 'article.wechat.html'), render.html),
    writeFile(join(temp, 'source.rewritten.md'), source),
    writeFile(join(temp, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`),
    writeFile(join(temp, 'article.html'), previewPage(titleFrom(source, article), render.html)),
  ])
  await mkdir(RICH_TEXT_ROOT, { recursive: true })
  await rm(output, { recursive: true, force: true })
  await rename(temp, output)
  return output
}

function openPreview(article) {
  const file = join(RICH_TEXT_ROOT, slugFrom(article), 'article.html')
  if (!existsSync(file)) fail(`找不到成品：${relative(ROOT, file)}。请先执行 richtext build。`)
  const server = createServer(async (req, res) => {
    const requested = req.url === '/' ? file : resolve(dirname(file), `.${req.url}`)
    if (!requested.startsWith(dirname(file))) { res.writeHead(403); res.end(); return }
    try { res.setHeader('content-type', requested.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8'); res.end(await readFile(requested)) } catch { res.writeHead(404); res.end('Not found') }
  })
  server.listen(0, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${server.address().port}/`
    console.log(`富文本预览：${url}\n按 Ctrl+C 关闭本地服务。`)
    if (process.platform === 'darwin') spawn('open', [url], { detached: true, stdio: 'ignore' }).unref()
  })
}

async function main() {
  const args = parseArgs(process.argv.slice(2)); if (!args) return
  if (!existsSync(args.article)) fail(`找不到文章：${relative(ROOT, args.article)}`)
  if (args.command === 'open') return openPreview(args.article)
  const options = await resolveTheme(args.options)
  const markdown = await readFile(args.article, 'utf8')
  const result = await rewriteImages(markdown, args.article, { ...options, validateOnly: args.command === 'check' })
  if (args.command === 'check' || args.options.dryRun) { console.log(`图片检查通过：${result.references.length} 个引用`); result.manifestAssets.forEach(asset => console.log(`- ${asset.originalRef} → ${asset.uploadedUrl || asset.localPath}`)); return }
  const rendered = await renderWithDoocs(result.rewritten, options)
  const output = await writeArtifacts(args.article, result.rewritten, rendered, result.manifestAssets, options)
  console.log(`构建完成：${relative(ROOT, output)}`)
}

main().catch(error => { console.error(`richtext: ${error.message}`); process.exitCode = 1 })
