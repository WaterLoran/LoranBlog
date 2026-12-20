/** doocs/md render adapter. Runs with `pnpm exec tsx` from the pinned doocs checkout. */
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const doocsHome = process.argv[2]
if (!doocsHome) throw new Error('missing doocs/md home')
const requireFromCore = createRequire(path.join(doocsHome, 'packages/core/package.json'))
const requireFromWeb = createRequire(path.join(doocsHome, 'apps/web/package.json'))
const { JSDOM } = requireFromCore('jsdom')
const juiceModule = requireFromWeb('juice')
const juice = juiceModule.default || juiceModule
const execFileAsync = promisify(execFile)
const { initRenderer } = await import(pathToFileURL(path.join(doocsHome, 'packages/core/src/renderer/index.ts')).href)
const { renderMarkdown, postProcessHtml } = await import(pathToFileURL(path.join(doocsHome, 'packages/core/src/utils/index.ts')).href)
const { processCSS } = await import(pathToFileURL(path.join(doocsHome, 'packages/core/src/theme/cssProcessor.ts')).href)
const { generateCSSVariables, generateHeadingStyles } = await import(pathToFileURL(path.join(doocsHome, 'packages/core/src/theme/cssVariables.ts')).href)
const input = await new Promise<string>((resolve, reject) => { let body = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', chunk => body += chunk); process.stdin.on('end', () => resolve(body)); process.stdin.on('error', reject) })
const { markdown: sourceMarkdown, theme, themeCss, primaryColor } = JSON.parse(input)

/**
 * WeChat auto-linkifies bare URLs after pasting HTML. Long source links can be
 * split into an empty anchor plus plain text, which leaves large blank blocks
 * inside list items. Convert standalone source-list URLs to explicit Markdown
 * links before rendering, while leaving code fences untouched.
 */
function normalizeSourceLinks(markdown: string): string {
  let fence: string | null = null
  return markdown.split(/\r?\n/).map((line) => {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/)
    if (fenceMatch) {
      const marker = fenceMatch[1][0]
      if (!fence) fence = marker
      else if (fence === marker) fence = null
      return line
    }
    if (fence) return line

    const match = line.match(/^(\s*[-*+]\s+)(https?:\/\/\S+)\s*$/)
    if (!match) return line
    const [, prefix, rawUrl] = match
    try {
      // Keep the complete URL visible as well as clickable. A domain-only
      // label hides the exact article, version, or document path cited by the
      // source material.
      new URL(rawUrl)
      return `${prefix}[${rawUrl}](<${rawUrl}>)`
    }
    catch {
      return line
    }
  }).join(`\n`)
}

const markdown = normalizeSourceLinks(sourceMarkdown)

async function renderMermaidInChrome(blocks: string[]) {
  if (blocks.length === 0) return []
  const chrome = process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome'
  const mermaidBundle = pathToFileURL(path.join(doocsHome, 'packages/core/node_modules/mermaid/dist/mermaid.min.js')).href
  const tempDir = await mkdtemp(path.join(tmpdir(), 'doocs-mermaid-'))
  const page = path.join(tempDir, 'render.html')
  const source = JSON.stringify(blocks)
  const html = `<!doctype html><meta charset="utf-8"><body><script src=${JSON.stringify(mermaidBundle)}></script><script>const blocks=${source}; window.__mermaidDone=false;(async()=>{mermaid.initialize({startOnLoad:false,theme:'base'});for(let i=0;i<blocks.length;i++){const r=await mermaid.render('richtext-mermaid-'+i,blocks[i]);const d=document.createElement('div');d.dataset.index=i;d.innerHTML=r.svg;document.body.append(d)}window.__mermaidDone=true})();setInterval(()=>{document.title=window.__mermaidDone?'done':'rendering'},50)</script></body>`
  try {
    await writeFile(page, html)
    const { stdout } = await execFileAsync(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--allow-file-access-from-files', '--virtual-time-budget=5000', '--dump-dom', pathToFileURL(page).href], { maxBuffer: 10 * 1024 * 1024 })
    const parsed = new JSDOM(stdout).window.document
    const results = blocks.map((_, index) => parsed.querySelector(`[data-index="${index}"]`)?.innerHTML || '')
    if (results.some(svg => !svg)) throw new Error(`Chrome Mermaid 输出为空：${stdout.slice(0, 500)}`)
    return results
  }
  finally { await rm(tempDir, { recursive: true, force: true }) }
}

const renderer = initRenderer({ isMacCodeBlock: false, isShowLineNumber: false, citeStatus: false, countStatus: false, themeMode: 'light', legend: 'default' })
let { html: baseHtml, readingTime } = renderMarkdown(markdown, renderer)
let processedHtml = postProcessHtml(baseHtml, readingTime, renderer)
if (processedHtml.includes('mermaid-diagram')) {
  const blocks = [...markdown.matchAll(/```mermaid\r?\n([\s\S]*?)\r?\n```/g)].map(match => match[1].trim())
  const svgs = await renderMermaidInChrome(blocks)
  const diagramDom = new JSDOM(`<div id="root">${processedHtml}</div>`).window.document
  const targets = [...diagramDom.querySelectorAll('[data-md-diagram-state="loading"]')]
  if (targets.length !== svgs.length || svgs.some(svg => !svg)) throw new Error('Mermaid 浏览器渲染失败')
  targets.forEach((target, index) => { target.innerHTML = svgs[index]; target.setAttribute('data-md-diagram-state', 'ready') })
  // Mermaid embeds CSS that Juice cannot parse reliably. Its SVG also carries
  // presentation attributes, so drop the embedded sheet before page CSS is
  // inlined; this matches the exporter’s SVG-sanitisation intent.
  diagramDom.querySelectorAll('svg style').forEach(style => style.remove())
  processedHtml = diagramDom.getElementById('root')!.innerHTML
}
// A restrained indigo palette complements the site's dark-blue technical art
// while preserving the layout rules of doocs/md's "grace" theme.
const accent = /^#[0-9a-f]{6}$/i.test(primaryColor || '') ? primaryColor : '#3F5F8F'
// doocs/md expects a unitless multiplier here. Supplying a length (for example
// `16px`) makes its `calc(<length> * var(--md-block-spacing))` margins invalid
// after CSS inlining, so WeChat drops the spacing declarations altogether.
const cssConfig = { primaryColor: accent, fontFamily: 'system-ui, -apple-system, sans-serif', fontSize: '16px', lineHeight: '1.75', blockSpacing: '1', linkColor: accent, blockquoteBackground: '#F3F6FA', isUseIndent: false, isUseJustify: false }
const themeName = ['simple', 'default', 'grace'].includes(theme) ? theme : 'simple'
const themeDir = path.join(doocsHome, 'packages/shared/src/configs/theme-css')
// doocs/md treats "grace" and "simple" as refinements of the classic theme.
// Keep the same base + default + refinement layering in exported HTML.
const cssFiles = themeCss
  ? ['base.css', 'default.css']
  : themeName === 'default' ? ['base.css', 'default.css'] : ['base.css', 'default.css', `${themeName}.css`]
const cssParts = await Promise.all(cssFiles.map(file => readFile(path.join(themeDir, file), 'utf8')))
const tocCss = `
.markdown-toc {
  margin: calc(1.5em * var(--md-block-spacing)) 8px;
  padding: 0.9em 1em;
  border-left: 3px solid var(--md-primary-color);
  border-radius: 6px;
  background: var(--md-blockquote-background);
}
.markdown-toc .toc-ul { margin: 0; padding-left: 1.15em; }
.markdown-toc .toc-li { margin: 0.35em 0; line-height: 1.6; }
.markdown-toc a { color: var(--md-primary-color); text-decoration: none; }
`
const css = processCSS([generateCSSVariables(cssConfig), ...cssParts, themeCss || '', tocCss, generateHeadingStyles(cssConfig)].join('\n\n'))
const inlined = juice(`<style>${css}</style>${processedHtml}`, { inlinePseudoElements: true, preserveImportant: true, resolveCSSVariables: false })
const output = new JSDOM(`<div id="output">${inlined}</div>`).window.document
const root = output.getElementById('output')!
root.querySelectorAll('style').forEach(style => style.remove())
// Keep source URLs as ordinary, non-clickable text. Split the ASCII protocol
// across adjacent spans: it copies as the original `https://...`, but WeChat
// does not auto-link text that crosses the element boundary.
root.querySelectorAll('li, p').forEach((item) => {
  const text = (item.textContent || '').trim()
  const prefix = item.tagName === `LI` ? `• ` : `来源：`
  const raw = item.tagName === `LI`
    ? text.replace(/^•\s*/, ``)
    : text.startsWith(prefix) ? text.slice(prefix.length) : ``
  if (!/^https?:\/\/\S+$/.test(raw)) return
  const existingStyle = item.getAttribute(`style`) || ``
  item.setAttribute(`style`, `${existingStyle};text-align:left !important;letter-spacing:0 !important;word-break:break-all;white-space:normal;`)
  const sourceText = output.createElement(`span`)
  sourceText.setAttribute(`style`, `letter-spacing:0 !important;word-break:break-all;white-space:normal;`)
  const protocol = output.createElement(`span`)
  const remainder = output.createElement(`span`)
  protocol.textContent = raw.slice(0, raw.indexOf(`://`) + 1)
  remainder.textContent = raw.slice(raw.indexOf(`://`) + 1)
  sourceText.append(protocol, remainder)
  item.replaceChildren(output.createTextNode(prefix), sourceText)
})
root.querySelectorAll('img[width]').forEach(image => { image.setAttribute('style', `${image.getAttribute('style') || ''};width:${image.getAttribute('width')}px`); image.removeAttribute('width') })
root.querySelectorAll('a[href^="#"]').forEach(link => link.removeAttribute('href'))
for (const position of ['afterbegin', 'beforeend'] as const) root.insertAdjacentHTML(position, '<p style="font-size:0;line-height:0;margin:0">&nbsp;</p>')
process.stdout.write(JSON.stringify({ html: root.innerHTML, plainText: root.textContent || '' }))
