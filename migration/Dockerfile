FROM node:24-alpine

RUN apk add --no-cache openssl libc6-compat
WORKDIR /migration

COPY migration/package.json migration/package-lock.json ./
RUN npm ci --omit=dev && ./node_modules/.bin/prisma --version
COPY migration/entrypoint.mjs ./entrypoint.mjs
COPY prisma ./prisma

ENV NODE_ENV=production
ENTRYPOINT ["node", "/migration/entrypoint.mjs"]