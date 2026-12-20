---
name: wechat-blog-publisher
description: >-
  Create illustrated Markdown blog posts, render them through the local WeChat
  Markdown Editor, and create or update an Official Account draft. Use when a
  user asks to add images to a blog, publish or prepare it for WeChat, or
  mentions 公众号、配图、草稿箱、微信 Markdown 编辑器. Never broadcast unless
  explicitly requested.
---

# 微信公众号博客发布

将 Markdown 博客处理成可直接用于微信公众号的内容：配图、上传图片、使用本地「微信 Markdown 编辑器」完成样式渲染、生成公众号兼容 HTML，并创建或更新公众号草稿。

本技能从 `~/.codex/skills/wechat-blog-publisher` 适配而来。Cursor 中用原生 `GenerateImage` 和 `cursor-ide-browser`，不要调用 Codex 的 `ImageGen` / `image_gen`。

## 当前项目约定

在 LoranBlog 项目中使用以下现成工具：

- `http://localhost:5588/`：本地「微信 Markdown 编辑器」。这是公众号富文本渲染的首选来源；它的样式与复制行为应优先于项目内的 doocs/md 适配器。
- `tools/richtext.mjs`：图片解析、公众号图片上传、富文本产物与清单管理。它的内置 doocs/md 渲染仅作平台不可用时的后备方案。
- `tools/richtext-doocs-runner.mts`：旧的 doocs/md 后备渲染器，不应用作默认效果来源。
- `tools/wechat-draft.mjs`：上传封面并创建或更新草稿。
- `tools/sync-doocs-community-themes.mjs`：同步已审核的社区主题到 `themes/doocs-community/`。

若当前项目不是 LoranBlog，先检查这些工具是否存在；不存在时不要假装已经完成公众号推送，应先说明需要移植或配置这套导出层。

## 工作流程

### 1. 配图

文章需要新图时，使用 Cursor 原生 `GenerateImage` 生成与文章结构匹配的图。`filename` 只能是文件名、不能带目录；生成后立刻归档两份：

- 原始 PNG：`assets-src/images/<文章名>/`，用于公众号 API 上传。
- 网站 WebP：`docs/.vuepress/public/images/<文章名>/`，用于博客站点。

参数约定：

- 封面：`filename` 为 `banner.png`，`aspect_ratio` 为 `16:9`
- 章节图：`filename` 为 `section-01.png`、`section-02.png` 等，`aspect_ratio` 为 `4:3`（最接近规范中的 3:2）
- 风格与 `tools/illustrate.py` 保持一致：cinematic editorial illustration，深蓝 + 火橙色，暗色科技风

不要默认走 `tools/illustrate.py` 的生成路径，它绑定了 Kimi Desktop 的 image_generation 插件。PNG 齐了之后可用它做转码：

```bash
python3 tools/illustrate.py --recompress
```

或对单张手动转 WebP（banner 宽上限 2048，章节图 1536，质量 85）：

```bash
python3 - <<'PY'
from PIL import Image
src, dst, max_w = "assets-src/images/<文章名>/banner.png", "docs/.vuepress/public/images/<文章名>/banner.webp", 2048
img = Image.open(src).convert("RGB")
w, h = img.size
if w > max_w:
    img = img.resize((max_w, int(h * max_w / w)), Image.LANCZOS)
img.save(dst, "WEBP", quality=85, method=6)
PY
```

在 Markdown 中使用站点路径，例如：

```markdown
![图片说明](/images/<文章名>/section-01.webp)
```

封面通常命名为 `banner.webp`，正文图使用 `section-01.webp`、`section-02.webp` 等。图片数量应服务于文章结构，不要为了凑数插图。

### 2. 检查与构建

#### 标题规整（必做）

在构建前检查 `#` 至 `###` 标题。公众号主题会把标题中的行内代码放大、加底色或参与换行计算；因此标题必须只保留面向读者的自然语言，不能包含反引号、行内代码、长标识符或命令。

- 将代码标识移到标题后的独立普通段落，使用简短前缀（如“技能标识：`perf-scenario-to-case`”）。
- 保留原本的章节序号与中文业务名称；不要为了样式删除语义。
- 仅规整标题；正文、表格和代码块中的代码格式保持不变。

例如，将：

```markdown
## 二、Skill 2：`perf-scenario-to-case`（性能用例生成）
```

改为：

```markdown
## 二、Skill 2：性能用例生成

技能标识：`perf-scenario-to-case`
```

构建验收时确认 `h1`、`h2`、`h3` 中不含 `<code>`，也没有在标题内被拆行的长标识符。

#### 来源链接规整（必做）

不要在「来源」列表中输出可点击链接。公众号编辑器会对长 URL 自动识别，可能将其拆成空白链接块和普通文本。来源应保留为普通文本，完整保留 ASCII 格式的域名、路径、版本号和查询参数；导出器会将 `https:` 与 `//…` 放入紧邻的两个普通文本 `<span>`，以阻止公众号自动链接，同时确保复制后仍是可直接使用的原始 `https://…`。代码块中的 URL 不变。

