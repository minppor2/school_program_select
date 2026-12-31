'use strict';
/* 학번별 코드 열람: 학교 공통 코드는 확인값과 함께 암호문으로 보관하고, 같은 학교 선생님만 다시 본다. 열람은 기록에 남는다. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/server');

async function setup() {
  const app = createApp({ dbPath: ':memory:', codeOnly: true });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const session = () => {
    let cookie = '';
    return async (method, p, body) => {
      const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
      const set = res.headers.getSetCookie();
      if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
      const text = await res.text();
      let data; try { data = JSON.parse(text); } catch { data = text; }
      return { status: res.status, data };
    };
  };
  return { app, session, close: () => { app.server.closeAllConnections(); app.server.close(); } };
}
const PW = 'virtual-pass-2026';
const numbers = (c, n) => Array.from({ length: n }, (_, i) => ({ grade: 1, class: c, number: i + 1 }));
const key = (x) => `${x.grade}-${x.class}-${x.number}`;

test('관리자는 발급한 코드를 학번별로 다시 본다: DB 에는 원문이 없고, 열람은 기록에 남는다', async () => {
  const { app, session, close } = await setup();
  try {
    const admin = session();
    await admin('POST', '/api/teacher/signup', { schoolName: '가상중학교', name: '담당', loginId: 'viewadmin', password: PW });
    assert.equal((await admin('PUT', '/api/teacher/school/numbers', { students: [...numbers(1, 3), ...numbers(2, 2)] })).status, 200);
    const issued = (await admin('POST', '/api/teacher/school/codes', { mode: 'all' })).data.codes;
    assert.equal(issued.length, 5);
    // DB 어디에도 코드 원문이 그대로 있지 않다(암호문과 확인값만)
    const dump = JSON.stringify(app.db.all('SELECT * FROM school_students'));
    for (const c of issued) { assert.equal(dump.includes(c.code.replace('-', '')), false); assert.equal(dump.includes(c.code), false); }
    assert.ok(app.db.all('SELECT code_sealed FROM school_students').every((x) => x.code_sealed && x.code_sealed.split('.').length === 3));
    // 같은 코드라도 암호문은 줄마다 다르다(무작위 IV)
    assert.equal(new Set(app.db.all('SELECT code_sealed FROM school_students').map((x) => x.code_sealed)).size, 5);

    const seen = await admin('GET', '/api/teacher/school/codes');
    assert.equal(seen.status, 200);
    assert.equal(seen.data.unknown, 0);
    assert.deepEqual(new Map(seen.data.codes.map((x) => [key(x), x.code])), new Map(issued.map((x) => [key(x), x.code])));
    assert.equal(Object.keys(seen.data.codes[0]).sort().join(), 'class,code,grade,number'); // 이름 · 확인값 · 암호문은 나가지 않는다
    assert.equal(app.db.get("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'SCHOOL_CODES_VIEWED'").n, 1);

    // 다시 발급하면 새 코드가 보이고 예전 코드는 보이지 않는다
    const again = (await admin('POST', '/api/teacher/school/codes', { mode: 'one', grade: 1, class: 1, number: 1 })).data.codes[0];
    const after = (await admin('GET', '/api/teacher/school/codes')).data.codes.find((x) => key(x) === '1-1-1');
    assert.equal(after.code, again.code);
    assert.notEqual(after.code, issued.find((x) => key(x) === '1-1-1').code);
    // 명단에서 빠진 학생의 코드는 사라진다
    assert.equal((await admin('PUT', '/api/teacher/school/numbers', { students: numbers(1, 3) })).status, 200);
    assert.equal((await admin('GET', '/api/teacher/school/codes')).data.codes.length, 3);
  } finally { close(); }
});

test('코드 열람은 같은 학교 선생님만: 일반 선생님은 보고(기록 남김), 로그인 없이 · 다른 학교는 볼 수 없다', async () => {
  const { session, close } = await setup();
  try {
    const admin = session(), staff = session(), other = session(), anon = session();
    await admin('POST', '/api/teacher/signup', { schoolName: '가상중학교', name: '담당', loginId: 'viewadmin2', password: PW });
    await admin('PUT', '/api/teacher/school/numbers', { students: numbers(1, 2) });
    const issued = (await admin('POST', '/api/teacher/school/codes', { mode: 'all' })).data.codes;
    const invite = (await admin('POST', '/api/teacher/school/invite', {})).data.code;
    assert.equal((await staff('POST', '/api/teacher/signup', { name: '일반', loginId: 'viewstaff', password: PW, inviteCode: invite })).status, 200);
    await other('POST', '/api/teacher/signup', { schoolName: '다른중학교', name: '남', loginId: 'viewother', password: PW });

    assert.equal((await anon('GET', '/api/teacher/school/codes')).status, 401);
    const o0 = await other('GET', '/api/teacher/school/codes');
    const s = await staff('GET', '/api/teacher/school/codes');
    assert.equal(s.status, 200); // 일반 선생님도 쪽지를 뽑아야 한다
    assert.deepEqual(s.data.codes.map((x) => x.code).sort(), issued.map((x) => x.code).sort());
    assert.equal(JSON.stringify(o0.data).includes(issued[0].code), false);
    const o = await other('GET', '/api/teacher/school/codes');
    assert.equal(o.status, 200);
    assert.deepEqual(o.data, { codes: [], unknown: 0 }); // 다른 학교 관리자는 자기 학교 것만(없음)
    // 학생 명부 응답에는 여전히 코드가 없다
    const roster = JSON.stringify((await staff('GET', '/api/teacher/school/roster')).data);
    for (const c of issued) assert.equal(roster.includes(c.code), false);
  } finally { close(); }
});

test('보관 전에 발급한 코드: 열람되지 않다가, 대조표의 맞는 코드로 확인하면 그 뒤로 열람된다. 옮겨 붙인 암호문은 풀리지 않는다', async () => {
  const { app, session, close } = await setup();
  try {
    const admin = session();
    await admin('POST', '/api/teacher/signup', { schoolName: '가상중학교', name: '담당', loginId: 'viewadmin3', password: PW });
    await admin('PUT', '/api/teacher/school/numbers', { students: numbers(1, 3) });
    const issued = (await admin('POST', '/api/teacher/school/codes', { mode: 'all' })).data.codes;
    const code = (n) => issued.find((x) => x.number === n).code;
    app.db.run('UPDATE school_students SET code_sealed = NULL'); // 예전 서버에서 발급한 것처럼
    assert.deepEqual((await admin('GET', '/api/teacher/school/codes')).data, { codes: [], unknown: 3 });
    assert.equal(app.db.get("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'SCHOOL_CODES_VIEWED'").n, 0); // 내보낸 것이 없으면 기록도 없다

    // 틀린 코드는 채워지지 않는다
    const wrong = await admin('POST', '/api/teacher/school/codes/check', { items: [{ grade: 1, class: 1, number: 1, code: 'AAAA-AAAA' }] });
    assert.equal(wrong.data.wrong.length, 1);
    assert.equal((await admin('GET', '/api/teacher/school/codes')).data.unknown, 3);
    // 맞는 코드(대조표)는 채워진다
    const ok = await admin('POST', '/api/teacher/school/codes/check', { items: [{ grade: 1, class: 1, number: 1, code: code(1) }, { grade: 1, class: 1, number: 2, code: code(2) }] });
    assert.deepEqual(ok.data.wrong, []);
    const seen = (await admin('GET', '/api/teacher/school/codes')).data;
    assert.equal(seen.unknown, 1);
    assert.deepEqual(seen.codes.map((x) => [x.number, x.code]), [[1, code(1)], [2, code(2)]]);

    // 1번의 암호문을 3번 줄에 옮겨 붙여도 3번의 코드로 나오지 않는다
    const a = app.db.get('SELECT code_sealed FROM school_students WHERE number = 1').code_sealed;
    app.db.run('UPDATE school_students SET code_sealed = ? WHERE number = 3', a);
    const moved = (await admin('GET', '/api/teacher/school/codes')).data;
    assert.equal(moved.unknown, 1);
    assert.equal(moved.codes.some((x) => x.number === 3), false);
  } finally { close(); }
});
