# doocs/md 公众号富文本构建器技术方案

> 状态：待实施  
> 目标：将已配图的博客 Markdown 一次构建为可直接粘贴到微信公众号编辑器的富文本成品，并写入仓库根目录 `richText/`。

## 1. 结论

采用“**复用渲染器 + 抽取公众号导出层**”方案。

不自动操控 `md.doocs.org` 的页面，也不自行重写 Markdown 排版规则。我们固定 doocs/md 的版本，复用它的 `@md/core` 渲染器，并把 Web 端已经验证过的“复制到微信公众号”处理抽成一个可由脚本调用的导出模块。LoranBlog 只补齐两件 doocs/md 不知道的事：把博客图片路径解析到本地文件，以及把这些图片转存为公众号可访问的 URL。

这样 Markdown 始终是唯一正文源；文章配图后，只需执行一次构建命令，得到可审计、可重复生成、可一键复制的公众号成品。

## 2. 要解决的问题

当前博客配图工作流会把图片写入 `docs/.vuepress/public/images/<slug>/`，文章中使用 `/images/...` 引用。`tools/illustrate.py` 产生了两种历史格式：

- Markdown 图片：`![说明](/images/<slug>/banner.webp)`；
- HTML 图片：`<img src="/images/<slug>/section-01.webp" ... />`。

doocs/md 能把 Markdown 排版为公众号样式，但其网页版需要人工导入本地图片、选择图床并复制。其 MCP 渲染能力也只输出“主题 CSS + HTML”，尚未完成公众号复制阶段的 CSS 内联、SVG、公式和图片兼容处理。

目标体验如下：

```bash
# 检查图片引用和渲染前置条件，不上传、不写成品
pnpm richtext check "docs/体系思维/示例文章.md"

# 上传新图、渲染并写入 richText/
pnpm richtext build "docs/体系思维/示例文章.md"

# 在本地服务中打开可复制的成品页
pnpm richtext open "docs/体系思维/示例文章.md"
```

发布时，用户只打开成品页，点击“复制到公众号”，再粘贴到公众号编辑器；不需要逐张插图。

## 3. 设计边界

### 做什么

- 兼容 Markdown 图片与 HTML `<img>`；
- 将 `/images/...` 和相对图片路径解析为本地资源；
- 上传或复用远程图片 URL；
- 使用 doocs/md 的同一套主题、Markdown 扩展和公众号兼容规则；
- 生成富文本 HTML、可复制预览页和构建清单；
- 通过 SHA-256 缓存实现幂等构建。

### 不做什么

- 不修改原始 Markdown 中的图片 URL；
- 不驱动线上编辑器的按钮、弹窗或 DOM；
- 不在第一期直接调用公众号草稿箱 API；
- 不提交 `AppSecret`、access token 或远程图片签名到仓库。

## 4. 为什么是这条路线

