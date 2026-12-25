# PPI Irlandia platform dashboard: a small Node server and a static page.
#
# The base image is pinned to an exact version AND digest. Dependabot proposes
# updates as pull requests. The deploy workflow only swaps the registry host
# for the Artifact Registry Docker Hub mirror and checks that the digest stays
# the same. Both stages use the same image, so only one needs updating.

# The institution list for the university field (one list for the whole
# repo: apps/sso/docs/institutions.json). The build gets that folder as the
# named build context "lists", which replaces this empty stage:
#   docker build --build-context lists=apps/sso/docs --build-context brand=assets/brand --build-context ui=assets/ui apps/platform
# Without the flag the COPY below finds nothing and the build stops; nothing
# is ever pulled for it.
FROM scratch AS lists

# The PPI logo files (one folder for the whole repo: assets/brand), as the
# named build context "brand", the same way.
FROM scratch AS brand

# The design foundation (one folder for the whole repo: assets/ui): shared
# styles, the theme script, self-hosted fonts and interface icons, as the
# named build context "ui", the same way.
FROM scratch AS ui

# Build stage: bundle the page script (Logto browser SDK) with esbuild, then
# drop the build tools so only the server's runtime package (jose) is left.
FROM docker.io/library/node:26.15.1-alpine3.25@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS build
WORKDIR /build
COPY package.json package-lock.json ./
# Exact versions from the lock file; no install scripts run (esbuild ships its
# binary as an optional platform package, so it works without them).
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY web ./web
# web/campus.js imports ../../sso/docs/institutions.json: /sso/docs here.
COPY --from=lists institutions.json /sso/docs/institutions.json
RUN npm run build \
 && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM docker.io/library/node:26.15.1-alpine3.25@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33

# Alpine security fixes published after the base image was built (same Alpine
# release, patch updates only). npm, npx, yarn and corepack are build tools
# the server never calls; removing them removes their known issues too.
# hadolint ignore=DL3017
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*

ENV NODE_ENV=production
WORKDIR /app
# Owned by root and read-only (0555 so folders can be opened): the server
# (user "node") cannot change its own code.
COPY --chmod=0444 package.json ./
COPY --from=build --chmod=0555 /build/node_modules ./node_modules
COPY --from=build --chmod=0555 /build/dist ./dist
COPY --chmod=0555 server ./server
COPY --chmod=0555 config ./config
COPY --chmod=0555 web/index.html web/akun.html web/style.css web/tiles.js ./web/
# server/index.js reads ../../assets/brand/ and ../../assets/ui/ from /app/,
# which are /assets/brand/ and /assets/ui/ (server/assets.js checks them).
COPY --from=brand --chmod=0444 ppi-8bit-*.svg ppi-logo-main.svg /assets/brand/
COPY --from=ui --chmod=0444 ppi.css theme.js /assets/ui/
COPY --from=ui --chmod=0444 fonts/*.woff2 fonts/SHA256SUMS fonts/OFL-*.txt /assets/ui/fonts/
COPY --from=ui --chmod=0444 icons/*.svg icons/LICENSE-lucide.txt /assets/ui/icons/
COPY --chmod=0555 web/icons ./web/icons

USER node
EXPOSE 8080
CMD ["node", "server/index.js"]
