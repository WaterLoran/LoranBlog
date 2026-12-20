# doocs/md × AI 配图博客：公众号富文本发布工作流调研报告

> 调研日期：2026-08-30  
> 结论：**可行，建议复用 doocs/md 的渲染与公众号导出能力，但不要把在线编辑器当作自动化接口。** 应在博客仓库增加一个本地适配层：自动解析已配图的 Markdown、上传图片、生成已内联样式的公众号 HTML，并把可复制成品写入根目录 `richText/`。

## 1. 目标与当前痛点

当前博客工作流已经能生成 Markdown，并通过 `tools/illustrate.py` 给文章落地 WebP 配图；线上资源约定为 `docs/.vuepress/public/images/<文章>/`，正文通常引用 `/images/...`。

问题在于，doocs/md 的网页工具虽然能将 Markdown 排版成适合公众号粘贴的富文本，但本地图片仍需要在界面中选择文件夹、上传并回写链接。这样每篇文章都有一段重复的人工操作，也容易漏图。

期望状态是：一次命令完成“配图后的 MD → 图片转存 → 公众号富文本”，将成品写入 `richText/`；发布时只需打开成品并复制，粘贴到公众号编辑器。

## 2. doocs/md 调研结论

### 2.1 它能直接复用什么

doocs/md 是一个活跃维护的微信 Markdown 编辑器。它支持标准 Markdown、KaTeX、Mermaid、PlantUML、主题、代码高亮、图片图床和导入导出；README 列出了公众号图床、S3/R2、OSS、COS、GitHub 与自定义上传等选项。[项目 README](https://github.com/doocs/md/blob/main/README.md)

其核心分层非常适合复用：`@md/core` 负责 Markdown→HTML，Web 导出层负责将 CSS 内联并处理公众号兼容性，MCP 服务则提供 `render_markdown`。这不是一个黑盒网页，而是一套可拆分的渲染能力。[架构说明](https://github.com/doocs/md/blob/main/docs/architecture.md)

项目还提供公众号素材库上传：先用 `stable_token` 取 token，再根据图片类型和体积调用 `media/uploadimg` 或永久素材接口。官方教程确认，上传后的图片会落到公众号素材库默认分组。[图片上传实现](https://github.com/doocs/md/blob/main/apps/web/src/services/upload/providers.ts)；[使用教程](https://md-pages.doocs.org/tutorial/)

### 2.2 不能直接拿来当批处理器的地方

`@doocs/md-cli` 的作用是启动/代理编辑器页面，并不是“输入一个 .md 文件、输出一个公众号 HTML 文件”的命令行转换器。[CLI 源码](https://github.com/doocs/md/blob/main/packages/md-cli/server.js)

MCP 的 `render_markdown` 能生成主题化 HTML，但它返回的是“`<style>` + HTML”的渲染结果；真正复制到公众号时，Web 端还会用 `juice` 内联 CSS、清理不兼容样式、处理 SVG/公式并写入 `text/html` 剪贴板格式。[MCP 渲染器](https://github.com/doocs/md/blob/main/packages/mcp-server/src/render-article.ts)；[公众号剪贴板导出器](https://github.com/doocs/md/blob/main/apps/web/src/services/export/clipboard.ts)

因此，**只调用 MCP 的 `render_markdown` 不足以产出稳定的公众号粘贴成品**。它适合作为渲染基础；最终流程仍需复用或抽取 Web 导出层的“公众号 HTML”逻辑。

### 2.3 本地图片与现有博客的关键兼容点

doocs/md 的导入页能识别 Markdown 图片语法 `![alt](path)` 中的本地路径，并弹出“选择图片目录→匹配→上传”的流程；该识别逻辑不覆盖 HTML `<img>` 标签。[导入逻辑](https://github.com/doocs/md/blob/main/apps/web/src/components/editor/dialogs/ImportMarkdownDialog.vue)

这与当前博客有两个直接影响：

- `/images/<文章>/xxx.webp` 是站点 URL，不是磁盘路径；自动化工具必须将它解析为 `docs/.vuepress/public/images/<文章>/xxx.webp`。
- 旧文章的章节图有 `<img src="/images/...">` 写法。若仍依赖 doocs/md 的原生导入弹窗，这些图不会被自动识别。建议今后配图统一输出标准 Markdown 图片；同时在新适配器中兼容解析两种写法，避免存量文章漏图。

doocs/md 前端允许 GIF、JPEG、PNG、WebP，单文件上限为 10 MB；但公众号素材接口对不同格式/体积会走不同通道。现有博客为 WebP，首期应以真实账号做一次 WebP 上传验收；若接口拒绝，则在上传阶段派生 JPEG/PNG，而不是改动博客站点的 WebP 资源。[文件校验实现](https://github.com/doocs/md/blob/main/apps/web/src/lib/upload/validate-image.ts)

## 3. 推荐方案

推荐建立“**本地富文本构建器**”，不要自动操作 `md.doocs.org` 的界面，也不要依赖用户在网页里逐张上传。

```mermaid
flowchart LR
    A[文章 Markdown] --> B[配图工具\n写入站点资源]
    B --> C[richtext 构建器\n解析 MD 与 img]
    C --> D[资源解析\n/images → 本地 WebP]
    D --> E[图片上传器\n公众号素材库或自有图床]
    E --> F[重写 MD 为远程图片 URL]
    F --> G[doocs/md 渲染 + 公众号导出]
    G --> H[richText/<文章>/article.html]
    H --> I[打开后点击复制\n粘贴公众号编辑器]
```

构建器建议提供如下命令：

```bash
# 单篇：默认执行图片转存、渲染与富文本落盘
pnpm richtext build "docs/体系思维/博客编写/示例.md"

# 只检查图片路径、格式与可访问性，不上传、不写出
pnpm richtext check "docs/体系思维/博客编写/示例.md"

# 打开本地预览页；点击“复制到公众号”后直接粘贴
pnpm richtext open "docs/体系思维/博客编写/示例.md"
```

建议输出结构：

```text
richText/
  <文章-slug>/
    article.html             # 浏览器打开；含“复制到公众号”按钮
    article.wechat.html      # 已内联样式的 HTML 片段
    source.rewritten.md      # 图片 URL 已替换，便于复查
    manifest.json            # 图片映射、SHA-256、主题、构建时间、doocs 提交号
```

`manifest.json` 是必要的。它让重复构建只上传新图或变更图，也能追查一篇已发布文章到底用了哪些资源 URL 和渲染主题。

## 4. 技术路线比较

| 路线 | 自动化程度 | 适配成本 | 风险 | 结论 |
|---|---:|---:|---|---|
| 直接使用 doocs/md 网页 | 低 | 无 | 每篇仍需手动导入、选图与上传 | 仅作临时方案 |
| 浏览器自动化操控网页 | 中 | 低 | UI/DOM 变更即失效，凭据与浏览器状态耦合 | 不推荐作为正式链路 |
| 仅调用 `render_markdown` | 中 | 低 | 输出未走完整公众号复制处理 | 适合预览，不足以交付 |
| 复用渲染器 + 抽取公众号导出层 | 高 | 中 | 需要维护一个小型适配层 | **推荐** |
| 自研 Markdown→富文本 | 高 | 高 | 需持续追赶微信公众号兼容细节 | 不推荐 |

推荐方案是第四项：对 doocs/md 建立 fork 或固定 commit 的依赖，复用 `@md/core` 的渲染和 Web 端的公众号导出逻辑；将图片上传与当前博客资源解析作为 LoranBlog 自己的适配层。不要复制粘贴上游大段代码，也不要对线上编辑器做 UI 自动化。

## 5. 图片上传策略与安全边界

首选“公众号素材库”作为发布图床：图片 URL 与最终平台一致，迁移和防盗链问题最少。doocs/md 已有对应请求流程，可作为实现参照。若采用这一方式，`AppSecret`、上传代理地址与 access token 必须仅保存在本机 Keychain/环境变量或自建本地服务中，不能进入 Markdown、`manifest.json`、Git 历史或浏览器公共配置。

官方示例的 Cloudflare Worker 是透明转发且使用宽松 CORS，适合演示，不应原样作为公开生产代理。[示例说明](https://github.com/doocs/md/tree/main/docs/examples/wechat-openapi-worker) 生产实现至少应限制来源、鉴权、请求大小、日志脱敏和访问频率。

图片上传器应按 SHA-256 去重，记录“源文件→远程 URL→媒体 ID/上传时间”。上传失败时构建必须失败并列出具体图片，禁止静默保留本地 `/images/...` URL，以免生成一篇图片全失效的富文本。

## 6. 分阶段落地计划

### P0：当天可用的过渡方案

自托管或打开 doocs/md，启用“图片转存”，粘贴配图后的 Markdown；工具会把 Markdown 图片链接转存到已配置图床，再复制到公众号。这样已消除“逐张插图”，但仍需要人工打开工具与复制。

### P1：富文本构建器（推荐）

实现 `richtext build`：解析文章、解析 `/images` 与 HTML `<img>`、上传图片、缓存映射、调用 doocs/md 渲染器、执行 CSS 内联与公众号兼容后处理，输出 `richText/<slug>/`。验收是“任意一篇已配图文章一次命令产出且零手工插图”。

### P2：一键复制与回归测试

为 `article.html` 加复制按钮，使用 `ClipboardItem` 写入 `text/html` 和纯文本；增加快照测试，覆盖标题、列表、表格、代码块、Mermaid、标准 Markdown 图片、HTML `<img>`、WebP 回退和上传失败。每次更新 doocs/md 固定版本后跑样例集。

### P3：可选的直接入草稿箱

若未来需要“生成即进入公众号草稿箱”，可在 P1 产物基础上再接公众号草稿 API。该步骤会引入文章标题、封面、摘要、权限与外部写入审核，不应与当前“快速复制粘贴”目标混在同一期。

## 7. 建议的首个验证样例

选用一篇包含 1 张头图、至少 3 张正文 WebP、Mermaid、表格和代码块的文章。验收顺序：

1. `check` 正确找出全部本地资源，包含标准 Markdown 与 HTML `img`；
2. 图片全部转存成功，重复构建不重复上传；
3. `article.html` 的视觉预览与 doocs/md 一致；
4. 点击复制后粘贴到公众号编辑器，图片、列表、表格、代码和图表均正常；
5. 任一图片上传失败时，构建明确失败且不给出“成功”产物。

## 8. 最终建议

可以充分利用 doocs/md，但应把它定位为“公众号排版内核”，而不是人工编辑器。当前博客的配图工作流负责产生结构化 Markdown 与本地图片；新增的 `richtext` 适配层负责图片转存和公众号导出；`richText/` 保存可审计、可重建、可一键复制的成品。

这条链路能保留 Markdown 作为唯一正文源，同时彻底消除在 doocs/md 中逐张插图的人工步骤。
