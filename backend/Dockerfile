# API do HOPE OS para Cloud Run (D-139, PRD API_CLOUD_RUN_SAO_PAULO). Contexto de build: backend/.
# A mesma imagem serve dois serviços; só muda o comando:
#   hopeos-api        -> padrão (node src/server.js), LEMBRETES_INTERVALO_MS=0
#   hopeos-lembretes  -> --command=node --args=src/servidorLembretes.js (privado, sem acesso público)
# Node igual ao .node-version da raiz (teste cloud-run-prep-gate reprova divergência). Base fixada por
# digest do índice multi-arquitetura; atualizar versão e digest juntos.
FROM node:22.23.5-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb

ENV NODE_ENV=production
WORKDIR /app

# Dependências primeiro (camada em cache). Só produção; sem scripts de instalação de terceiros.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

# Só o código da API. Sem testes, .env, dados nem segredos (ver .dockerignore).
COPY src ./src

# Identidade pública da revisão; injetada pelo build, nunca pelo usuário.
ARG HOPEOS_BUILD_SHA
ENV HOPEOS_BUILD_SHA=${HOPEOS_BUILD_SHA}

# Usuário sem privilégios. Segredos chegam como variáveis do Secret Manager em tempo de execução.
USER node
EXPOSE 8080
ENV PORT=8080
CMD ["node", "src/server.js"]
