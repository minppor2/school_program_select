# 찜콩을 클라우드(Render·Fly.io 등)에 올릴 때 쓰는 설정입니다.
# 자료(SQLite 파일과 비밀값)는 /data 에 저장됩니다. 클라우드에서 /data 에 저장 공간(디스크·볼륨)을 꼭 붙여야
# 다시 배포하거나 서버가 재시작해도 자료가 남습니다.
FROM node:24-slim

ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data \
    SECURE_COOKIE=1 \
    TRUST_PROXY=1

WORKDIR /app

# 필요한 패키지(글꼴 2개, QR 1개)만 설치한다
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY src ./src
COPY public ./public
COPY scripts/reset-password.js ./scripts/reset-password.js
COPY LICENSE README.md ./

# 자료 폴더. 이 폴더 바깥에는 아무것도 쓰지 않는다
RUN mkdir -p /data && chown -R node:node /data
USER node

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/teacher').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/start.js"]