```markdown
<!-- 避免 -->
- https://www.example.com/very-long-path

<!-- 使用：普通文本，不写 Markdown 链接 -->
- https://www.example.com/very-long-path
```

`richtext` 后备渲染器会自动规整仅含 URL 的来源列表项。验收时确认来源列表没有 `<a href>`，每条 URL 使用两个紧邻 `<span>`（`https:` 与 `//…`），不含全角符号或隐藏字符，并带内联 `text-align:left`、`letter-spacing:0` 与 `word-break:break-all`；复制出的文本必须等于原始 URL。不要依赖公众号的自动链接识别。

先检查本地图片引用：

```bash
node tools/richtext.mjs check 'docs/文章.md'
```

上传并重写图片引用（保证公众号能访问图片）：

```bash
WECHAT_APP_ID='wx97c424bd97604e37' node tools/richtext.mjs build 'docs/文章.md'
```

`build` 会上传图片并生成 `source.rewritten.md`。然后打开本地编辑器，将该 Markdown 粘贴到编辑区；在「样式」中选择适合文章的主题和配色，检查预览后点击「复制」，读取复制出的 `text/html` 作为最终公众号正文，写入 `article.wechat.html` 覆盖后备渲染结果。

操作本地编辑器时，用 Cursor 的 `cursor-ide-browser`：

1. `browser_tabs` 列出已有标签；没有则 `browser_navigate` 打开 `http://localhost:5588/`。
2. 对已有标签先 `browser_lock`，再交互。
3. 用 `browser_snapshot` 确认编辑器已载入完整文章、所选样式已反映在预览中。
4. 点击「复制」后，读取剪贴板 `text/html`（不要用 CDP `Input.*`）。
5. 全部操作结束后 `browser_lock` unlock。

若 `localhost:5588` 不可用或无法复制 HTML，才保留 `richtext.mjs` 的 doocs/md 输出，并在交付中说明降级。

产物位于 `richText/<文章名>/`：

- `article.html`：浏览器预览页。
- `article.wechat.html`：公众号可粘贴的内联富文本；平台渲染成功时必须是本地编辑器复制的 HTML。
- `source.rewritten.md`：图片 URL 已替换为公众号图床链接的 Markdown。
- `manifest.json`：源文章、图片上传记录和构建信息；补充记录最终使用的平台样式名称（若可获取）。

需要在平台不可用时使用后备社区主题时，先同步：

```bash
node tools/sync-doocs-community-themes.mjs
node tools/richtext.mjs build 'docs/文章.md' --theme ocean-calm
```

社区主题名称以 `themes/doocs-community/manifest.json` 为准。不要直接执行未校验的远程 CSS；同步脚本会拒绝外部 CSS 引用和超限内容。

### 3. 创建或更新公众号草稿

构建完成后执行：

```bash
WECHAT_APP_ID='wx97c424bd97604e37' node tools/wechat-draft.mjs 'docs/文章.md'
```

脚本会复用同文章的草稿记录，存在则更新，不存在则创建。草稿记录保存在 `richText/.cache/drafts/`，输出目录中的副本可能在重新构建时被清理。

默认只创建/更新草稿，不调用群发接口。只有用户明确说“群发/发布给订阅者”时，才讨论群发，并在执行前再次确认文章、账号和发布范围。

## 凭据与安全

- LoranBlog 项目的默认公众号 AppID 为 `wx97c424bd97604e37`。运行发布工具时应以 `WECHAT_APP_ID=wx97c424bd97604e37` 注入环境，不写入文章或项目脚本；其他项目必须显式提供自己的 AppID。
- AppSecret 放在项目根目录 `.password`，该文件必须被 `.gitignore` 忽略；不要打印、提交或写入日志。
- 公众号 API 会校验出口 IP；遇到 `invalid ip ... not in whitelist` 时，停止重试并让用户把报错中的公网 IPv4 加入公众号后台「设置与开发 → 基本配置 → IP 白名单」。
- 公众号图片接口可能拒绝 WebP；导出器会优先使用 `assets-src` 下的同名 PNG 上传，网站仍保留 WebP。

## 质量验收

在报告“完成”前确认：

- `richtext check` 通过，所有图片本地文件存在。
- `manifest.json` 主题正确，图片上传策略为 `wechat` 或有效 `cache`。
- `article.wechat.html` 不包含本地 `/images/` 路径，图片链接为公众号图床链接。
- 平台预览的标题、引用、表格、代码块与图片布局符合所选样式；复制内容为 HTML。
- 产物中的图片不含本地 `/images/` 路径，均为公众号图床 URL。
- 公众号脚本明确返回“草稿已创建”或“草稿已更新”。没有成功返回时，不要声称已推送。

## 常见命令

```bash
# 本地预览
node tools/richtext.mjs open 'docs/文章.md'

# 临时切换内置主题
node tools/richtext.mjs build 'docs/文章.md' --theme default
node tools/richtext.mjs build 'docs/文章.md' --theme grace
node tools/richtext.mjs build 'docs/文章.md' --theme simple
```
