# OrbitPlay API — imagem de produção (multi-stage, Node 22).
#
# Variáveis em tempo de execução (ver .env.example):
#   obrigatórias: DATABASE_URL, JWT_SECRET (32+ caracteres aleatórios), APP_URL e PUBLIC_API_URL (https)
#   em homologação/demo: DEPLOY_ENV=staging, ALLOW_SANDBOX_PAYMENTS=true (pagamento de teste)
#   o app Electron manda origem "null": CORS_ORIGINS=null e ALLOW_NULL_ORIGIN=true, se ele for usado contra esta API
#   e-mail: SMTP_URL (ou RESEND_API_KEY)
#
# Build local:  docker build -t orbitplay-api .
# Rodar:        docker run --env-file .env -p 3333:3333 -v orbitplay-storage:/app/storage orbitplay-api
# Hospedagens (Render, Koyeb...) injetam a PORT; a API a lê sozinha.

# ---------- build ----------
FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
# Instala tudo (dev inclusive): o build precisa do Nest CLI e do TypeScript.
RUN npm ci
COPY prisma ./prisma
RUN npx prisma generate
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
RUN npm run build

# ---------- runtime ----------
FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*
# node_modules completo de propósito: o `prisma` (devDependency) roda as migrações na subida.
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
COPY package.json ./
# Arquivos enviados (builds, gravações, imagens): em hospedagem gratuita o disco some a cada deploy;
# para guardar de verdade, monte um volume em /app/storage.
RUN mkdir -p storage && chown -R node:node /app
USER node
EXPOSE 3333
# Só prova que o processo responde (não consulta o banco), na porta que a API realmente usa.
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3333)+'/'+(process.env.API_PREFIX||'api')+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Aplica as migrações pendentes (aditivas) e sobe a API. O seed de demonstração NÃO roda aqui.
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/main"]