doocs/md 的职责已经分层：`@md/core` 将 Markdown 渲染为预览 HTML；Web 端在复制到微信公众号时才执行 `juice` CSS 内联、清理不兼容 CSS、处理 SVG/KaTeX 和图片。架构文档明确标注了该数据流；`processClipboardContent` 是当前公众号导出的关键入口。[doocs/md 架构](https://github.com/doocs/md/blob/main/docs/architecture.md)；[剪贴板导出实现](https://github.com/doocs/md/blob/main/apps/web/src/services/export/clipboard.ts)

因此有两个明确取舍：

| 方案 | 结果 | 决策 |
|---|---|---|
| 仅调用 `render_markdown` / MCP | 得到带 `<style>` 的预览 HTML，未完成公众号兼容处理 | 不作为最终导出 |
| 自动化点击 md.doocs.org | 上手快，但依赖 UI 和登录态，升级后容易失效 | 不采用 |
| 自研 Markdown → 公众号 HTML | 可控，但需长期追赶 doocs/md 的主题与兼容细节 | 不采用 |
| 复用渲染器 + 抽取导出层 | 结果与 doocs/md 一致，自动化接口由我们控制 | **采用** |

## 5. 总体架构

```mermaid
flowchart LR
    A[Markdown 正文] --> B[文章加载器]
    B --> C[图片引用提取器]
    C --> D[资源解析器\n/images → 本地文件]
    D --> E[图片上传器\n公众号素材库/自有图床]
    E --> F[内存中的图片 URL 重写]
    F --> G[doocs 渲染器\n@md/core]
    G --> H[公众号导出层\nCSS 内联、SVG/公式处理]
    H --> I[产物写入器]
    I --> J[richText/<slug>/]
    J --> K[本地复制页 → 公众号编辑器]
```

**核心原则：** 图片只在构建过程的内存副本中重写。原 Markdown 仍引用博客站点的 `/images/...`，因此博客发布与公众号发布互不污染。

## 6. doocs/md 的复用与抽取方式

### 6.1 固定上游版本

在仓库中将 doocs/md 作为受控依赖保存，建议使用 Git submodule 或 `vendor/doocs-md` 的固定提交；首次锁定本次调研对应的提交 `7622b816dbe8019ca2c8fc3d90c33a4aa8589836`，后续升级走显式 PR 和回归样例。

这样既不依赖线上服务，也不会因为 `main` 分支变化导致历史文章的排版漂移。

### 6.2 复用渲染器

新增本地包 `packages/richtext-doocs-adapter`，直接调用：

- `@md/core/renderer`：初始化 Markdown 渲染器；
- `@md/core/utils`：`renderMarkdown`、`postProcessHtml`；
- `@md/core/theme/*`：主题 CSS、变量和标题样式处理。

输入为“图片 URL 已替换”的 Markdown 和一份确定的样式配置；输出为预览 HTML、合并后的 CSS、文章标题与阅读时间。渲染选项与 doocs/md MCP 的 `buildRenderedOutput` 对齐，但不把 MCP 的 HTML 当最终成品。[MCP 渲染实现](https://github.com/doocs/md/blob/main/packages/mcp-server/src/render-article.ts)

### 6.3 抽取公众号导出层

目前 `apps/web/src/services/export/clipboard.ts` 直接读取 Pinia store 和浏览器 `document`。将其拆为两层：

```text
apps/web/src/services/export/
  clipboard.ts                 # 现有 UI 入口：读取 store、等待预览
packages/wechat-export/
  src/export-fragment.ts       # 新增纯导出核心
  src/clipboard-dom.ts         # 从 Web 服务迁入的 DOM 变换
  src/wechat-svg.ts            # SVG / KaTeX 兼容处理
  src/types.ts
```

新核心的接口如下：

```ts
export interface WechatExportInput {
  root: HTMLElement
  css: string
  primaryColor: string
  fontFamily: string
  fontSize: string
}

export interface WechatExportResult {
  html: string
  plainText: string
  hasPendingAsyncContent: boolean
}

export async function exportWechatFragment(
  input: WechatExportInput,
): Promise<WechatExportResult>
```

该函数保留当前导出顺序：补充样式 → CSS 预清洗 → `juice` 内联 → HTML 结构修正 → 图片、SVG、公式处理 → 前后空节点。`apps/web` 继续用它服务现有“复制”按钮；富文本构建器也调用同一函数。这样不会形成两套兼容逻辑。

### 6.4 运行环境

Mermaid、公式等能力依赖浏览器 DOM 和异步资源。第一期使用一个**受控的本地 Chromium 渲染运行器**：它加载我们维护的极简导出页面，只接收 JSON 输入并返回导出结果。

这不是 UI 自动化：

- 不点击编辑器、不依赖页面选择器；
- 页面只暴露 `renderAndExport(input)` 接口；
- 渲染器与导出器均来自固定版本的 doocs/md；
- CLI 通过 Playwright 调用本地页面函数并取得 HTML。

这能最大程度保持 Mermaid、SVG、字体和浏览器 DOM 行为与 doocs/md 一致。后续若 `packages/wechat-export` 在 JSDOM 中的回归覆盖充分，可将纯文本/无图表文章切换至 Node 运行时；浏览器运行器仍作为复杂图表的标准兜底。

## 7. LoranBlog 适配层

### 7.1 模块划分

```text
tools/richtext/
  cli.mjs                       # richtext check/build/open
  article-loader.mjs            # 读 Markdown、标题和 front matter
  image-reference-parser.mjs    # Markdown 图片 + HTML img
  asset-resolver.mjs            # /images 与相对路径 → 绝对本地路径
  image-uploader.mjs            # 图床策略与 SHA-256 去重
  markdown-rewriter.mjs         # 内存重写为远程 URL
  doocs-runner.mjs              # 调用受控渲染页面
  artifact-writer.mjs           # 原子写入 richText 产物
  preview-server.mjs            # 提供复制页的 localhost 服务
packages/wechat-export/         # 从 doocs/md 抽出的可复用导出核心
vendor/doocs-md/                # 固定上游版本（或对应 submodule）
```

### 7.2 图片引用识别与路径规则

解析器必须同时识别：

```md
![头图](/images/文章/banner.webp)
<img src="/images/文章/section-01.webp" loading="lazy" />
![相对图](./assets/diagram.png)
```

映射规则：

| 引用类型 | 构建时定位方式 |
|---|---|
| `/images/x.webp` | `docs/.vuepress/public/images/x.webp` |
| `./x.webp`、`../x.webp` | 相对当前 Markdown 所在目录 |
| `https://...` | 保留，不上传；可选做可访问性检查 |
| `data:` | 首期拒绝并给出明确报错，避免公众号体积和兼容问题 |

对于 WebP，上传器先按原格式上传并做一次真实账号验收；若公众号接口拒绝该文件，则临时派生 JPEG/PNG 上传。派生文件放到构建缓存，不改变博客的 WebP 资源。

### 7.3 图片上传策略

接口定义为可替换策略：

```ts
interface ImageUploader {
  upload(file: ResolvedAsset): Promise<{ url: string; mediaId?: string }>
}
```

首选实现为 `WechatMaterialUploader`：通过受保护的本地上传代理调用公众号接口。备选实现为 `CustomHostUploader`，适用于 S3/R2/OSS 等已配置图床。

上传缓存以文件 SHA-256 为键。相同文件、同一图床配置下重复构建直接复用 URL；`--force-upload` 才重新上传。上传任意一张本地图片失败，整个 `build` 必须失败，不能生成含 `/images/...` 本地链接的“成功”富文本。

凭据只从 `.env.local`、系统 Keychain 或受限本地代理读取，例如：

```bash
WECHAT_APP_ID=...
WECHAT_APP_SECRET=...
WECHAT_PROXY_ORIGIN=http://127.0.0.1:8787
```

这些值不进入 `manifest.json`、构建日志或 Git。

## 8. 输出契约

每篇文章写入根目录 `richText/<slug>/`：

```text
richText/
  prd模块拆分让复杂需求变成可执行的测试地图/
    article.html             # 完整预览页，带“复制到公众号”按钮
    article.wechat.html      # 可粘贴的、已内联 CSS 的 HTML 片段
    source.rewritten.md      # 本次构建使用的远程 URL Markdown 副本
    manifest.json            # 可追溯的构建清单
```

`article.html` 不直接依赖 `file://`。`richtext open` 启动 `127.0.0.1` 本地服务后打开它，以便使用 `navigator.clipboard.write()` 同时写入 `text/html` 和 `text/plain`。用户复制的是富文本剪贴板数据，而非 HTML 源码。

建议 `manifest.json` 的最小结构：

```json
{
  "schemaVersion": 1,
  "source": "docs/体系思维/示例文章.md",
  "sourceSha256": "...",
  "doocs": { "commit": "7622b816...", "theme": "simple" },
  "assets": [
    {
      "originalRef": "/images/示例文章/banner.webp",
      "localPath": "docs/.vuepress/public/images/示例文章/banner.webp",
      "sha256": "...",
      "uploadedUrl": "https://mmbiz.qpic.cn/...",
      "mediaId": "..."
    }
  ],
  "outputs": { "wechatHtml": "article.wechat.html" }
}
```

## 9. 命令、失败与幂等性

| 命令 | 行为 |
|---|---|
| `pnpm richtext check <file>` | 校验文章、图片路径、格式、大小和环境配置 |
| `pnpm richtext build <file>` | 上传缺失资源，渲染、导出、原子写入成品 |
| `pnpm richtext build <file> --dry-run` | 展示资源映射和预计上传，不写入 |
| `pnpm richtext build <file> --no-upload` | 仅允许所有图片已是远程 URL，用于调试 |
| `pnpm richtext open <file>` | 启动本地服务并打开对应 `article.html` |

写入时先生成 `richText/<slug>/.tmp-<build-id>/`，校验所有文件齐全后再原子替换目标目录。构建失败保留上一版成功产物，不留下半成品。

## 10. 验收标准与测试

### 自动化测试

- 图片提取：Markdown 图片、HTML `img`、相对路径、中文路径、外链；
- 资源解析：`/images` 正确映射至 `docs/.vuepress/public/images`；
- URL 重写：不改变正文文字、不修改源 Markdown；
- 缓存：同 SHA-256 不重复上传，文件变更后重新上传；
- 导出快照：标题、引用、表格、代码块、列表、链接、图片、Mermaid、KaTeX；
- 安全：构建产物和日志不包含 secret/token。

### 人工发布验收

选择一篇含 1 张头图、至少 3 张章节图、表格、代码块和 Mermaid 的文章，验证：

1. `check` 找到所有图片，包含两种历史写法；
2. 首次构建图片全部转存，二次构建不重复上传；
3. `article.html` 与固定版本 doocs/md 的预览一致；
4. 复制后粘贴至公众号编辑器，图片、表格、代码、公式和图表正常；
5. 任一图片上传失败时构建非零退出，旧成品仍可使用。

## 11. 分期实施

| 阶段 | 交付 | 完成判据 |
|---|---|---|
| P0：契约与样例 | 一篇覆盖丰富元素的固定样例、输出格式和主题配置 | 所有后续结果有可比较基线 |
| P1：资源与产物 | `check`、本地图片解析、重写、`richText/` 原子写入 | 一篇远程图片 Markdown 能稳定出成品 |
| P2：图片上传 | 公众号素材库/自定义图床适配器、SHA-256 缓存、WebP 回退 | 已配图博客一条命令无手工插图 |
| P3：导出层抽取 | `packages/wechat-export`、受控 Chromium 运行器、复制页 | 结果与 doocs/md “复制”结果一致 |
| P4：回归与升级 | 样例快照、公众号粘贴验收、上游升级流程 | doocs/md 升级可预测、可回滚 |

建议先完成 P0–P2，让“图片自动转存 + 产物落盘”可用；随后做 P3，将视觉与兼容性完全对齐到 doocs/md 的复制结果。

## 12. 风险与控制

| 风险 | 控制措施 |
|---|---|
| 上游改动导致排版变化 | 固定 commit；升级必须跑样例与公众号粘贴验收 |
| HTML `<img>` 被漏掉 | 适配器同时解析 Markdown 和 HTML；新文章仍建议优先 Markdown 图片 |
| WebP 被公众号拒绝 | 首次实账号验收；仅在上传阶段派生 JPEG/PNG |
| 图表依赖浏览器 DOM | 用受控 Chromium 导出页面，而非 JSDOM 伪造完整浏览器 |
| 图片链接失效或防盗链 | 首选公众号素材库；构建后做 URL 校验 |
| 凭据泄漏 | 本机环境变量/Keychain/受限代理；清单与日志脱敏 |
| 公众号兼容规则分叉 | Web UI 与 CLI 共同调用 `packages/wechat-export`，不维护两套实现 |

## 13. 实施后的工作流

```text
写作 Markdown
  → tools/illustrate.py 生成并插入博客配图
  → pnpm richtext build <文章>
  → richText/<slug>/article.html 点击“复制到公众号”
  → 粘贴到公众号编辑器并发布
```

这条链路保留当前“Markdown + 本地博客资源”的写作习惯，同时把公众号发布从手工排版操作变成一个可复现的构建步骤。

## 参考

- [前置调研报告](./doocs-md图文发布工作流调研报告.md)
- [doocs/md 架构概览](https://github.com/doocs/md/blob/main/docs/architecture.md)
- [doocs/md 公众号剪贴板导出器](https://github.com/doocs/md/blob/main/apps/web/src/services/export/clipboard.ts)
- [doocs/md MCP 渲染器](https://github.com/doocs/md/blob/main/packages/mcp-server/src/render-article.ts)
