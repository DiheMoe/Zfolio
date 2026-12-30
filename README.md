# Zfolio

面向 IM 机器人和第三方应用的图片渲染 HTTP 服务，支持将 Markdown、代码片段和 HTML 渲染为 PNG、JPEG 或 WebP 图片。

## 部署

```bash
cp .env.example .env
docker compose up -d --build --wait
```

配置项说明见 [.env.example](.env.example)。容器内 `8080` 为业务端口，`9090` 为健康检查端口（`/healthz`、`/readyz`），[compose.yaml](compose.yaml) 默认仅映射 `8080` 到宿主机。

## 接口

设置 `ZFOLIO_API_KEY` 后，`/v1/*` 接口要求携带 `Authorization: Bearer <API Key>`。完整参数与响应结构见运行后的 `/openapi.json`（启用 `ZFOLIO_ENABLE_DOCS=true` 时提供 `/docs`）。

| 接口 | 说明 |
| --- | --- |
| `POST /v1/render` | 渲染 Markdown（单图或分页） |
| `POST /v1/code` | 渲染 CodeSnap 风格代码卡片 |
| `POST /v1/html` | 渲染自定义 HTML / CSS |
| `GET /v1/templates` | 查询可用模板 |
| `GET /v1/palettes` | 查询内置配色 |
| `GET /v1/code/presets` | 查询代码卡片背景、窗口样式与推荐主题 |
| `GET /openapi.json` | OpenAPI 3 规范 |
| `GET /docs` | Swagger UI |

单图渲染、`/v1/code` 和 `/v1/html` 默认返回图片二进制，元数据放在 `X-Image-*` / `X-Render-*` 响应头中；传入 `Accept: application/json` 或使用 `paginate` / `auto` 模式时返回含 base64 图片数组的 JSON。

```bash
curl -X POST http://127.0.0.1:8080/v1/render \
  -H 'Content-Type: application/json' \
  -d '{"markdown": "# 巡检报告\n\n服务运行正常。"}' \
  -o report.png
```

## 模板与字体

内置 8 套模板（`brief`、`card`、`editorial`、`terminal`、`endfield`、`receipt`、`digest`、`plain`）和 7 套配色，请求时可自由组合并通过 `meta`、`style`、`customCss` 覆盖。

在 [compose.yaml](compose.yaml) 中只读挂载以下目录即可扩展外部模板或自定义字体：

```yaml
volumes:
  - ./custom-templates:/app/custom-templates:ro
  - ./custom-fonts:/app/custom-fonts:ro
```

- 外部模板按子目录加载，同名覆盖内置模板，每个目录包含 `template.json`、`layout.html`（须含 `{{body}}`）和 `style.css`；在 `template.json` 中设置 `"general": true` 可将其标记为通用模板（不写默认为 `false`）。
- 自定义字体支持 `.woff2`、`.woff`、`.ttf`、`.otf`，启动时自动注入 `@font-face`。

## 说明

- Markdown 支持 GFM、YAML Frontmatter、Shiki 全语言高亮（含行号、`{1,3-5}` 行高亮、`title` 与 `[!code ++/--]` / `diff` 差异高亮）、KaTeX（`$`/`$$`、`\(...\)`/`\[...\]`、`math` 代码块与 `\ce{}` 化学式）、GitHub Callout 与 `:::` 自定义容器、定义列表、`++下划线++`、白名单清洗的安全 HTML/CSS 与 `<details>` 折叠块、HTML 表格（支持 `colspan` / `rowspan` 合并单元格，单元格内可用行内 Markdown）、`<progress>` / `<meter>` 进度条、SVG（内联 `<svg>` 与 `svg`/`xml`/`html` 围栏代码块）、Mermaid 和 ECharts；图表语法错误时回退源码，不中断渲染。
- `POST /v1/html` 始终禁用页面 JavaScript。
- 外链图片经 DNS 解析后校验公网 IP，阻断内网与元数据地址，拉取失败时以占位图降级；内联图片可通过 `assets` 传入并以 `asset://<key>` 引用。
- 单图高度超过 16000 px 返回 `422`，长内容请使用 `output.mode: "paginate"` 或 `"auto"`。
