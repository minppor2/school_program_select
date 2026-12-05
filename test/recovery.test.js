'use strict';
/* 비밀번호를 잊었을 때: 복구 코드로 새 비밀번호, 서버 PC 초기화 명령 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createApp } = require('../src/server');

const setup = async (dbPath = ':memory:') => {
  const app = createApp({ dbPath });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const client = () => {
    let cookie = '';
    const f = async (method, p, body) => {
      const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
      const set = res.headers.getSetCookie();
      if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
      const text = await res.text();
      let data; try { data = JSON.parse(text); } catch { data = text; }
      return { status: res.status, data };
    };
    return f;
  };
  return { app, client, stop: () => new Promise((r) => { app.server.closeAllConnections(); app.server.close(() => { app.db.close(); r(); }); }) };
};

test('가입하면 복구 코드를 한 번 주고, 그 코드로 새 비밀번호를 정한다', async () => {
  const { client, stop } = await setup();
  try {
    const t = client();
    const signup = await t('POST', '/api/teacher/signup', { schoolName: '가상중', name: '김교사', loginId: 'recover1', password: 'password-1234' });
    const code = signup.data.recoveryCode;
    assert.match(code, /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
    assert.equal((await t('GET', '/api/teacher/me')).data.teacher.hasRecovery, true);

    const anon = client();
    // 틀린 코드, 없는 아이디는 같은 말로 거절한다
    const wrong = await anon('POST', '/api/teacher/recover', { loginId: 'recover1', recoveryCode: 'AAAA-AAAA-AAAA-AAAA', newPassword: 'new-pass-9876' });
    const noUser = await anon('POST', '/api/teacher/recover', { loginId: 'nobody', recoveryCode: code, newPassword: 'new-pass-9876' });
    assert.deepEqual([wrong.status, noUser.status], [401, 401]);
    assert.equal(wrong.data.error.message, noUser.data.error.message);
    // 약한 새 비밀번호는 받지 않는다
    assert.equal((await anon('POST', '/api/teacher/recover', { loginId: 'recover1', recoveryCode: code, newPassword: '1234567890' })).status, 400);

    // 소문자·띄어쓰기·대시 없이 적어도 된다
    const ok = await anon('POST', '/api/teacher/recover', { loginId: 'recover1', recoveryCode: ' ' + code.toLowerCase().replace(/-/g, '') + ' ', newPassword: 'new-pass-9876' });
    assert.equal(ok.status, 200);
    assert.notEqual(ok.data.recoveryCode, code); // 쓴 코드는 끝, 새 코드
    assert.equal((await anon('GET', '/api/teacher/me')).data.teacher.loginId, 'recover1'); // 바로 들어간다

    // 예전에 열려 있던 화면은 로그아웃, 예전 비밀번호·예전 코드는 안 된다
    assert.equal((await t('GET', '/api/teacher/rounds')).status, 401);
    assert.equal((await client()('POST', '/api/teacher/login', { loginId: 'recover1', password: 'password-1234' })).status, 401);
    assert.equal((await client()('POST', '/api/teacher/login', { loginId: 'recover1', password: 'new-pass-9876' })).status, 200);
    assert.equal((await client()('POST', '/api/teacher/recover', { loginId: 'recover1', recoveryCode: code, newPassword: 'other-pass-5555' })).status, 401);

    // 복구 코드 새로 받기는 지금 비밀번호를 확인해야 한다
    assert.equal((await client()('POST', '/api/teacher/recovery-code', { password: 'new-pass-9876' })).status, 401);
    assert.equal((await anon('POST', '/api/teacher/recovery-code', { password: 'password-1234' })).status, 401);
    const again = await anon('POST', '/api/teacher/recovery-code', { password: 'new-pass-9876' });
    assert.equal(again.status, 200);
    assert.equal((await client()('POST', '/api/teacher/recover', { loginId: 'recover1', recoveryCode: ok.data.recoveryCode, newPassword: 'other-pass-5555' })).status, 401); // 바로 전 코드도 끝
  } finally { await stop(); }
});

test('복구 코드를 계속 추측하면 잠긴다(맞는 코드도 잠긴 동안은 안 된다)', async () => {
  const { client, stop } = await setup();
  try {
    const code = (await client()('POST', '/api/teacher/signup', { schoolName: '가상중', name: '김교사', loginId: 'recover2', password: 'password-1234' })).data.recoveryCode;
    const anon = client();
    for (let i = 0; i < 5; i++) assert.equal((await anon('POST', '/api/teacher/recover', { loginId: 'recover2', recoveryCode: `GUES-S${i}AA-AAAA-AAAA`, newPassword: 'new-pass-9876' })).status, 401);
    assert.equal((await anon('POST', '/api/teacher/recover', { loginId: 'recover2', recoveryCode: code, newPassword: 'new-pass-9876' })).status, 429);
  } finally { await stop(); }
});

test('서버 PC 초기화 명령: 임시 비밀번호로 바꾸고 열린 화면을 닫는다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sps-reset-'));
  const { client, stop } = await setup(path.join(dir, 'app.db'));
  try {
    const t = client();
    await t('POST', '/api/teacher/signup', { schoolName: '가상중', name: '김교사', loginId: 'recover3', password: 'password-1234' });
    const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'reset-password.js'), 'recover3'], { env: { ...process.env, DATA_DIR: dir }, encoding: 'utf8' });
    const temp = out.match(/임시 비밀번호: (\S+)/)[1];
    assert.equal((await t('GET', '/api/teacher/rounds')).status, 401);
    assert.equal((await client()('POST', '/api/teacher/login', { loginId: 'recover3', password: 'password-1234' })).status, 401);
    const fresh = client();
    assert.equal((await fresh('POST', '/api/teacher/login', { loginId: 'recover3', password: temp })).status, 200);
    assert.equal((await fresh('GET', '/api/teacher/me')).data.teacher.hasRecovery, false); // 복구 코드를 새로 받으라는 안내가 뜬다
    // 아이디 없이 실행하면 계정 목록(아이디 · 이름 · 학교)
    const list = execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'reset-password.js')], { env: { ...process.env, DATA_DIR: dir }, encoding: 'utf8' });
    assert.match(list, /recover3 · 김교사 · 가상중/);
    // 임시 비밀번호는 로그인한 뒤 바꾼다: 지금 비밀번호가 틀리면·같으면·약하면 안 된다
    assert.equal((await fresh('POST', '/api/teacher/password', { password: 'wrong-one-123', newPassword: 'my-own-pass-42' })).status, 401);
    assert.equal((await fresh('POST', '/api/teacher/password', { password: temp, newPassword: temp })).status, 400);
    assert.equal((await fresh('POST', '/api/teacher/password', { password: temp, newPassword: '1111111111' })).status, 400);
    const other = client();
    await other('POST', '/api/teacher/login', { loginId: 'recover3', password: temp });
    assert.equal((await fresh('POST', '/api/teacher/password', { password: temp, newPassword: 'my-own-pass-42' })).status, 200);
    assert.equal((await fresh('GET', '/api/teacher/rounds')).status, 200); // 바꾼 화면은 그대로
    assert.equal((await other('GET', '/api/teacher/rounds')).status, 401); // 다른 곳은 로그아웃
    assert.equal((await client()('POST', '/api/teacher/login', { loginId: 'recover3', password: 'my-own-pass-42' })).status, 200);
    assert.equal((await client()('POST', '/api/teacher/password', { password: 'my-own-pass-42', newPassword: 'x-new-pass-77' })).status, 401); // 로그인 없이는 안 된다
    assert.throws(() => execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'reset-password.js'), 'nobody'], { env: { ...process.env, DATA_DIR: dir }, stdio: 'pipe' }));
  } finally {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('비밀번호를 여러 번 틀려 잠긴 뒤 복구하면, 새 비밀번호로 바로 로그인된다(남의 잠금은 그대로)', async () => {
  const { client, stop } = await setup();
  try {
    const code = (await client()('POST', '/api/teacher/signup', { schoolName: '가상중', name: '김교사', loginId: 'locked1', password: 'password-1234' })).data.recoveryCode;
    await client()('POST', '/api/teacher/signup', { schoolName: '가상중2', name: '이교사', loginId: 'locked2', password: 'password-5678' });
    const anon = client();
    for (let i = 0; i < 10; i++) {
      await anon('POST', '/api/teacher/login', { loginId: 'locked1', password: 'wrong-pass-' + i });
      await anon('POST', '/api/teacher/login', { loginId: 'locked2', password: 'wrong-pass-' + i });
    }
    assert.equal((await anon('POST', '/api/teacher/login', { loginId: 'locked1', password: 'password-1234' })).status, 429);
    assert.equal((await anon('POST', '/api/teacher/recover', { loginId: 'locked1', recoveryCode: code, newPassword: 'new-pass-9876' })).status, 200);
    assert.equal((await client()('POST', '/api/teacher/login', { loginId: 'locked1', password: 'new-pass-9876' })).status, 200);
    // 복구하지 않은 다른 아이디의 잠금은 풀리지 않는다
    assert.equal((await client()('POST', '/api/teacher/login', { loginId: 'locked2', password: 'password-5678' })).status, 429);
    // 틀린 복구 코드로는 잠금이 풀리지 않는다
    assert.equal((await anon('POST', '/api/teacher/recover', { loginId: 'locked2', recoveryCode: 'AAAA-AAAA-AAAA-AAAA', newPassword: 'new-pass-9876' })).status, 401);
    assert.equal((await client()('POST', '/api/teacher/login', { loginId: 'locked2', password: 'password-5678' })).status, 429);
  } finally { await stop(); }
});
