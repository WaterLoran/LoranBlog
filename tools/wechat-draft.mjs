#!/usr/bin/env node
/** Create a WeChat Official Account draft from a completed richText build. */
import { readFile, stat, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PUBLIC_ROOT = join(ROOT, 'docs/.vuepress/public')

function fail(message) { throw new Error(message) }

function articleSlug(article) { return basename(article, '.md') }

async function credentials() {
  const appId = process.env.WECHAT_APP_ID
  let secret = process.env.WECHAT_APP_SECRET
  if (!secret && existsSync(join(ROOT, '.password'))) {
    const content = (await readFile(join(ROOT, '.password'), 'utf8')).trim()
    secret = content.match(/(?:WECHAT_APP_SECRET|APPSECRET)\s*[:=]\s*([^\s#]+)/i)?.[1] || content.split(/\s+/)[0]
  }
  if (!appId || !secret) fail('缺少 WECHAT_APP_ID 或 AppSecret（可放在根目录 .password）。')
  return { appId, secret }
}

async function accessToken() {
  const { appId, secret } = await credentials()
  const response = await fetch('https://api.weixin.qq.com/cgi-bin/stable_token', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ grant_type: 'client_credential', appid: appId, secret }),
  })
  const body = await response.json()
  if (!body.access_token) fail(`获取公众号 token 失败：${body.errmsg || body.errcode || 'unknown error'}`)
  return body.access_token
}

async function uploadCover(token, coverPath) {
  await stat(coverPath)
  const form = new FormData()
  form.append('media', new Blob([await readFile(coverPath)]), basename(coverPath))
  const response = await fetch(`https://api.weixin.qq.com/cgi-bin/material/add_material?access_token=${encodeURIComponent(token)}&type=image`, { method: 'POST', body: form })
  const body = await response.json()
  if (!body.media_id) fail(`上传封面失败：${body.errmsg || body.errcode || 'unknown error'}`)
  return body.media_id
}

async function main() {
  const articleArg = process.argv[2]
  if (!articleArg) fail('用法：node tools/wechat-draft.mjs <article.md>')
  const article = resolve(process.cwd(), articleArg)
  const markdown = await readFile(article, 'utf8')
  const title = markdown.match(/^#\s+(.+)$/m)?.[1]?.trim()
  if (!title) fail('文章缺少一级标题，无法创建草稿。')

  const outputDir = join(ROOT, 'richText', articleSlug(article))
  const draftCacheFile = join(ROOT, 'richText', '.cache', 'drafts', `${articleSlug(article)}.json`)
  const content = await readFile(join(outputDir, 'article.wechat.html'), 'utf8')
  const bannerWebp = join(PUBLIC_ROOT, 'images', articleSlug(article), 'banner.webp')
  const coverPath = join(ROOT, 'assets-src', relative(PUBLIC_ROOT, bannerWebp)).replace(/\.webp$/i, '.png')
  const draftFile = join(outputDir, 'wechat-draft.json')
  let existingDraft
  const priorDraftFile = existsSync(draftFile) ? draftFile : draftCacheFile
  if (existsSync(priorDraftFile)) existingDraft = JSON.parse(await readFile(priorDraftFile, 'utf8'))
  const token = await accessToken()
  const thumbMediaId = existingDraft?.coverMediaId || await uploadCover(token, coverPath)
  const articlePayload = { title, content, thumb_media_id: thumbMediaId, show_cover_pic: 0, need_open_comment: 0, only_fans_can_comment: 0 }
  const isUpdate = Boolean(existingDraft?.mediaId)
  const response = await fetch(`https://api.weixin.qq.com/cgi-bin/draft/${isUpdate ? 'update' : 'add'}?access_token=${encodeURIComponent(token)}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(isUpdate ? { media_id: existingDraft.mediaId, index: 0, articles: articlePayload } : { articles: [articlePayload] }),
  })
  const body = await response.json()
  const mediaId = isUpdate ? existingDraft.mediaId : body.media_id
  if (!mediaId || (isUpdate && body.errcode && body.errcode !== 0)) fail(`${isUpdate ? '更新' : '创建'}公众号草稿失败：${body.errmsg || body.errcode || 'unknown error'}`)
  const record = `${JSON.stringify({ title, mediaId, coverMediaId: thumbMediaId, updatedAt: new Date().toISOString() }, null, 2)}\n`
  await mkdir(dirname(draftCacheFile), { recursive: true })
  await Promise.all([writeFile(draftFile, record), writeFile(draftCacheFile, record)])
  console.log(`公众号草稿已${isUpdate ? '更新' : '创建'}：${title}（${mediaId}）`)
}

main().catch(error => { console.error(`wechat-draft: ${error.message}`); process.exitCode = 1 })
