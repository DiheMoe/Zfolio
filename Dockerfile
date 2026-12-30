FROM node:22-bookworm-slim AS builder

WORKDIR /app

RUN npm install -g pnpm@12

RUN node -e ' \
  const fs = require("node:fs"); \
  fs.mkdirSync("/tmp/fonts", { recursive: true }); \
  const files = [ \
    ["NotoSansCJK-VF.otf.ttc", "https://raw.githubusercontent.com/notofonts/noto-cjk/Sans2.004/Sans/Variable/OTC/NotoSansCJK-VF.otf.ttc"], \
    ["NotoSerifCJK-VF.otf.ttc", "https://raw.githubusercontent.com/notofonts/noto-cjk/Serif2.003/Serif/Variable/OTC/NotoSerifCJK-VF.otf.ttc"], \
    ["JetBrainsMono-VF.ttf", "https://raw.githubusercontent.com/JetBrains/JetBrainsMono/v2.304/fonts/variable/JetBrainsMono%5Bwght%5D.ttf"], \
    ["JetBrainsMono-Italic-VF.ttf", "https://raw.githubusercontent.com/JetBrains/JetBrainsMono/v2.304/fonts/variable/JetBrainsMono-Italic%5Bwght%5D.ttf"], \
  ]; \
  Promise.all(files.map(async ([name, url]) => { \
    const res = await fetch(url); \
    if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`); \
    fs.writeFileSync(`/tmp/fonts/${name}`, Buffer.from(await res.arrayBuffer())); \
  })).catch((err) => { console.error(err); process.exit(1); }); \
'

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile \
  && pnpm exec playwright install --only-shell chromium \
  && rm -rf /root/.cache/ms-playwright/ffmpeg-* \
  && for d in /root/.cache/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-linux*; do \
       [ -d "$d" ] || continue; \
       find "$d/locales" -name '*.pak' ! -name 'en-US.pak' -delete 2>/dev/null || true; \
       rm -rf "$d/hyphen-data" "$d/ABOUT" "$d/deb.deps" "$d/rpm.deps" \
         "$d/LICENSE.headless_shell" "$d/libvk_swiftshader.so" "$d/libvulkan.so.1" \
         "$d/vk_swiftshader_icd.json"; \
     done

COPY . .
RUN pnpm build \
  && pnpm prune --prod \
  && rm -rf node_modules/.pnpm/playwright-core*/node_modules/playwright-core/lib/vite \
       node_modules/.pnpm/playwright-core*/node_modules/playwright-core/lib/tools \
       node_modules/.pnpm/playwright-core*/node_modules/playwright-core/bin \
  && find node_modules -type d \( -name 'test' -o -name 'tests' -o -name '__tests__' -o -name 'examples' \) -prune -exec rm -rf {} + 2>/dev/null || true \
  && find node_modules -type f \( -name '*.d.ts' -o -name '*.map' -o -name '*.md' -o -name 'CHANGELOG*' \) -delete 2>/dev/null || true

FROM debian:bookworm-slim AS production

WORKDIR /app

RUN apt-get update && apt-get install -y -qq --no-install-recommends \
      ca-certificates fontconfig libstdc++6 \
      libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libdbus-1-3 \
      libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libxkbcommon0 \
      libasound2 libexpat1 libudev1 \
      fonts-noto-color-emoji fonts-inter-variable \
  && apt-get clean \
  && rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/* /var/log/* /tmp/* \
       /usr/share/doc/* /usr/share/man/* /usr/share/info/* /usr/share/lintian/* \
  && find /usr/share/locale -mindepth 1 -maxdepth 1 ! -name 'en*' ! -name 'zh*' -exec rm -rf {} + 2>/dev/null || true

COPY --from=builder /tmp/fonts /usr/local/share/fonts/zfolio
RUN fc-cache -f

RUN groupadd -r zfolio && useradd -r -g zfolio -m zfolio

COPY --from=builder /usr/local/bin/node /usr/local/bin/node
COPY --chown=zfolio:zfolio --from=builder /app/node_modules ./node_modules
COPY --chown=zfolio:zfolio --from=builder /app/dist ./dist
COPY --chown=zfolio:zfolio --from=builder /app/templates ./templates
COPY --chown=zfolio:zfolio --from=builder /app/package.json ./
COPY --chown=zfolio:zfolio --from=builder /root/.cache/ms-playwright /home/zfolio/.cache/ms-playwright

ENV NODE_ENV=production
ENV PLAYWRIGHT_BROWSERS_PATH=/home/zfolio/.cache/ms-playwright
ENV MALLOC_ARENA_MAX=2
ENV MALLOC_MMAP_THRESHOLD_=131072
ENV MALLOC_TRIM_THRESHOLD_=131072

EXPOSE 8080 9090

USER zfolio

HEALTHCHECK --interval=30s --timeout=5s --start-period=45s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:9090/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/main.js"]
