'use strict';
/* 여러 선생님: 초대 코드로 같은 학교에 들어오고, 자기 모집(+ 같은 부서)만 보며, 학교 설정은 관리자만 바꾼다. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/server');

async function setup() {
  const app = createApp({ dbPath: ':memory:', signupCode: 'open-sesame-1' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const session = () => {
    let cookie = '';
    return async (method, p, body) => {
      const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
      const set = res.headers.getSetCookie();
      if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
      return { status: res.status, data: await res.json() };
    };
  };
  return { app, session, close: () => { app.server.closeAllConnections(); app.server.close(); } };
}
const PW = 'virtual-pass-2026';

test('초대 코드: 관리자만 만들고, 코드로 들어온 선생님은 같은 학교의 선생님이 된다', async () => {
  const { session, close } = await setup();
  try {
    const admin = session();
    assert.equal((await admin('POST', '/api/teacher/signup', { schoolName: '가상중학교', name: '관리', loginId: 'admin01', password: PW, signupCode: 'open-sesame-1' })).status, 200);
    assert.equal((await admin('GET', '/api/teacher/me')).data.teacher.admin, true);
    const { data: { code } } = await admin('POST', '/api/teacher/school/invite', {});
    assert.match(code, /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    const stranger = session();
    assert.equal((await stranger('POST', '/api/teacher/signup', { name: '가짜', loginId: 'fake01', password: PW, inviteCode: 'AAAA-BBBB-CCCC' })).status, 403);
    const a = session();
    const joined = await a('POST', '/api/teacher/signup', { schoolName: '무시됨', name: '김동아리', loginId: 'teachA1', password: PW, inviteCode: code.toLowerCase() });
    assert.equal(joined.status, 200, JSON.stringify(joined.data));
    const me = (await a('GET', '/api/teacher/me')).data.teacher;
    assert.equal(me.schoolName, '가상중학교');
    assert.equal(me.admin, false);

    // 선생님은 초대 코드를 만들거나 학교 설정·명단을 바꿀 수 없다(보기는 된다)
    assert.equal((await a('POST', '/api/teacher/school/invite', {})).status, 403);
    assert.equal((await a('PUT', '/api/teacher/school/roster', { csv: '학년,반,번호,이름\n1,1,1,가' })).status, 403);
    assert.equal((await a('PUT', '/api/teacher/privacy', { officer: 'x' })).status, 403);
    assert.equal((await a('GET', '/api/teacher/school/teachers')).status, 403);
    assert.equal((await a('GET', '/api/teacher/school/roster')).status, 200);

    // 새 코드를 만들면 예전 코드는 못 쓰고, 끄면 아무 코드도 안 된다
    const { data: { code: code2 } } = await admin('POST', '/api/teacher/school/invite', {});
    assert.equal((await session()('POST', '/api/teacher/signup', { name: '늦게', loginId: 'late01', password: PW, inviteCode: code })).status, 403);
    await admin('POST', '/api/teacher/school/invite/off', {});
    assert.equal((await session()('POST', '/api/teacher/signup', { name: '늦게', loginId: 'late02', password: PW, inviteCode: code2 })).status, 403);
    const list = (await admin('GET', '/api/teacher/school/teachers')).data;
    assert.equal(list.invite, null);
    assert.deepEqual(list.teachers.map((x) => [x.loginId, x.admin]), [['admin01', true], ['teachA1', false]]);
  } finally { close(); }
});

test('같은 학교 모집은 함께: 초대 코드로 들어온 선생님도 같은 학교 모집을 본다. 부서를 나누면 다른 부서 것은 못 보고, 다른 학교 것은 늘 못 본다. 관리자는 모두 본다', async () => {
  const { session, close } = await setup();
  try {
    const admin = session();
    await admin('POST', '/api/teacher/signup', { schoolName: '가상중학교', name: '관리', loginId: 'admin02', password: PW, signupCode: 'open-sesame-1' });
    const { data: { code } } = await admin('POST', '/api/teacher/school/invite', {});
    const a = session(), b = session(), other = session();
    await a('POST', '/api/teacher/signup', { name: '김동아리', loginId: 'teachA2', password: PW, inviteCode: code });
    await b('POST', '/api/teacher/signup', { name: '박체육', loginId: 'teachB2', password: PW, inviteCode: code });
    await other('POST', '/api/teacher/signup', { schoolName: '다른중학교', name: '남', loginId: 'other002', password: PW, signupCode: 'open-sesame-1' });
    const { data: { id } } = await a('POST', '/api/teacher/rounds', { title: '동아리 모집', year: 2026 });
    const { data: { key } } = await a('POST', '/api/teacher/groups', { title: '자유학기', year: 2026, terms: 2 });
    const { data: { id: adminRound } } = await admin('POST', '/api/teacher/rounds', { title: '관리자 모집', year: 2026 });

    // 초대 코드로 들어온 B 는 같은 학교 A·관리자의 모집을 바로 본다(만든 선생님 이름이 붙는다)
    const bList = (await b('GET', '/api/teacher/rounds')).data;
    assert.equal(bList.rounds.find((r) => r.id === id).owner, '김동아리');
    assert.equal(bList.rounds.find((r) => r.id === adminRound).owner, '관리');
    assert.equal(bList.groups.length, 1);
    assert.equal((await b('GET', `/api/teacher/rounds/${id}`)).status, 200);
    assert.equal((await b('GET', `/api/teacher/groups/${key}`)).status, 200);
    // 다른 학교 선생님은 볼 수도 고칠 수도 없다
    assert.equal((await other('GET', '/api/teacher/rounds')).data.rounds.length, 0);
    assert.equal((await other('GET', `/api/teacher/rounds/${id}`)).status, 404);
    assert.equal((await other('PUT', `/api/teacher/rounds/${id}/programs`, { programs: [{ name: '축구', target: 1 }] })).status, 404);
    assert.equal((await other('POST', `/api/teacher/rounds/${id}/delete`, {})).status, 404);
    assert.equal((await other('GET', `/api/teacher/groups/${key}`)).status, 404);
    // 관리자는 모두 본다
    const adminList = (await admin('GET', '/api/teacher/rounds')).data;
    assert.equal(adminList.rounds.find((r) => r.id === id).owner, '김동아리');
    assert.equal(adminList.groups.length, 1);

    // 부서는 관리자만 정한다. 부서를 다르게 적으면 그 선생님들끼리는 서로의 모집을 못 본다
    const ids = Object.fromEntries((await admin('GET', '/api/teacher/school/teachers')).data.teachers.map((x) => [x.loginId, x.id]));
    assert.equal((await b('PUT', `/api/teacher/school/teachers/${ids.teachB2}/dept`, { dept: '창체부' })).status, 403);
    await admin('PUT', `/api/teacher/school/teachers/${ids.teachA2}/dept`, { dept: '창체부' });
    await admin('PUT', `/api/teacher/school/teachers/${ids.teachB2}/dept`, { dept: '체육부' });
    assert.equal((await b('GET', `/api/teacher/rounds/${id}`)).status, 404);
    assert.equal((await b('PUT', `/api/teacher/rounds/${id}/programs`, { programs: [{ name: '축구', target: 1 }] })).status, 404);
    assert.equal((await b('POST', `/api/teacher/rounds/${id}/delete`, {})).status, 404);
    assert.equal((await b('GET', `/api/teacher/groups/${key}`)).status, 404);
    assert.equal((await b('GET', '/api/teacher/rounds')).data.rounds.some((r) => r.id === id), false);
    assert.equal((await a('GET', `/api/teacher/rounds/${id}`)).status, 200);
    // 같은 부서로 맞추면 다시 함께 본다
    await admin('PUT', `/api/teacher/school/teachers/${ids.teachB2}/dept`, { dept: '창체부' });
    assert.equal((await b('GET', `/api/teacher/rounds/${id}`)).status, 200);
  } finally { close(); }
});

test('문의함과 선생님 내보내기: 문의는 자기 모집 것만 보이고, 내보낸 선생님의 모집은 관리자에게 넘어온다', async () => {
  const { session, close } = await setup();
  try {
    const admin = session();
    await admin('POST', '/api/teacher/signup', { schoolName: '가상중학교', name: '관리', loginId: 'admin03', password: PW, signupCode: 'open-sesame-1' });
    const { data: { code } } = await admin('POST', '/api/teacher/school/invite', {});
    const a = session(), b = session();
    await a('POST', '/api/teacher/signup', { name: '김동아리', loginId: 'teachA3', password: PW, inviteCode: code });
    await b('POST', '/api/teacher/signup', { name: '박체육', loginId: 'teachB3', password: PW, inviteCode: code });
    await a('POST', '/api/teacher/inquiries/test', { title: '동아리 모집', who: '예시 학생', text: 'A 의 시험 문의' });
    assert.equal((await a('GET', '/api/teacher/inquiries')).data.items.length, 1);
    assert.equal((await b('GET', '/api/teacher/inquiries')).data.items.length, 0);
    await b('POST', '/api/teacher/inquiries/clear', {});
    assert.equal((await a('GET', '/api/teacher/inquiries')).data.items.length, 1); // B 가 전체 지우기를 눌러도 A 의 문의는 남는다
    assert.equal((await admin('GET', '/api/teacher/inquiries')).data.items.length, 1);

    const { data: { id } } = await a('POST', '/api/teacher/rounds', { title: '동아리 모집', year: 2026 });
    const ids = Object.fromEntries((await admin('GET', '/api/teacher/school/teachers')).data.teachers.map((x) => [x.loginId, x.id]));
    assert.equal((await b('POST', `/api/teacher/school/teachers/${ids.teachA3}/remove`, {})).status, 403);
    assert.equal((await admin('POST', `/api/teacher/school/teachers/${ids.admin03}/remove`, {})).status, 400);
    assert.equal((await admin('POST', `/api/teacher/school/teachers/${ids.teachA3}/remove`, {})).status, 200);
    assert.equal((await a('GET', '/api/teacher/me')).data.teacher, null); // 로그인이 바로 끊긴다
    assert.equal((await a('POST', '/api/teacher/login', { loginId: 'teachA3', password: PW })).status, 401);
    const r = (await admin('GET', '/api/teacher/rounds')).data.rounds.find((x) => x.id === id);
    assert.equal(r.owner, null); // 이제 관리자 자신의 모집
  } finally { close(); }
});
