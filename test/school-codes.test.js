'use strict';
/* 학교 공통 코드: 학번과 코드를 학교 단위로 한 번 만들고, 모집마다 대상 학생만 골라 쓴다. 이름은 서버에 두지 않는다. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/server');

async function setup(opts) {
  const app = createApp({ dbPath: ':memory:', ...opts });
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
  const t = session();
  await t('POST', '/api/teacher/signup', { schoolName: '가상중학교', name: '교사', loginId: 'schoolcode1', password: 'virtual-pass-2026' });
  return { app, t, session, close: () => { app.server.closeAllConnections(); app.server.close(); } };
}
const numbers = (g, c, n) => Array.from({ length: n }, (_, i) => ({ grade: g, class: c, number: i + 1 }));
const codeOf = (codes, g, c, n) => codes.find((x) => x.grade === g && x.class === c && x.number === n).code;

test('이름 저장 잠금 서버: 학번만 등록하고 학교 코드를 발급해, 여러 모집에 같은 코드로 들어간다', async () => {
  const { app, t, session, close } = await setup({ codeOnly: true });
  try {
    // 이름이 든 명단은 여전히 거절, 학번만은 받는다
    assert.equal((await t('PUT', '/api/teacher/school/roster', { csv: '학년,반,번호,이름\n1,1,1,김하늘' })).status, 400);
    assert.equal((await t('PUT', '/api/teacher/school/numbers', { students: [{ grade: 1, class: 1, number: 1, name: '김하늘' }, ...numbers(1, 1, 3).slice(1), ...numbers(2, 1, 2)] })).data.count, 5);
    assert.equal((await t('PUT', '/api/teacher/school/numbers', { students: [{ grade: 0, class: 1, number: 1 }] })).status, 400);
    assert.equal(app.db.all("SELECT COUNT(*) AS n FROM school_students WHERE name <> ''")[0].n, 0); // 이름은 어디에도 없다

    const issued = (await t('POST', '/api/teacher/school/codes', { mode: 'missing' })).data.codes;
    assert.equal(issued.length, 5);
    assert.match(issued[0].code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    assert.equal((await t('POST', '/api/teacher/school/codes', { mode: 'missing' })).data.codes.length, 0); // 이미 받은 학생은 그대로
    assert.ok((await t('GET', '/api/teacher/school/roster')).data.students.every((x) => x.hasCode && x.name === '' && !('code_hash' in x)));
    assert.ok(!app.db.all('SELECT code_hash FROM school_students').some((x) => x.code_hash.includes(issued[0].code.replace('-', '')))); // 원문은 저장하지 않는다

    // 모집 두 개: 1학년만 / 특정 학생만
    const mk = async (title, students) => {
      const id = (await t('POST', '/api/teacher/rounds', { title, year: 2026 })).data.id;
      const put = await t('PUT', `/api/teacher/rounds/${id}/school-students`, { students });
      assert.equal(put.status, 200, JSON.stringify(put.data));
      await t('PUT', `/api/teacher/rounds/${id}/programs`, { programs: [{ name: '축구', description: '', place: '', target: students.length, maxCapacity: null }] });
      const r = (await t('GET', `/api/teacher/rounds/${id}`)).data;
      assert.equal(r.round.authMode, 'SCHOOL');
      assert.equal((await t('POST', `/api/teacher/rounds/${id}/open`, {})).status, 200);
      return { id, slug: r.joinUrl.split('/r/')[1], r };
    };
    const a = await mk('1학년 스포츠클럽', numbers(1, 1, 3));
    const b = await mk('특정 학생', [{ grade: 1, class: 1, number: 2 }, { grade: 2, class: 1, number: 1 }]);
    assert.deepEqual(a.r.students.map((x) => [x.grade, x.class, x.number, x.name, x.hasCode]), [[1, 1, 1, '', true], [1, 1, 2, '', true], [1, 1, 3, '', true]]);
    assert.equal((await t('PUT', `/api/teacher/rounds/${a.id}/school-students`, { students: [{ grade: 3, class: 1, number: 1 }] })).status, 409); // 접수 중에는 못 바꾼다

    const login = (slug, g, c, n, code) => session()('POST', '/api/student/login', { slug, grade: g, class: c, number: n, code });
    const code2 = codeOf(issued, 1, 1, 2);
    assert.equal((await login(a.slug, 1, 1, 2, code2)).status, 200);
    assert.equal((await login(b.slug, 1, 1, 2, code2.toLowerCase().replace('-', ''))).status, 200); // 다른 모집에서도 같은 코드
    assert.equal((await login(a.slug, 1, 1, 1, code2)).status, 401); // 남의 코드
    assert.equal((await login(b.slug, 1, 1, 1, codeOf(issued, 1, 1, 1))).status, 401); // 대상이 아닌 모집
    assert.equal((await login(a.slug, 2, 1, 1, codeOf(issued, 2, 1, 1))).status, 401);
    // 학생 화면에는 "학번 + 신청코드" 칸으로 보인다
    const pub = await session()('GET', `/api/public/rounds/${a.slug}`);
    assert.equal(pub.data.round.auth, 'CODE');

    // 잃어버린 학생만 다시 발급: 예전 코드는 끝, 열어 둔 접속도 끊긴다
    const st = session();
    assert.equal((await st('POST', '/api/student/login', { slug: a.slug, grade: 1, class: 1, number: 2, code: code2 })).status, 200);
    assert.equal((await st('GET', '/api/student/me')).status, 200);
    const again = (await t('POST', '/api/teacher/school/codes', { mode: 'one', grade: 1, class: 1, number: 2 })).data.codes;
    assert.equal(again.length, 1);
    assert.notEqual(again[0].code, code2);
    assert.equal((await st('GET', '/api/student/me')).status, 401);
    assert.equal((await login(a.slug, 1, 1, 2, code2)).status, 401);
    assert.equal((await login(b.slug, 1, 1, 2, again[0].code)).status, 200);
    assert.equal((await login(a.slug, 1, 1, 3, codeOf(issued, 1, 1, 3))).status, 200); // 다른 학생 코드는 그대로

    // 전입생: 없는 학번은 create 를 줘야 만들어진다
    assert.equal((await t('POST', '/api/teacher/school/codes', { mode: 'one', grade: 1, class: 1, number: 4 })).status, 404);
    assert.equal((await t('POST', '/api/teacher/school/codes', { mode: 'one', grade: 1, class: 1, number: 4, create: true })).data.codes.length, 1);
    // 모집별 코드 발급은 막힌다
    assert.equal((await t('POST', `/api/teacher/rounds/${a.id}/codes`, { mode: 'all' })).status, 400);
    // 학번 다시 올려도 남은 학생의 코드는 유지
    assert.deepEqual((await t('PUT', '/api/teacher/school/numbers', { students: numbers(1, 1, 3) })).data, { ok: true, count: 3, added: 0, removed: 3 });
    assert.equal((await login(a.slug, 1, 1, 3, codeOf(issued, 1, 1, 3))).status, 200);
  } finally { close(); }
});

test('학교 코드: 다른 학교·로그인 없이·일반 교사는 전체 발급을 못 하고, 선착순 모집에도 쓸 수 있다', async () => {
  const { t, session, close } = await setup({});
  try {
    await t('PUT', '/api/teacher/school/roster', { csv: '학년,반,번호,이름\n1,1,1,김하늘\n1,1,2,이바다' });
    const issued = (await t('POST', '/api/teacher/school/codes', { mode: 'all' })).data.codes;
    assert.deepEqual(issued.map((x) => x.name), ['김하늘', '이바다']);
    // 명단을 다시 올려도 코드는 유지된다(이름만 갱신)
    await t('PUT', '/api/teacher/school/roster', { csv: '학년,반,번호,이름\n1,1,1,김하늘\n1,1,2,이바다\n1,1,3,박구름' });
    assert.deepEqual((await t('GET', '/api/teacher/school/roster')).data.students.map((x) => x.hasCode), [true, true, false]);

    const anon = session();
    assert.equal((await anon('POST', '/api/teacher/school/codes', { mode: 'all' })).status, 401);
    assert.equal((await anon('PUT', '/api/teacher/school/numbers', { students: [{ grade: 1, class: 1, number: 1 }] })).status, 401);
    const other = session();
    await other('POST', '/api/teacher/signup', { schoolName: '다른학교', name: '남', loginId: 'otherschool9', password: 'virtual-pass-2027' });
    assert.equal((await other('POST', '/api/teacher/school/codes', { mode: 'one', grade: 1, class: 1, number: 1 })).status, 404); // 남의 학교 학번은 없다
    const id = (await t('POST', '/api/teacher/rounds', { title: '선착순', year: 2026 })).data.id;
    assert.equal((await other('PUT', `/api/teacher/rounds/${id}/school-students`, { students: [{ grade: 1, class: 1, number: 1 }] })).status, 404);
    assert.equal((await t('PUT', `/api/teacher/rounds/${id}/school-students`, { students: [{ grade: 9, class: 9, number: 9 }] })).status, 400); // 등록되지 않은 학번

    assert.equal((await t('PUT', `/api/teacher/rounds/${id}/mode`, { mode: 'FCFS' })).status, 200); // 선착순으로 먼저 바꾼 모집에서도 대상을 고른다
    assert.equal((await t('PUT', `/api/teacher/rounds/${id}/school-students`, { students: [{ grade: 1, class: 1, number: 1 }] })).status, 200);
    assert.equal((await t('PUT', `/api/teacher/rounds/${id}/school-students`, { students: [{ grade: 1, class: 1, number: 1 }, { grade: 1, class: 1, number: 2 }] })).status, 200); // 준비 중에는 몇 번이든 다시 고른다
    await t('PUT', `/api/teacher/rounds/${id}/programs`, { programs: [{ name: '축구', description: '', place: '', target: 1, maxCapacity: 1 }, { name: '농구', description: '', place: '', target: 1, maxCapacity: 1 }] });
    assert.equal((await t('POST', `/api/teacher/rounds/${id}/open`, {})).status, 200);
    const slug = (await t('GET', `/api/teacher/rounds/${id}`)).data.joinUrl.split('/r/')[1];
    const s1 = session();
    assert.equal((await s1('POST', '/api/student/login', { slug, grade: 1, class: 1, number: 1, code: issued[0].code })).status, 200);
    assert.equal((await s1('GET', '/api/student/me')).status, 200);
    // 입장 방법 화면에서는 기기 고정만 바꾼다
    await t('POST', `/api/teacher/rounds/${id}/close`, {});
  } finally { close(); }
});

test('학교 코드 모집: 코드는 학교 설정에서만 발급한다(고른 학생만 발급 · 대조표 코드 확인)', async () => {
  const { app, t, session, close } = await setup({ codeOnly: true });
  try {
    await t('PUT', '/api/teacher/school/numbers', { students: numbers(1, 1, 3) });
    const first = (await t('POST', '/api/teacher/school/codes', { mode: 'missing' })).data.codes;
    await t('PUT', '/api/teacher/school/numbers', { students: [...numbers(1, 1, 4), ...numbers(1, 2, 2)] }); // 1-1-4, 1-2-1, 1-2-2 는 코드가 없다
    const id = (await t('POST', '/api/teacher/rounds', { title: '동아리', year: 2026 })).data.id;
    await t('PUT', `/api/teacher/rounds/${id}/school-students`, { students: numbers(1, 1, 4) });
    await t('PUT', `/api/teacher/rounds/${id}/programs`, { programs: [{ name: '축구', description: '', place: '', target: 4, maxCapacity: null }] });
    const checkOf = async () => (await t('GET', `/api/teacher/rounds/${id}`)).data.openChecks.find((c) => /학교 코드/.test(c.text));
    assert.equal(await checkOf(), undefined); // 준비 확인에는 코드 발급 여부를 넣지 않는다(명부·프로그램만)
    assert.equal((await t('GET', `/api/teacher/rounds/${id}`)).data.students.filter((x) => !x.hasCode).length, 1); // 대신 명부에서 코드 없는 학생을 알려 준다
    assert.equal((await t('POST', '/api/teacher/school/codes', { mode: 'round', roundId: id })).status, 400); // 모집 화면에서 발급하는 길은 없앴다

    const other = session();
    await other('POST', '/api/teacher/signup', { schoolName: '다른학교', name: '남', loginId: 'otherschool8', password: 'virtual-pass-2028' });
    const pick = [{ grade: 1, class: 1, number: 4 }, { grade: 1, class: 1, number: 2 }];
    assert.equal((await other('POST', '/api/teacher/school/codes', { mode: 'some', students: pick })).status, 400); // 남의 학교 학번은 없다
    assert.equal((await session()('POST', '/api/teacher/school/codes', { mode: 'some', students: pick })).status, 401);
    assert.equal((await t('POST', '/api/teacher/school/codes', { mode: 'some', students: [] })).status, 400);
    assert.equal((await t('POST', '/api/teacher/school/codes', { mode: 'some', students: [{ grade: 3, class: 1, number: 1 }] })).status, 400); // 등록되지 않은 학번

    // 대조표에 적힌 코드가 지금도 맞는지: 틀린 학번만 돌려준다(코드 원문·확인값은 주지 않는다)
    const item = (c) => ({ grade: c.grade, class: c.class, number: c.number, code: c.code });
    const chk = await t('POST', '/api/teacher/school/codes/check', { items: [item(first[0]), { ...item(first[1]), code: 'AAAA-AAAA' }, { grade: 1, class: 1, number: 4, code: first[0].code }, { ...item(first[2]), code: first[2].code.toLowerCase().replace('-', '') }] });
    assert.deepEqual(chk.data, { wrong: [{ grade: 1, class: 1, number: 2 }, { grade: 1, class: 1, number: 4 }] });
    assert.equal((await session()('POST', '/api/teacher/school/codes/check', { items: [item(first[0])] })).status, 401);
    assert.deepEqual((await other('POST', '/api/teacher/school/codes/check', { items: [item(first[0])] })).data.wrong.length, 1); // 남의 학교에서는 맞는 코드도 틀렸다고만 나온다

    // 고른 학생만 발급: 고른 학생의 코드만 바뀐다
    const got = (await t('POST', '/api/teacher/school/codes', { mode: 'some', students: [...pick, pick[0]] })).data.codes;
    assert.deepEqual(got.map((x) => [x.grade, x.class, x.number, x.name]), [[1, 1, 4, ''], [1, 1, 2, '']]);
    assert.notEqual(got[1].code, first[1].code);
    assert.deepEqual((await t('POST', '/api/teacher/school/codes/check', { items: [item(first[0]), item(first[1]), item(got[1]), item(got[0])] })).data.wrong, [{ grade: 1, class: 1, number: 2 }]);
    assert.equal((await t('POST', `/api/teacher/rounds/${id}/open`, {})).status, 200);
    assert.deepEqual((await t('GET', '/api/teacher/school/roster')).data.students.filter((x) => !x.hasCode).map((x) => `${x.class}-${x.number}`), ['2-1', '2-2']);
    assert.equal(app.db.all("SELECT COUNT(*) AS n FROM school_students WHERE name <> ''")[0].n, 0);
    assert.equal(app.db.all("SELECT COUNT(*) AS n FROM students WHERE name <> ''")[0].n, 0);
  } finally { close(); }
});

test('추첨 모집: 자리(배정 인원 합계)가 학생보다 많아도 접수·배정이 되고, 학생 수에 맞춰 고르게 나눈다', async () => {
  const { t, session, close } = await setup({ codeOnly: true });
  try {
    await t('PUT', '/api/teacher/school/numbers', { students: numbers(1, 1, 6) });
    const codes = (await t('POST', '/api/teacher/school/codes', { mode: 'missing' })).data.codes;
    const id = (await t('POST', '/api/teacher/rounds', { title: '동아리', year: 2026 })).data.id;
    const R = `/api/teacher/rounds/${id}`;
    await t('PUT', `${R}/school-students`, { students: numbers(1, 1, 6) });
    await t('PUT', `${R}/programs`, { programs: ['축구', '밴드', '코딩'].map((name) => ({ name, description: '', place: '', target: 4, maxCapacity: null })) }); // 자리 12 · 학생 6
    let r = (await t('GET', R)).data;
    assert.deepEqual(r.openChecks.slice(0, 3).map((c) => [c.ok, c.text]), [[true, '명부 6명'], [true, '프로그램 3개'], [true, '자리 12 · 학생 6 (정원이 큰 프로그램부터 줄여 학생 수에 맞춤)']]);
    const pid = (name) => r.programs.find((p) => p.name === name).id;
    const sid = (n) => r.students.find((x) => x.number === n).id;
    // 축구에 3명을 미리 배정: 고르게 나눠도 축구는 3명보다 적어지지 않는다
    assert.equal((await t('PUT', `${R}/preassign`, { items: [1, 2, 3].map((n) => ({ studentId: sid(n), programId: pid('축구') })) })).status, 200);
    assert.equal((await t('POST', `${R}/open`, {})).status, 200);
    const slug = r.joinUrl.split('/r/')[1];
    for (const n of [4, 5, 6]) {
      const s = session();
      assert.equal((await s('POST', '/api/student/login', { slug, grade: 1, class: 1, number: n, code: codeOf(codes, 1, 1, n) })).status, 200);
      assert.equal((await s('POST', '/api/student/application', { prefs: [pid('밴드'), pid('코딩'), null], requestId: `fit-test-0001-aaa${n}`, baseVersion: 0 })).status, 200);
    }
    assert.equal((await t('POST', `${R}/close`, {})).status, 200);
    const run = await t('POST', `${R}/allocate`, {});
    assert.equal(run.status, 200, JSON.stringify(run.data));
    r = (await t('GET', R)).data;
    const count = (name) => r.students.filter((x) => x.result && x.result.programId === pid(name)).length;
    assert.deepEqual([count('축구'), count('밴드'), count('코딩')], [3, 2, 1]); // 6명 모두 배정, 빈 프로그램 없음
    assert.ok([1, 2, 3].every((n) => r.students.find((x) => x.number === n).result.programId === pid('축구')));
    assert.equal((await t('POST', `${R}/publish`, { runId: run.data.runId })).status, 200);

    // 자리가 학생보다 적으면(최대 인원으로도 못 채우면) 시작할 수 없다
    const id2 = (await t('POST', '/api/teacher/rounds', { title: '자리 부족', year: 2026 })).data.id;
    await t('PUT', `/api/teacher/rounds/${id2}/school-students`, { students: numbers(1, 1, 6) });
    await t('PUT', `/api/teacher/rounds/${id2}/programs`, { programs: [{ name: '축구', description: '', place: '', target: 2, maxCapacity: 3 }, { name: '밴드', description: '', place: '', target: 2, maxCapacity: null }] });
    const r2 = (await t('GET', `/api/teacher/rounds/${id2}`)).data;
    assert.deepEqual(r2.openChecks[2], { ok: false, text: '자리가 모자랍니다: 자리 4 · 학생 6' });
    const blocked = await t('POST', `/api/teacher/rounds/${id2}/open`, {});
    assert.equal(blocked.status, 409);
    assert.match(blocked.data.error.message, /자리가 모자랍니다/);
    // 최대 인원을 늘려 주면 그만큼 채워서 시작된다
    await t('PUT', `/api/teacher/rounds/${id2}/programs`, { programs: r2.programs.map((p) => ({ id: p.id, name: p.name, description: '', place: '', target: 2, maxCapacity: 3 })) });
    assert.equal((await t('POST', `/api/teacher/rounds/${id2}/open`, {})).status, 200);
  } finally { close(); }
});

test('선착순 모집: 배정 뒤 직접 바꾸기와 전입생(학번만)이 되고, 학교 설정의 전입생은 진행 중인 모집 명부에도 들어간다', async () => {
  const { t, session, close } = await setup({ codeOnly: true });
  try {
    await t('PUT', '/api/teacher/school/numbers', { students: numbers(1, 1, 6) });
    const codes = (await t('POST', '/api/teacher/school/codes', { mode: 'missing' })).data.codes;
    const id = (await t('POST', '/api/teacher/rounds', { title: '선착순 동아리', year: 2026 })).data.id;
    const R = `/api/teacher/rounds/${id}`;
    // 명부를 고르기 전에 선착순을 먼저 골라도 된다
    assert.equal((await t('PUT', `${R}/mode`, { mode: 'FCFS' })).status, 200);
    assert.equal((await t('PUT', `${R}/school-students`, { students: numbers(1, 1, 6) })).status, 200);
    await t('PUT', `${R}/programs`, { programs: ['축구', '밴드'].map((name) => ({ name, description: '', place: '', target: 4, maxCapacity: null })) });
    let r = (await t('GET', R)).data;
    assert.equal(r.round.fcfs, true);
    assert.equal((await t('POST', `${R}/open`, {})).status, 200);
    // 접수 중에 전입생이 왔다: 학교 설정에서 학번을 더하고 코드를 주면, 이 모집 명부에도 넣을 수 있다
    const one = await t('POST', '/api/teacher/school/codes', { mode: 'one', grade: 1, class: 1, number: 7, create: true });
    assert.equal(one.status, 200);
    assert.deepEqual((await t('POST', '/api/teacher/school/students/join-rounds', { grade: 1, class: 1, number: 7, dry: true })).data, { rounds: ['선착순 동아리'], later: [] });
    assert.equal((await t('GET', R)).data.students.length, 6); // dry 는 넣지 않는다
    assert.equal((await t('POST', '/api/teacher/school/students/join-rounds', { grade: 1, class: 1, number: 7 })).status, 200);
    assert.deepEqual((await t('POST', '/api/teacher/school/students/join-rounds', { grade: 1, class: 1, number: 7, dry: true })).data, { rounds: [], later: [] }); // 이미 들어 있다
    assert.equal((await t('POST', '/api/teacher/school/students/join-rounds', { grade: 1, class: 9, number: 9 })).status, 404);
    // 전입생이 자기 코드로 들어와 자리를 잡는다. 한 명 냈으면 제출 1명으로 보인다
    const slug = r.joinUrl.split('/r/')[1];
    const s = session();
    assert.equal((await s('POST', '/api/student/login', { slug, grade: 1, class: 1, number: 7, code: one.data.codes[0].code })).status, 200);
    assert.equal((await s('POST', `/api/student/group/${r.round.groupKey}/apply`, { picks: [{ slug, programId: r.programs[0].id }], requestId: 'fcfs-test-0001' })).status, 200);
    r = (await t('GET', R)).data;
    assert.equal(r.students.length, 7);
    assert.equal(r.students.filter((x) => x.app).length, 1);
    assert.ok(r.students.every((x) => x.name === '')); // 서버에 이름이 없다
    await t('POST', `${R}/close`, {});
    assert.equal((await t('GET', R)).data.students.filter((x) => x.app).length, 1); // 마감 뒤에도 그대로
    assert.equal((await t('POST', `/api/teacher/groups/${r.round.groupKey}/allocate`, {})).status, 200);
    r = (await t('GET', R)).data;
    // 직접 바꾸기(전에는 500)
    const a = r.students.find((x) => x.number === 1);
    const other = r.programs.find((p) => p.id !== a.result.programId).id;
    assert.equal((await t('PUT', `${R}/students/${a.id}/result`, { programId: other })).status, 200);
    assert.equal((await t('GET', R)).data.students.find((x) => x.number === 1).result.programId, other);
    // 배정 뒤 전입생: 이름 없이 학번만. 학교 학번에도 올라가고, 코드가 없다고 알려 준다
    const tin = await t('POST', `${R}/transfer-in`, { grade: 1, class: 1, number: 8, name: '적어도 저장 안 됨', programId: r.programs[1].id });
    assert.equal(tin.status, 200);
    assert.equal(tin.data.needCode, true);
    r = (await t('GET', R)).data;
    assert.equal(r.students.find((x) => x.number === 8).name, '');
    assert.equal(r.students.find((x) => x.number === 8).result.programId, r.programs[1].id);
    assert.ok((await t('GET', '/api/teacher/school/roster')).data.students.some((x) => x.number === 8 && !x.hasCode));
    assert.equal((await t('POST', `${R}/publish`, { runId: r.run.id })).status, 200);
    // 배정이 끝난 모집은 '나중에 그 모집에서' 목록으로만 알려 준다
    await t('POST', '/api/teacher/school/codes', { mode: 'one', grade: 1, class: 1, number: 9, create: true });
    assert.deepEqual((await t('POST', '/api/teacher/school/students/join-rounds', { grade: 1, class: 1, number: 9, dry: true })).data, { rounds: [], later: ['선착순 동아리'] });
  } finally { close(); }
});

test('신청코드만으로: 공통 화면에 코드로 들어와 자기 모집만 보고, 다시 묻지 않고 신청하고, 결과도 목록에서 본다', async () => {
  const { app, t, close } = await setup({ codeOnly: true });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const jar = () => { // 쿠키를 이름별로 모아 둔다(sp 와 st 를 함께 쓴다)
    const c = new Map();
    return async (method, p, body) => {
      const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Cookie: [...c].map(([k, v]) => `${k}=${v}`).join('; ') }, body: body ? JSON.stringify(body) : undefined });
      for (const x of res.headers.getSetCookie()) { const [k, v] = x.split(';')[0].split('='); if (v) c.set(k, v); else c.delete(k); }
      const text = await res.text();
      let data; try { data = JSON.parse(text); } catch { data = text; }
      return { status: res.status, data };
    };
  };
  try {
    await t('PUT', '/api/teacher/school/numbers', { students: [...numbers(1, 1, 4), ...numbers(2, 1, 2)] });
    const codes = (await t('POST', '/api/teacher/school/codes', { mode: 'missing' })).data.codes;
    const mk = async (title, list) => {
      const id = (await t('POST', '/api/teacher/rounds', { title, year: 2026 })).data.id;
      const R = `/api/teacher/rounds/${id}`;
      await t('PUT', `${R}/mode`, { mode: 'FCFS' });
      await t('PUT', `${R}/school-students`, { students: list });
      await t('PUT', `${R}/programs`, { programs: ['축구', '밴드'].map((name) => ({ name, description: '', place: '', target: 4, maxCapacity: null })) });
      assert.equal((await t('POST', `${R}/open`, {})).status, 200);
      return { R, r: (await t('GET', R)).data };
    };
    const one = await mk('1학년 동아리', numbers(1, 1, 4));
    await mk('2학년 동아리', numbers(2, 1, 2));
    const school = (await t('GET', '/api/teacher/rounds')).data.schoolUrl.split('/s/')[1];
    const slug = one.r.joinUrl.split('/r/')[1];
    const s = jar();
    // 들어오기 전: 코드를 받는 학교라고만 알려 준다
    let pub = (await s('GET', `/api/public/schools/${school}`)).data;
    assert.equal(pub.codeLogin, true);
    assert.equal(pub.me, null);
    assert.equal((await s('POST', '/api/student/enter', { slug })).status, 401);
    // 틀린 코드 · 맞는 코드
    assert.equal((await s('POST', '/api/student/portal/login', { slug: school, code: 'AAAA-AAAA' })).status, 401);
    assert.equal((await s('POST', '/api/student/portal/login', { slug: school, code: codeOf(codes, 1, 1, 2) })).status, 200);
    pub = (await s('GET', `/api/public/schools/${school}`)).data;
    assert.deepEqual(pub.me, { grade: 1, class: 1, number: 2 });
    assert.deepEqual(pub.items.map((x) => [x.title, x.status, x.submitted]), [['1학년 동아리', 'open', false]]); // 2학년 모집은 보이지 않는다
    // 명부에 없는 모집에는 들어가지 못한다
    const other = (await t('GET', '/api/teacher/rounds')).data.rounds.find((x) => x.title === '2학년 동아리');
    const otherSlug = (await t('GET', `/api/teacher/rounds/${other.id}`)).data.joinUrl.split('/r/')[1];
    assert.equal((await s('POST', '/api/student/enter', { slug: otherSlug })).status, 403);
    // 다시 묻지 않고 들어가 신청한다
    assert.equal((await s('POST', '/api/student/enter', { slug })).status, 200);
    assert.equal((await s('POST', `/api/student/group/${one.r.round.groupKey}/apply`, { picks: [{ slug, programId: one.r.programs[0].id }], requestId: 'portal-test-0001' })).status, 200);
    assert.equal((await s('GET', `/api/public/schools/${school}`)).data.items[0].submitted, true);
    // 모집 화면으로 바로 온 학생: 학번 없이 코드만
    const d = jar();
    assert.equal((await d('GET', `/api/public/rounds/${slug}`)).data.round.codeOnly, true);
    assert.equal((await d('POST', '/api/student/login', { slug, code: codeOf(codes, 2, 1, 1) })).status, 403); // 코드는 맞지만 대상이 아니다
    assert.equal((await d('POST', '/api/student/login', { slug, code: codeOf(codes, 1, 1, 3) })).status, 200);
    assert.deepEqual((await d('GET', '/api/student/me')).data.student, { grade: 1, class: 1, number: 3, name: '' });
    assert.deepEqual((await d('GET', `/api/public/schools/${school}`)).data.me, { grade: 1, class: 1, number: 3 }); // 공통 화면에도 들어와 있다
    // 발표 뒤: 목록에서 바로 결과를 본다
    await t('POST', `${one.R}/close`, {});
    await t('POST', `/api/teacher/groups/${one.r.round.groupKey}/allocate`, {});
    assert.equal((await t('POST', `${one.R}/publish`, { runId: (await t('GET', one.R)).data.run.id })).status, 200);
    const item = (await s('GET', `/api/public/schools/${school}`)).data.items[0];
    assert.equal(item.status, 'published');
    assert.equal(item.result.programName, '축구');
    // 나가면 둘 다 끊긴다. 코드를 다시 발급하면 이전 접속도 끊긴다
    await s('POST', '/api/student/logout', {});
    assert.equal((await s('GET', `/api/public/schools/${school}`)).data.me, null);
    await t('POST', '/api/teacher/school/codes', { mode: 'one', grade: 1, class: 1, number: 3 });
    assert.equal((await d('GET', `/api/public/schools/${school}`)).data.me, null);
    assert.equal((await d('GET', '/api/student/me')).status, 401);
  } finally { close(); }
});

test('체험해 보기: 가입 없이 가상 학교(125명·동아리 10개)가 생기고, 학생으로 들어가 신청하며, 시간이 지나면 통째로 지워진다', async () => {
  let clock = new Date('2026-03-02T00:00:00Z');
  const { app, close } = await setup({ codeOnly: true, now: () => clock, demoPerIp: 3 });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const jar = () => { const c = new Map(); return async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Cookie: [...c].map(([k, v]) => `${k}=${v}`).join('; ') }, body: body ? JSON.stringify(body) : undefined });
    for (const x of res.headers.getSetCookie()) { const [k, v] = x.split(';')[0].split('='); if (v) c.set(k, v); else c.delete(k); }
    let data; try { data = await res.json(); } catch { data = null; }
    return { status: res.status, data };
  }; };
  try {
    const before = app.db.get('SELECT COUNT(*) AS n FROM schools').n;
    const d = jar();
    assert.equal((await d('GET', '/api/teacher/me')).data.demoOn, true);
    assert.equal((await d('POST', '/api/demo/student', {})).status, 401); // 로그인 없이는 안 된다
    assert.equal((await d('POST', '/api/demo/start', {})).status, 200);
    const me = (await d('GET', '/api/teacher/me')).data.teacher;
    assert.equal(me.demo, true);
    const rounds = (await d('GET', '/api/teacher/rounds')).data.rounds;
    assert.deepEqual(rounds.map((r) => [r.title, r.status]), [['교무실 특권 뽑기', 'PREP'], ['스포츠클럽', 'PREP'], ['동아리 신청', 'PREP']]); // 강사가 하나씩 연다
    const club = (await d('GET', `/api/teacher/rounds/${rounds.find((r) => r.title === '동아리 신청').id}`)).data;
    assert.equal(club.students.length, 500);
    assert.equal(club.programs.length, 10);
    assert.ok(club.programs.reduce((x, p) => x + p.target, 0) >= 500); // 모두에게 자리가 있다
    assert.equal(club.round.maxPrefs, 3);
    assert.equal(club.students.filter((x) => x.app).length, 0);
    assert.equal((await d('POST', `/api/teacher/rounds/${club.round.id}/open`, {})).status, 200);
    assert.ok(club.students.every((x) => x.name === '')); // 가상 학생도 이름은 서버에 없다
    // 학생으로 들어가 보기: 아직 안 낸 학생으로, 코드 없이
    const st = (await d('POST', '/api/demo/student', {})).data;
    const pub = (await d('GET', `/api/public/schools/${st.url.split('/s/')[1]}`)).data;
    assert.deepEqual(pub.me, st.student);
    assert.equal(pub.items[0].submitted, false);
    const slug = pub.items[0].url.split('/r/')[1];
    assert.equal((await d('POST', '/api/student/enter', { slug })).status, 200);
    assert.equal((await d('POST', '/api/student/application', { prefs: club.programs.slice(0, 3).map((p) => p.id), requestId: 'demo-test-0001-aaaa', baseVersion: 0 })).status, 200);
    // 마감 → 배정 → 발표까지 그대로 된다
    const R = `/api/teacher/rounds/${club.round.id}`;
    assert.equal((await d('POST', `${R}/close`, {})).status, 200);
    assert.equal((await d('POST', `${R}/allocate`, { includeUnsubmitted: true })).status, 200);
    assert.equal((await d('POST', `${R}/publish`, { runId: (await d('GET', R)).data.run.id })).status, 200);
    assert.ok((await d('GET', `/api/public/schools/${st.url.split('/s/')[1]}`)).data.items[0].result.programName);
    // 진짜 학교의 선생님은 체험 학생으로 들어가지 못한다
    const real = jar();
    await real('POST', '/api/teacher/login', { loginId: 'schoolcode1', password: 'virtual-pass-2026' });
    assert.equal((await real('POST', '/api/demo/student', {})).status, 404);
    // 한 곳에서 너무 여러 번 만들지 못한다
    assert.equal((await jar()('POST', '/api/demo/start', {})).status, 200);
    assert.equal((await jar()('POST', '/api/demo/start', {})).status, 200);
    assert.equal((await jar()('POST', '/api/demo/start', {})).status, 429);
    assert.equal(app.db.get('SELECT COUNT(*) AS n FROM schools').n, before + 3);
    // 3시간 뒤: 체험 학교만 통째로 사라진다
    clock = new Date(clock.getTime() + 3 * 3600000 + 61 * 60000);
    await real('POST', '/api/teacher/login', { loginId: 'schoolcode1', password: 'virtual-pass-2026' }); // 로그인할 때 가끔 치운다
    assert.equal(app.db.get('SELECT COUNT(*) AS n FROM schools').n, before);
    for (const t of app.db.all("SELECT name FROM sqlite_master WHERE type = 'table'").map((x) => x.name).filter((t) => t !== 'schools' && app.db.all(`PRAGMA table_info(${t})`).some((c) => c.name === 'school_id'))) assert.equal(app.db.get(`SELECT COUNT(*) AS n FROM ${t} WHERE school_id NOT IN (SELECT id FROM schools)`).n, 0, t);
    for (const t of ['results', 'runs', 'student_sessions', 'portal_sessions']) assert.equal(app.db.get(`SELECT COUNT(*) AS n FROM ${t}`).n, 0, t);
    assert.equal(app.db.get('SELECT COUNT(*) AS n FROM teacher_sessions WHERE teacher_id NOT IN (SELECT id FROM teachers)').n, 0);
    assert.equal((await d('GET', '/api/teacher/me')).data.teacher, null);
  } finally { close(); }
});

test('체험해 보기를 끈 서버(DEMO=0)에서는 만들 수 없다', async () => {
  const { session, close } = await setup({ demo: false });
  try {
    const s = session();
    assert.equal((await s('GET', '/api/teacher/me')).data.demoOn, false);
    assert.equal((await s('POST', '/api/demo/start', {})).status, 404);
  } finally { close(); }
});

test('첫 설정 안내에 쓰는 숫자: 모집 목록이 등록한 학번 수와 코드를 발급한 학생 수를 알려 준다(이름·코드는 없다)', async () => {
  const { t, close } = await setup({ codeOnly: true });
  try {
    assert.deepEqual((await t('GET', '/api/teacher/rounds')).data.school, { students: 0, coded: 0 }); // 빈 학교
    await t('PUT', '/api/teacher/school/numbers', { students: numbers(1, 1, 4) });
    assert.deepEqual((await t('GET', '/api/teacher/rounds')).data.school, { students: 4, coded: 0 });
    await t('POST', '/api/teacher/school/codes', { mode: 'some', students: numbers(1, 1, 2) });
    const list = (await t('GET', '/api/teacher/rounds')).data;
    assert.deepEqual(list.school, { students: 4, coded: 2 });
    assert.deepEqual(Object.keys(list.school).sort(), ['coded', 'students']); // 숫자 둘뿐
  } finally { close(); }
});

test('개인 QR 쪽지: 로그인한 교사만, 코드 모양이 맞을 때만 QR 그림을 만들고 학생마다 다르다', async () => {
  const { t, session, close } = await setup({ codeOnly: true });
  try {
    await t('PUT', '/api/teacher/school/numbers', { students: numbers(1, 1, 2) });
    const codes = (await t('POST', '/api/teacher/school/codes', { mode: 'missing' })).data.codes;
    const r = await t('POST', '/api/teacher/school/slip-qr', { codes: codes.map((c) => c.code) });
    assert.equal(r.status, 200);
    assert.equal(r.data.svgs.length, 2);
    assert.ok(r.data.svgs.every((s) => s.startsWith('<svg')) && r.data.svgs[0] !== r.data.svgs[1]);
    assert.equal((await t('POST', '/api/teacher/school/slip-qr', { codes: ['<script>'] })).status, 400); // 코드 모양이 아니면 거절
    assert.equal((await t('POST', '/api/teacher/school/slip-qr', { codes: [] })).status, 400);
    assert.equal((await t('POST', '/api/teacher/school/slip-qr', { codes: Array(301).fill(codes[0].code) })).status, 400);
    assert.equal((await session()('POST', '/api/teacher/school/slip-qr', { codes: [codes[0].code] })).status, 401); // 로그인하지 않으면 안 된다
  } finally { close(); }
});

async function reviewRound(t, session, { device = false } = {}) {
  await t('PUT', '/api/teacher/school/numbers', { students: [...numbers(1, 1, 3), ...numbers(1, 2, 3)] });
  const codes = (await t('POST', '/api/teacher/school/codes', { mode: 'missing' })).data.codes;
  const id = (await t('POST', '/api/teacher/rounds', { title: '가상 동아리', year: 2026, grade: 0 })).data.id;
  const R = `/api/teacher/rounds/${id}`;
  await t('PUT', `${R}/school-students`, { students: [...numbers(1, 1, 3), ...numbers(1, 2, 3)] });
  await t('PUT', `${R}/programs`, { programs: [{ name: '축구부', target: 3 }, { name: '밴드부', target: 3 }] });
  return { id, R, codes };
}

test('1:1 맞바꾸기: 정원이 찬 두 프로그램의 학생을 서로 바꾸고 검증을 다시 한다', async () => {
  const { t, session, close } = await setup({ codeOnly: true });
  try {
    const { R } = await reviewRound(t, session);
    assert.equal((await t('POST', `${R}/open`, {})).status, 200);
    assert.equal((await t('POST', `${R}/close`, {})).status, 200);
    assert.equal((await t('POST', `${R}/allocate`, { includeUnsubmitted: true })).status, 200);
    let d = (await t('GET', R)).data;
    const a = d.students.find((s) => s.result.programId === d.programs[0].id), b = d.students.find((s) => s.result.programId === d.programs[1].id);
    const r = await t('POST', `${R}/results/swap`, { a: a.id, b: b.id });
    assert.equal(r.status, 200);
    assert.equal(r.data.verification.ok, true); // 인원이 그대로라 정원 검증을 통과한다
    d = (await t('GET', R)).data;
    assert.equal(d.students.find((s) => s.id === a.id).result.programId, d.programs[1].id);
    assert.equal(d.students.find((s) => s.id === b.id).result.programId, d.programs[0].id);
    const count = (pid) => d.students.filter((s) => s.result.programId === pid).length;
    assert.deepEqual([count(d.programs[0].id), count(d.programs[1].id)], [3, 3]);
    assert.equal((await t('POST', `${R}/results/swap`, { a: a.id, b: a.id })).status, 400);
    assert.equal((await t('POST', `${R}/results/swap`, { a: a.id, b: 999999 })).status, 404);
    assert.equal((await session()('POST', `${R}/results/swap`, { a: a.id, b: b.id })).status, 401);
  } finally { close(); }
});

test('모집 복제: 프로그램·정원·안내·참여 제한·학번을 가진 새 준비 모집이 생기고 신청·결과는 가져오지 않는다', async () => {
  const { t, close } = await setup({ codeOnly: true });
  try {
    const { id, R } = await reviewRound(t);
    let d = (await t('GET', R)).data;
    await t('PUT', `${R}/notice`, { notice: '가상 안내문' });
    assert.equal((await t('PUT', `${R}/restrictions`, { pairs: [{ studentId: d.students[0].id, programId: d.programs[0].id }] })).status, 200);
    await t('POST', `${R}/open`, {}); await t('POST', `${R}/close`, {}); await t('POST', `${R}/allocate`, { includeUnsubmitted: true });
    const c = await t('POST', `${R}/clone`, {});
    assert.equal(c.status, 200);
    assert.notEqual(c.data.id, id);
    assert.deepEqual([c.data.programs, c.data.students, c.data.restrictions], [2, 6, 1]);
    const n = (await t('GET', `/api/teacher/rounds/${c.data.id}`)).data;
    assert.equal(n.round.status, 'PREP');
    assert.equal(n.round.title, '가상 동아리 (복사)');
    assert.deepEqual(n.programs.map((p) => [p.name, p.target]), [['축구부', 3], ['밴드부', 3]]);
    assert.equal(n.students.length, 6);
    assert.ok(n.students.every((s) => !s.app && !s.result && s.name === ''));
    assert.equal(n.run, null);
    assert.notEqual(n.joinUrl, d.joinUrl);
  } finally { close(); }
});

test('반별 현황 링크: 로그인 없이 자기 반의 제출률과 미제출 학번만, 서명이 틀리거나 다른 반이면 열리지 않는다', async () => {
  const { t, session, close } = await setup({ codeOnly: true });
  try {
    const { R, codes } = await reviewRound(t);
    await t('POST', `${R}/open`, {});
    const d = (await t('GET', R)).data, slug = d.joinUrl.split('/r/')[1];
    const s = session();
    assert.equal((await s('POST', '/api/student/login', { slug, code: codeOf(codes, 1, 1, 2) })).status, 200);
    const me = (await s('GET', '/api/student/me')).data;
    assert.equal((await s('POST', '/api/student/application', { prefs: [d.programs[0].id], requestId: 'classview-0001', baseVersion: 0 })).status, 200, JSON.stringify(me).slice(0, 200));
    const links = (await t('GET', `${R}/class-links`)).data.links;
    assert.deepEqual(links.map((l) => [l.grade, l.class, l.students]), [[1, 1, 3], [1, 2, 3]]);
    const path1 = new URL(links[0].url).pathname.replace('/c/', '/api/public/class/');
    const anon = session();
    const v = (await anon('GET', path1)).data;
    assert.deepEqual([v.grade, v.class, v.total, v.submitted, v.missing], [1, 1, 3, 1, [1, 3]]);
    assert.deepEqual(Object.keys(v).sort(), ['class', 'deadlineAt', 'grade', 'missing', 'schoolName', 'status', 'submitted', 'title', 'total']); // 이름·코드·신청 내용 없음
    const sig1 = path1.split('/').pop();
    assert.equal((await anon('GET', path1.replace('/1-1/', '/1-2/'))).status, 404); // 1반 링크로 2반은 볼 수 없다
    assert.equal((await anon('GET', path1.slice(0, -1) + (sig1.endsWith('A') ? 'B' : 'A'))).status, 404);
    assert.equal((await session()('GET', `${R}/class-links`)).status, 401);
    await t('POST', `${R}/close`, {}); await t('POST', `${R}/allocate`, { includeUnsubmitted: true });
    const after = (await anon('GET', path1)).data;
    assert.deepEqual([after.status, after.total, after.missing], ['done', null, []]); // 접수가 끝나면 숫자를 주지 않는다
  } finally { close(); }
});

test('학교 코드는 열쇠로 바로 찾는다: 새 코드는 열쇠가 생기고, 열쇠 없이 예전에 나눠 준 코드도 들어오면 열쇠가 채워진다', async () => {
  const { app, t, session, close } = await setup({ codeOnly: true });
  try {
    await t('PUT', '/api/teacher/school/numbers', { students: numbers(1, 1, 3) });
    const codes = (await t('POST', '/api/teacher/school/codes', { mode: 'missing' })).data.codes;
    assert.equal(app.db.get('SELECT COUNT(*) AS n FROM school_students WHERE code_key IS NOT NULL').n, 3);
    const school = (await t('GET', '/api/teacher/rounds')).data.schoolUrl.split('/s/')[1];
    const enter = (code) => session()('POST', '/api/student/portal/login', { slug: school, code });
    assert.equal((await enter(codeOf(codes, 1, 1, 1))).status, 200);
    // 열쇠가 없던 시절의 코드처럼 만든다
    app.db.run('UPDATE school_students SET code_key = NULL');
    assert.equal((await enter(codeOf(codes, 1, 1, 2))).status, 200);
    assert.equal(app.db.get('SELECT COUNT(*) AS n FROM school_students WHERE code_key IS NOT NULL').n, 1); // 들어온 학생만 채워짐
    assert.equal((await enter(codeOf(codes, 1, 1, 2))).status, 200); // 다음부터는 열쇠로
    assert.equal((await enter('ZZZZ-ZZZZ')).status, 401);
    // 열쇠는 코드 원문이 아니다
    assert.ok(!app.db.all('SELECT code_key FROM school_students WHERE code_key IS NOT NULL').some((x) => x.code_key.includes(codeOf(codes, 1, 1, 2).replace('-', ''))));
  } finally { close(); }
});
