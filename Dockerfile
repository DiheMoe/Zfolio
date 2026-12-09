FROM node:22-bookworm-slim AS builder

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 make g++ \
  && rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/* /tmp/*

RUN npm install -g pnpm@12

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile \
  && pnpm exec playwright install --only-shell chromium \
  && rm -rf /root/.cache/ms-playwright/ffmpeg-* \
  && for d in /root/.cache/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-linux64; do \
       [ -d "$d" ] || continue; \
       find "$d/locales" -name '*.pak' ! -name 'en-US.pak' -delete 2>/dev/null || true; \
       rm -f "$d/LICENSE.headless_shell" "$d/libvk_swiftshader.so" "$d/libvulkan.so.1" "$d/vk_swiftshader_icd.json" "$d/headless_lib_strings.pak"; \
     done

COPY . .
RUN pnpm build \
  && pnpm prune --prod \
  && find node_modules -type d \( -name 'test' -o -name 'tests' -o -name '__tests__' -o -name 'examples' \) -prune -exec rm -rf {} + 2>/dev/null || true \
  && find node_modules -type f \( -name '*.d.ts' -o -name '*.map' -o -name '*.md' -o -name 'CHANGELOG*' \) -delete 2>/dev/null || true \
  && find node_modules -path '*/mermaid/dist/*' -type f ! -name 'mermaid.min.js' -delete \
  && find node_modules -path '*/echarts/dist/*' -type f ! -name 'echarts.min.js' -delete

FROM node:22-bookworm-slim AS production

WORKDIR /app

RUN apt-get update && apt-get install -y -qq --no-install-recommends \
      libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libcups2 \
      libxcomposite1 libxdamage1 libxrandr2 libgbm1 libxshmfence1 \
      libasound2 libpangocairo-1.0-0 libgtk-3-0 \
      fonts-noto-cjk fonts-noto-color-emoji \
  && apt-get clean \
  && rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/* /var/log/* /tmp/* /usr/share/doc/* /usr/share/man/*

RUN groupadd -r zfolio && useradd -r -g zfolio -m zfolio

COPY --chown=zfolio:zfolio --from=builder /app/node_modules ./node_modules
COPY --chown=zfolio:zfolio --from=builder /app/dist ./dist
COPY --chown=zfolio:zfolio --from=builder /app/templates ./templates
COPY --chown=zfolio:zfolio --from=builder /app/package.json ./
COPY --chown=zfolio:zfolio --from=builder /root/.cache/ms-playwright /home/zfolio/.cache/ms-playwright

ENV NODE_ENV=production
ENV PLAYWRIGHT_BROWSERS_PATH=/home/zfolio/.cache/ms-playwright

EXPOSE 8080 9090

USER zfolio

HEALTHCHECK --interval=30s --timeout=5s --start-period=45s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:9090/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/main.js"]
