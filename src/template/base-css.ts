// chromium_headless_shell 缺少默认 UA 样式，这里补齐基础块级与表单控件样式。
export const BASE_CSS = String.raw`
head, title, meta, link, style, script { display: none; }
html, body, div, p, pre, blockquote, aside,
h1, h2, h3, h4, h5, h6,
ul, ol,
table, caption, colgroup, col, thead, tbody, tfoot, tr, th, td,
section, article, header, footer, nav, main, figure, figcaption {
  display: block;
}
li { display: list-item; }
ul > li:not(.task-list-item)::marker { content: "• "; }
ul > li:not(.task-list-item) > ul > li:not(.task-list-item)::marker { content: "◦ "; }
ul > li:not(.task-list-item) > ul > li:not(.task-list-item) > ul > li:not(.task-list-item)::marker { content: "▪ "; }
ol { list-style-type: decimal; }
ol > li::marker { content: counter(list-item) ". "; }

table { display: table; }
caption { display: table-caption; }
colgroup { display: table-column-group; }
col { display: table-column; }
thead { display: table-header-group; }
tbody { display: table-row-group; }
tfoot { display: table-footer-group; }
tr { display: table-row; }
th, td { display: table-cell; }
hr { display: block; border: 0; }
sub, sup { font-size: 0.75em; line-height: 0; }
sub { vertical-align: sub; }
sup { vertical-align: super; }
mark { background: rgba(250, 204, 21, 0.35); color: inherit; padding: 0.05em 0.28em; border-radius: 3px; }

*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: var(--zf-bg);
  color: var(--zf-fg);
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  text-rendering: optimizeLegibility;
}

#zf-root {
  position: relative;
  width: var(--zf-width);
  font-family: var(--zf-font-sans);
  font-size: var(--zf-font-size);
  line-height: var(--zf-line-height);
  overflow-wrap: break-word;
}

/* 带上 #zf-root 才能压过各模板的 ".zf-xxx .zf-prose h1 / p" 边距规则，否则容器首尾会多出空白。 */
#zf-root .zf-prose > :first-child { margin-top: 0; }
#zf-root .zf-prose > :last-child { margin-bottom: 0; }
.zf-prose > .zf-page-first { margin-top: 0 !important; }
.zf-prose > .zf-page-last { margin-bottom: 0 !important; }
#zf-root .zf-prose blockquote > :first-child { margin-top: 0; }
#zf-root .zf-prose blockquote > :last-child { margin-bottom: 0; }

.zf-prose p { margin: 0 0 0.85em; }
.zf-prose ul, .zf-prose ol { margin: 0 0 0.9em; padding-left: 1.75em; }
.zf-prose ul ul, .zf-prose ul ol, .zf-prose ol ul, .zf-prose ol ol { margin-bottom: 0; }
.zf-prose li { margin: 0.22em 0; }
.zf-prose li > p { margin: 0.35em 0; }
.zf-prose .task-list-item { list-style: none; margin-left: -1.45em; padding-left: 1.45em; }
.zf-prose .task-list-item input[type="checkbox"] {
  appearance: none;
  -webkit-appearance: none;
  display: inline-block;
  width: 1em;
  height: 1em;
  margin: 0 0.5em 0.14em -1.45em;
  vertical-align: middle;
  border: 1.5px solid var(--zf-border-strong);
  border-radius: 4px;
  background: var(--zf-surface);
  position: relative;
}
.zf-prose .task-list-item input[type="checkbox"]:checked {
  background: var(--zf-accent);
  border-color: var(--zf-accent);
}
.zf-prose .task-list-item input[type="checkbox"]:checked::after {
  content: "";
  position: absolute;
  left: 0.27em;
  top: 0.08em;
  width: 0.3em;
  height: 0.56em;
  border: solid #ffffff;
  border-width: 0 2px 2px 0;
  transform: rotate(45deg);
}

.zf-prose a {
  color: var(--zf-link);
  text-decoration: none;
  border-bottom: 1px solid color-mix(in srgb, var(--zf-link) 35%, transparent);
}
.zf-prose strong, .zf-prose b { font-weight: 650; }
.zf-prose em, .zf-prose i { font-style: italic; }
.zf-prose del, .zf-prose s { color: var(--zf-muted); text-decoration: line-through; }
.zf-prose u, .zf-prose ins { text-decoration: underline; text-underline-offset: 2px; }
.zf-prose small { font-size: 0.85em; }
.zf-prose kbd {
  display: inline-block;
  font-family: var(--zf-font-mono);
  font-size: 0.82em;
  line-height: 1.25;
  padding: 0.12em 0.42em;
  color: var(--zf-fg);
  background: var(--zf-surface-muted);
  border: 1px solid var(--zf-border-strong);
  border-bottom-width: 2px;
  border-radius: 5px;
  vertical-align: 0.04em;
}

.zf-prose code {
  font-family: var(--zf-font-mono);
  font-size: 0.86em;
  padding: 0.14em 0.4em;
  background: var(--zf-code-bg);
  color: var(--zf-code-fg);
  border-radius: 5px;
  overflow-wrap: anywhere;
}
.zf-prose code, .zf-prose mark {
  -webkit-box-decoration-break: clone;
  box-decoration-break: clone;
}

.zf-codeblock {
  margin: 0 0 1em;
  border-radius: 8px;
  border: 1px solid var(--zf-border);
  background: var(--zf-pre-bg);
  overflow: hidden;
}
.zf-codeblock-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 5px 12px;
  background: var(--zf-pre-header-bg);
  border-bottom: 1px solid var(--zf-border);
  font-family: var(--zf-font-mono);
  font-size: 11px;
  letter-spacing: 0.04em;
  color: var(--zf-muted);
}
.zf-codeblock-title {
  font-weight: 600;
  color: var(--zf-fg);
  text-transform: none;
  letter-spacing: 0;
}
.zf-codeblock-lang {
  text-transform: uppercase;
  margin-left: auto;
}
.zf-codeblock pre {
  margin: 0;
  padding: 13px 0;
  background: transparent !important;
  font-size: 0.85em;
  line-height: 1.55;
  overflow: hidden;
}
.zf-codeblock pre code {
  display: flex;
  flex-direction: column;
  padding: 0;
  background: transparent;
  color: inherit;
  border-radius: 0;
  font-size: 1em;
  white-space: var(--zf-code-white-space, pre-wrap);
  overflow-wrap: var(--zf-code-overflow-wrap, anywhere);
  word-break: var(--zf-code-word-break, break-word);
}
.zf-codeblock pre code .line {
  display: block;
  min-height: 1.55em;
  padding: 0 15px;
}
.zf-codeblock--numbered pre code .line {
  position: relative;
  padding-left: 3.6em;
}
.zf-codeblock--numbered pre code .line::before {
  content: attr(data-line);
  position: absolute;
  left: 0;
  width: 2.8em;
  text-align: right;
  color: var(--zf-muted);
  opacity: 0.65;
  user-select: none;
}
.zf-codeblock pre code .line.zf-line-highlight {
  background: color-mix(in srgb, var(--zf-accent) 14%, transparent);
  box-shadow: inset 3px 0 0 var(--zf-accent);
}
.zf-codeblock pre code .line.zf-line-add {
  background: rgba(16, 185, 129, 0.16);
  box-shadow: inset 3px 0 0 #10b981;
}
.zf-codeblock pre code .line.zf-line-del {
  background: rgba(239, 68, 68, 0.16);
  box-shadow: inset 3px 0 0 #ef4444;
}

.zf-prose dl {
  display: block;
  margin: 0 0 1em;
}
.zf-prose dt {
  display: block;
  font-weight: 650;
  color: var(--zf-fg);
  margin-top: 0.6em;
}
.zf-prose dt:first-child {
  margin-top: 0;
}
.zf-prose dd {
  display: block;
  margin: 0.2em 0 0.55em 1.25em;
  padding-left: 0.75em;
  border-left: 2px solid var(--zf-border);
  color: var(--zf-fg);
}

.zf-prose table {
  width: 100%;
  max-width: 100%;
  border-collapse: collapse;
  border-spacing: 0;
  margin: 0 0 1em;
  font-size: 0.91em;
}
.zf-prose table th,
.zf-prose table td {
  padding: 8px 11px;
  text-align: left;
  vertical-align: top;
  overflow-wrap: break-word;
  word-break: normal;
}
/* 以下类仅在表格被长串撑出页面时由 fitOverflowingTables 添加，避免平时把短列挤成逐字换行。 */
.zf-prose table:not(.zf-table-break) .zf-cell-short { white-space: nowrap; }
.zf-prose table .zf-cell-break,
.zf-prose table.zf-table-break th,
.zf-prose table.zf-table-break td {
  overflow-wrap: anywhere;
}
/* 以下为 HTML 表格独有的结构，Markdown 表格不会产生。 */
.zf-prose caption {
  caption-side: top;
  padding: 0 0 0.55em;
  text-align: center;
  font-weight: 600;
  color: var(--zf-muted);
}
.zf-prose table :is(th, td)[rowspan] { vertical-align: middle; }
#zf-root .zf-prose table tbody th {
  border-bottom-width: 1px;
  border-bottom-color: var(--zf-border);
}
.zf-prose table tbody + tbody > tr:first-child > :is(th, td) { border-top: 1px solid var(--zf-border); }
.zf-prose table tfoot :is(th, td) { font-weight: 600; }
.zf-prose table tfoot tr:first-child > :is(th, td) { border-top: 1px solid var(--zf-border-strong); }
/* 单元格自带 text-align，写在行或分组上的对齐方式需要显式继承才能生效。 */
#zf-root .zf-prose table tr[style*="text-align:"] > :is(th, td),
#zf-root .zf-prose table :is(thead, tbody, tfoot)[style*="text-align:"] > tr > :is(th, td) {
  text-align: inherit;
}

/* 轨道用不透明底色，放在任何背景（例如彩色 div）上都能看清。 */
.zf-prose :is(progress, meter) {
  --zf-gauge-track: color-mix(in srgb, var(--zf-fg) 12%, var(--zf-surface));
  appearance: none;
  -webkit-appearance: none;
  display: inline-block;
  width: 10em;
  max-width: 100%;
  height: 0.72em;
  vertical-align: baseline;
  border: 1px solid color-mix(in srgb, var(--zf-fg) 32%, var(--zf-surface));
  border-radius: 999px;
  background: var(--zf-gauge-track);
  overflow: hidden;
}
.zf-prose meter { width: 7em; }
.zf-prose progress::-webkit-progress-inner-element,
.zf-prose meter::-webkit-meter-inner-element {
  display: block;
  position: relative;
  width: 100%;
  height: 100%;
}
/* meter 的填充条默认只占中间一半高度，需要显式撑满。 */
.zf-prose progress::-webkit-progress-bar,
.zf-prose meter::-webkit-meter-bar {
  display: block;
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: 0;
  border-radius: 0;
  background: var(--zf-gauge-track);
}
.zf-prose progress::-webkit-progress-value,
.zf-prose meter::-webkit-meter-optimum-value,
.zf-prose meter::-webkit-meter-suboptimum-value,
.zf-prose meter::-webkit-meter-even-less-good-value {
  display: block;
  height: 100%;
  border-radius: 0;
  background: var(--zf-gauge-fill);
}
.zf-prose meter::-webkit-meter-optimum-value { background: color-mix(in srgb, #16a34a 78%, var(--zf-fg)); }
.zf-prose meter::-webkit-meter-suboptimum-value { background: color-mix(in srgb, #d97706 78%, var(--zf-fg)); }
.zf-prose meter::-webkit-meter-even-less-good-value { background: color-mix(in srgb, #ef4444 78%, var(--zf-fg)); }

.zf-prose img {
  display: block;
  max-width: 100%;
  height: auto;
  border-radius: 6px;
  margin: 0.75em 0;
}

.zf-callout {
  margin: 0 0 1em;
  padding: 11px 14px;
  border-radius: 8px;
  border-left: 3.5px solid var(--zf-callout-color, var(--zf-accent));
  background: color-mix(in srgb, var(--zf-callout-color, var(--zf-accent)) 8%, var(--zf-surface));
}
.zf-callout--note { --zf-callout-color: #2563eb; }
.zf-callout--tip { --zf-callout-color: #16a34a; }
.zf-callout--important { --zf-callout-color: #9333ea; }
.zf-callout--warning { --zf-callout-color: #d97706; }
.zf-callout--caution { --zf-callout-color: #dc2626; }
.zf-callout-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 0.9em;
  font-weight: 650;
  color: var(--zf-callout-color);
  margin-bottom: 5px;
}
.zf-callout-title svg { flex-shrink: 0; }
#zf-root .zf-callout-body > :first-child { margin-top: 0; }
#zf-root .zf-callout-body > :last-child { margin-bottom: 0; }

.zf-details {
  display: block;
  margin: 0 0 1em;
  border: 1px solid var(--zf-border);
  border-radius: 8px;
  background: var(--zf-surface-muted);
  overflow: hidden;
}
.zf-details-summary {
  display: block;
  padding: 9px 14px;
  font-size: 0.92em;
  font-weight: 650;
  color: var(--zf-fg);
  background: var(--zf-pre-header-bg);
  border-bottom: 1px solid var(--zf-border);
  list-style: none;
}
.zf-details-summary::before {
  content: "▾ ";
  color: var(--zf-muted);
}
.zf-details-body {
  padding: 11px 14px;
}
#zf-root .zf-details-body > :first-child { margin-top: 0; }
#zf-root .zf-details-body > :last-child { margin-bottom: 0; }

.zf-diagram {
  margin: 0 0 1em;
  padding: 14px;
  border-radius: 8px;
  border: 1px solid var(--zf-border);
  background: var(--zf-surface-muted);
  text-align: center;
}
.zf-diagram pre {
  margin: 0;
  text-align: left;
  font-family: var(--zf-font-mono);
  font-size: 0.82em;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--zf-muted);
}
.zf-mermaid-rendered,
.zf-echarts-rendered {
  display: flex;
  justify-content: center;
  align-items: center;
  width: 100%;
}
.zf-mermaid-rendered svg,
.zf-echarts-rendered svg {
  max-width: 100%;
  height: auto;
}
.zf-svg {
  margin: 0 0 1em;
  text-align: center;
}
.zf-svg > svg {
  display: block;
  margin: 0 auto;
  max-width: 100%;
  height: auto;
}
.zf-svg-inline {
  display: inline-flex;
  align-items: center;
  vertical-align: -0.15em;
}
.zf-svg-inline > svg {
  display: block;
  max-width: 100%;
  height: auto;
}
.zf-svg-inline > svg:not([width]) {
  width: 1.1em;
  height: 1.1em;
}

.zf-prose .katex-display {
  margin: 0.9em 0;
  overflow: hidden;
  text-align: center;
}
.zf-prose .katex { font-size: 1.04em; }

.zf-prose .footnotes-sep { display: none; }
.zf-prose .footnotes {
  margin-top: 1.5em;
  padding-top: 0.9em;
  border-top: 1px solid var(--zf-border);
  font-size: 0.85em;
  color: var(--zf-muted);
}
.zf-prose .footnotes ol { padding-left: 1.4em; }

.zf-page-indicator:empty { display: none; }

.zf-footer:has(.zf-footer-left:empty):has(.zf-page-indicator:empty):not(:has(.zf-footer-time)):not(:has(.zf-qr)) {
  display: none;
}

.zf-qr {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.zf-qr-label {
  font-size: 11px;
  line-height: 1.35;
  color: var(--zf-muted);
  text-align: right;
  max-width: 140px;
}
.zf-qr-box {
  width: 54px;
  height: 54px;
  padding: 3px;
  background: #ffffff;
  border: 1px solid var(--zf-border);
  border-radius: 4px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}
.zf-qr-box svg {
  width: 100%;
  height: 100%;
  display: block;
}

.zf-watermark {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
  z-index: 20;
  display: flex;
  flex-wrap: wrap;
  align-content: space-around;
  justify-content: space-around;
  gap: 72px 56px;
  padding: 40px;
}
.zf-watermark-item {
  font-size: 18px;
  font-weight: 600;
  letter-spacing: 0.14em;
  color: var(--zf-watermark);
  transform: rotate(-24deg);
  white-space: nowrap;
  user-select: none;
}
`
