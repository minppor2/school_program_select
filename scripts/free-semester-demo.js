'use strict';
/* 자유학기 체험 서버. 같은 와이파이(핫스팟)의 휴대전화에서도 열린다. 자료는 임시 폴더에만 두고, 켤 때마다 새로 시작한다.
   시작할 때는 아무것도 만들지 않는다: 로그인 화면의 「자유학기 체험하기」를 누르면 가상 학교가 생긴다.
   QR 주소는 지금 연결된 네트워크의 주소로 그때그때 만든다(와이파이를 바꿔도 다시 켤 필요 없다). */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/server.js');

const PORT = Number(process.env.PORT) || 3007;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jjimkong-free-'));
const app = createApp({ dbPath: path.join(dir, 'app.db'), codeOnly: true, freeSemester: true });
app.server.listen(PORT, '0.0.0.0', () => console.log(`자유학기 체험: http://127.0.0.1:${PORT}/teacher`));
