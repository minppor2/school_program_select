'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { createApp } = require('./server');

const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(dataDir, { recursive: true });

// 학생코드 검증에 쓰는 서버 비밀값. 저장소·프런트엔드에 넣지 않고 데이터 폴더에만 둔다.
const secretFile = path.join(dataDir, 'secret.key');
if (!fs.existsSync(secretFile)) fs.writeFileSync(secretFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
const secret = process.env.APP_SECRET || fs.readFileSync(secretFile, 'utf8').trim();

// HTTPS: 인증서와 개인 키 파일을 주면 암호화된 연결로 연다(없으면 http)
const tls = process.env.TLS_CERT && process.env.TLS_KEY
  ? { cert: fs.readFileSync(process.env.TLS_CERT), key: fs.readFileSync(process.env.TLS_KEY) } : null;
const scheme = tls ? 'https' : 'http';

const port = Number(process.env.PORT || 3000);
// 클라우드에 올렸을 때 QR·안내에 넣을 고정 주소: 직접 정한 값이 없으면 서비스가 알려 주는 주소를 쓴다
const baseUrl = process.env.PUBLIC_BASE_URL || process.env.RENDER_EXTERNAL_URL || (process.env.FLY_APP_NAME ? `https://${process.env.FLY_APP_NAME}.fly.dev` : '');
const app = createApp({
  dbPath: path.join(dataDir, 'app.db'),
  secret,
  baseUrl,
  signupCode: process.env.SIGNUP_CODE || '',
  secureCookie: process.env.SECURE_COOKIE === '1',
  trustProxy: process.env.TRUST_PROXY === '1', // 터널·프록시 뒤에서만 켠다(실제 접속자 주소로 잠금·상한을 센다)
  codeOnly: process.env.CODE_ONLY !== '0', // 이름 저장 잠금(기본): 학생 이름을 서버에 두지 않는다. 학교 안 서버에서 이름을 쓰려면 CODE_ONLY=0
  // 자유학기 묶음: Render 에 올린 사이트에서는 FREE_SEMESTER=1 일 때만 켠다(모두에게 여는 사이트에는 넣지 않는다). 그 밖(학교 PC)에서는 기본으로 켜짐
  freeSemester: process.env.FREE_SEMESTER ? process.env.FREE_SEMESTER === '1' : !process.env.RENDER,
  freesemAllowLocal: process.env.FREESEM_ALLOW_LOCAL === '1', // 자유학기 사이트 연동을 이 컴퓨터(http·localhost)로 시험할 때만 켠다. 올린 사이트에서는 켜지 않는다
  demo: process.env.DEMO !== '0', // 체험해 보기(가입 없이 가상 학교). 끄려면 DEMO=0
  autoDeleteDays: process.env.AUTO_DELETE_DAYS || 0, // 결과 발표 후 이 날수가 지난 모집은 자동으로 지운다
  clientIpHeader: process.env.CLIENT_IP_HEADER || '', // 프록시가 실제 주소를 넣어 주는 머리말 이름(예: Fly-Client-IP). 정하면 그 머리말만 믿는다
  tls,
});

// 쉬고 있는 연결을 너무 빨리 닫으면, 학생 폰이 그 연결로 막 보낸 요청이 끊긴다(ECONNRESET). 넉넉히 열어 둔다
app.server.keepAliveTimeout = 65000;
app.server.headersTimeout = 66000;
// 접속 대기 줄(backlog): 수백~천 명이 같은 순간에 누를 때, 서버가 앞사람을 처리하는 동안 뒷사람의 연결을 끊지 않고 줄 세워 둔다
app.server.listen({ port, host: process.env.HOST || '0.0.0.0', backlog: 4096 }, () => {
  console.log(`교사용 화면:  ${scheme}://localhost:${port}/teacher`);
  for (const n of Object.values(os.networkInterfaces()).flat()) {
    if (n && n.family === 'IPv4' && !n.internal) console.log(`같은 네트워크에서: ${scheme}://${n.address}:${port}/teacher`);
  }
  console.log(`데이터 위치: ${dataDir}`);
  if (baseUrl) console.log(`QR에 넣는 주소: ${baseUrl}`);
  console.log(process.env.CODE_ONLY !== '0' ? '이름 저장 잠금: 켜짐(학생 이름을 서버에 저장하지 않습니다. 끄려면 CODE_ONLY=0)' : '[주의] 이름 저장 잠금이 꺼져 있습니다(CODE_ONLY=0). 학생 이름이 이 서버에 저장됩니다.');
  if (Number(process.env.AUTO_DELETE_DAYS) > 0) console.log(`자동 삭제: 결과 발표 후 ${Math.floor(Number(process.env.AUTO_DELETE_DAYS))}일`);
  // 들어오는 사람이 없어도 한 시간마다 지울 것을 살핀다
  setInterval(() => { try { app.purgeOld(); } catch (e) { console.error('[자동 삭제 실패]', e.message); } }, 3600000).unref();
  // 실제 학생 정보로 쓰기 전에 볼 것
  if (!tls && process.env.SECURE_COOKIE !== '1') console.log('[주의] 암호화되지 않은 연결(http)입니다. 실제 학생 정보로 쓸 때는 HTTPS 로 여세요(TLS_CERT·TLS_KEY).');
  if (!process.env.SIGNUP_CODE) console.log('[주의] 누구나 학교 공간을 만들 수 있습니다. SIGNUP_CODE 로 개설 확인 코드를 정하세요.');
});
