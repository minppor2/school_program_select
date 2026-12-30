'use strict';
/* 자유학기 묶음 + 학교 신청코드: 이름을 저장하지 않는 서버(CODE_ONLY)에서도 묶음을 만들고,
   학생은 코드만으로 들어와 자기 반(A·B)의 시간대를 선착순으로 고른다. 서버에는 이름이 한 글자도 남지 않는다. */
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
  await t('POST', '/api/teacher/signup', { schoolName: '가상중학교', name: '교사', loginId: 'freeteacher', password: 'virtual-pass-2026' });
  return { app, t, session, close: () => { app.server.closeAllConnections(); app.server.close(); } };
}
let seq = 0;
const rid = () => `free-test-${String(++seq).padStart(4, '0')}`;
// 1학년 1·2반(A) 2명씩, 3·4반(B) 2명씩 + 2학년 1명(대상 아님)
const NUMBERS = [...[1, 2, 3, 4].flatMap((c) => [1, 2].map((n) => ({ grade: 1, class: c, number: n }))), { grade: 2, class: 1, number: 1 }];
const sess = (name, time, cohort, capacity) => ({ name, time, cohort, capacity });
const TOPICS = [
  ...['축구', '밴드', '코딩'].map((n) => sess(n, '월2,3', 'A', 2)), ...['미술', '연극', '독서'].map((n) => sess(n, '수5,6', 'A', 2)),
  ...['축구', '밴드', '코딩'].map((n) => sess(n, '월5,6', 'B', 2)), ...['미술', '연극', '독서'].map((n) => sess(n, '수2,3', 'B', 2)),
];
const CAREERS = [...['목공', '요리'].map((n) => sess(n, '수2,3', 'A', 2)), ...['목공', '요리'].map((n) => sess(n, '월2,3', 'B', 2))];

test('이름 없는 서버의 자유학기 묶음: 학교 학번이 명부, 코드만으로 들어와 여섯 칸을 선착순으로 고른다', async () => {
  const { app, t, session, close } = await setup({ codeOnly: true });
  try {
    assert.equal((await t('PUT', '/api/teacher/school/numbers', { students: NUMBERS })).data.count, 9);
    const codes = (await t('POST', '/api/teacher/school/codes', { mode: 'missing' })).data.codes;
    const codeOf = (g, c, n) => codes.find((x) => x.grade === g && x.class === c && x.number === n).code;

    const made = await t('POST', '/api/teacher/groups', { title: '1학년 자유학기', year: 2027, terms: 2, grade: 1 });
    assert.equal(made.status, 200);
    const G = `/api/teacher/groups/${made.data.key}`;
    // 이름이 든 명부, 이름으로 들어오는 방식은 여전히 거절
    assert.equal((await t('PUT', `${G}/setup`, { csv: '학년,반,번호,이름\n1,1,1,김하늘' })).status, 400);
    assert.equal((await t('PUT', `${G}/setup`, { settings: { authMode: 'NAME' } })).status, 400);
    assert.equal((await t('PUT', `${G}/setup`, { settings: { authMode: 'PIN' } })).status, 400);

    assert.equal((await t('PUT', `${G}/setup`, { cohorts: [{ name: 'A', classes: [1, 2] }, { name: 'B', classes: [3, 4] }] })).status, 200);
    const saved = await t('PUT', `${G}/setup`, { programs: { 주제선택: TOPICS, 진로탐색: CAREERS } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.slots, 12); // (주제선택 2 + 진로탐색 1) × 2기 × 2반

    let g = (await t('GET', G)).data;
    assert.equal(g.group.settings.authMode, 'SCHOOL');
    assert.equal(g.roster.count, 8); // 2학년은 대상이 아니다
    assert.ok(g.rounds.every((r) => r.students === 4));
    assert.ok(g.checks.every((c) => c.ok), JSON.stringify(g.checks));
    assert.equal((await t('GET', '/api/teacher/rounds')).data.groups[0].students, 8);
    // 전입생: 학교 설정에 학번을 더하면 준비 단계의 묶음 명부가 따라온다
    await t('PUT', '/api/teacher/school/numbers', { students: [...NUMBERS, { grade: 1, class: 4, number: 3 }] });
    g = (await t('GET', G)).data;
    assert.equal(g.roster.count, 9);
    assert.equal(g.rounds.filter((r) => r.students === 5).length, 6); // B반 시간대만 5명
    await t('PUT', '/api/teacher/school/numbers', { students: NUMBERS });
    g = (await t('GET', G)).data;
    assert.ok(g.rounds.every((r) => r.students === 4));
    for (const r of g.rounds) assert.equal((await t('POST', `/api/teacher/rounds/${r.id}/open`, {})).status, 200, r.slotLabel);

    // 학생: 학교 공통 화면에 코드만 넣고 들어와 묶음 화면으로
    const school = (await t('GET', '/api/teacher/rounds')).data.schoolUrl.split('/s/')[1];
    const a = session();
    assert.equal((await a('POST', '/api/student/portal/login', { slug: school, code: codeOf(1, 1, 1) })).status, 200);
    const pub = (await a('GET', `/api/public/groups/${made.data.key}`)).data;
    assert.equal(pub.codeOnly, true);
    assert.equal((await a('POST', '/api/student/enter', { slug: pub.loginSlug })).status, 200);
    let view = (await a('GET', `/api/student/group/${made.data.key}`)).data;
    assert.equal(view.slots.length, 6); // A반의 여섯 칸만
    assert.equal(view.student.name, '');
    assert.deepEqual(view.slots.map((x) => x.label), ['1기 주제선택 월2,3', '1기 주제선택 수5,6', '1기 진로탐색 수2,3', '2기 주제선택 월2,3', '2기 주제선택 수5,6', '2기 진로탐색 수2,3']);
    const pick = (slot, name) => ({ slug: view.slots[slot].slug, programId: view.slots[slot].programs.find((p) => p.name === name).id });
    let res = (await a('POST', `/api/student/group/${made.data.key}/apply`, { requestId: rid(), picks: [pick(0, '축구'), pick(2, '목공')] })).data;
    assert.ok(res.outcomes.every((o) => o.ok), JSON.stringify(res.outcomes));
    // 같은 영역에서 1기에 고른 프로그램은 2기에 다시 고를 수 없다
    res = (await a('POST', `/api/student/group/${made.data.key}/apply`, { requestId: rid(), picks: [pick(3, '축구')] })).data;
    assert.equal(res.outcomes[0].ok, false);
    res = (await a('POST', `/api/student/group/${made.data.key}/apply`, { requestId: rid(), picks: [pick(3, '밴드'), pick(5, '요리')] })).data;
    assert.ok(res.outcomes.every((o) => o.ok), JSON.stringify(res.outcomes));

    // B반 학생은 자기 반 시간대만, 모집 주소로 바로 와서 코드만 넣어도 된다
    const b = session();
    assert.equal((await b('POST', '/api/student/login', { slug: pub.loginSlug, code: codeOf(1, 3, 2) })).status, 200);
    const vb = (await b('GET', `/api/student/group/${made.data.key}`)).data;
    assert.equal(vb.slots.length, 6);
    assert.ok(vb.slots[0].label.includes('월5,6'));
    // 대상이 아닌 2학년, 틀린 코드는 못 들어온다
    assert.equal((await session()('POST', '/api/student/login', { slug: pub.loginSlug, code: codeOf(2, 1, 1) })).status, 403);
    assert.equal((await session()('POST', '/api/student/login', { slug: pub.loginSlug, code: 'ZZZZ-ZZZZ' })).status, 401);
    assert.equal((await session()('GET', `/api/student/group/${made.data.key}`)).status, 401);

    // 마감 → 배정 → 공개: 못 잡은 칸은 남은 자리로, 같은 영역 겹침 없이
    for (const r of g.rounds) assert.equal((await t('POST', `/api/teacher/rounds/${r.id}/close`, {})).status, 200);
    assert.equal((await t('POST', `${G}/allocate`, {})).status, 200);
    const table = (await t('GET', `${G}/table`)).data;
    assert.equal(table.rows.length, 8);
    assert.ok(table.rows.every((x) => x.name === ''));
    for (const row of table.rows) {
      assert.equal(Object.keys(row.programs).length, 6);
      for (const k of ['주제선택 1', '주제선택 2', '진로탐색']) assert.notEqual(row.programs[`1기 ${k}`], row.programs[`2기 ${k}`]);
    }
    assert.equal(table.lessons.length, 48); // 8명 × 6칸
    assert.deepEqual(Object.keys(table.lessons[0]), ['term', 'area', 'time', 'cohort', 'program', 'place', 'capacity', 'grade', 'class', 'number', 'name']);
    const one = table.lessons.find((x) => x.class === 3 && x.number === 1 && x.term === 2 && x.area === '진로탐색');
    assert.deepEqual([one.time, one.cohort, one.capacity, one.name], ['월2,3', 'B', 2, '']);
    const me = table.rows.find((x) => x.class === 1 && x.number === 1);
    assert.equal(me.programs['1기 주제선택 1'], '축구');
    assert.equal(me.programs['2기 주제선택 1'], '밴드');
    g = (await t('GET', G)).data;
    for (const r of g.rounds) {
      const d = (await t('GET', `/api/teacher/rounds/${r.id}`)).data;
      assert.equal((await t('POST', `/api/teacher/rounds/${r.id}/publish`, { runId: d.run.id })).status, 200);
    }
    view = (await a('GET', `/api/student/group/${made.data.key}`)).data;
    assert.ok(view.slots.every((x) => x.result && x.result.programName));

    // 서버 어디에도 이름이 없다
    assert.equal(app.db.get("SELECT COUNT(*) AS n FROM students WHERE name <> ''").n, 0);
    assert.equal(app.db.get("SELECT COUNT(*) AS n FROM school_students WHERE name <> ''").n, 0);
    assert.equal(app.db.get('SELECT roster FROM groups').roster, '[]');
  } finally { close(); }
});

test('이름을 받는 서버: 묶음의 입장 방법을 학교 신청코드로 바꾸면 명부는 학교 학번을 쓰고, 따로 올린 명부는 받지 않는다', async () => {
  const { t, close } = await setup({});
  try {
    await t('PUT', '/api/teacher/school/roster', { csv: '학년,반,번호,이름\n1,1,1,김하늘\n1,1,2,이바다\n1,2,1,박구름' });
    const { key } = (await t('POST', '/api/teacher/groups', { title: '자유학기', year: 2027, terms: 2, grade: 1 })).data;
    const G = `/api/teacher/groups/${key}`;
    assert.equal((await t('GET', G)).data.group.settings.authMode, 'NAME'); // 처음은 예전 그대로
    assert.equal((await t('PUT', `${G}/setup`, { settings: { authMode: 'SCHOOL' } })).status, 200);
    assert.equal((await t('GET', G)).data.roster.count, 3);
    assert.equal((await t('PUT', `${G}/setup`, { csv: '학년,반,번호,이름\n1,1,1,김하늘' })).status, 400);
    assert.equal((await t('PUT', `${G}/setup`, { settings: { authMode: 'NAME' } })).status, 200);
    assert.equal((await t('GET', G)).data.roster.count, 0);
  } finally { close(); }
});

test('기마다 이름이 다른 수업과 중복 불가: 서로 고른 프로그램은 이름이 달라도, 영역이 달라도 함께 듣지 못한다. 이름만 적은 수업도 저장된다', async () => {
  const { t, session, close } = await setup({ codeOnly: true });
  try {
    await t('PUT', '/api/teacher/school/numbers', { students: [1, 2, 3, 4].map((n) => ({ grade: 1, class: 1, number: n })) });
    const codes = (await t('POST', '/api/teacher/school/codes', { mode: 'missing' })).data.codes;
    const { key } = (await t('POST', '/api/teacher/groups', { title: '자유학기', year: 2027, terms: 2, grade: 1 })).data;
    const G = `/api/teacher/groups/${key}`;
    const row = (term, name, time, clash = []) => ({ term, name, time, capacity: 4, clash });
    // 주제선택1(월): 1기·2기 이름만 다른 같은 수업 → 묶음. 주제선택2(수)의 "뉴스포츠 심화"도 같은 묶음. 진로탐색의 "스포츠 진로"도 같은 묶음
    const topics = [
      // 한쪽에서만 골라도 되고(뉴스포츠 1기 → 2기·심화), 건너 건너 이어져도 한 묶음이다(스포츠 진로 → 뉴스포츠 심화). 없는 이름·자기 자신은 지워진다
      row(1, '뉴스포츠 1기', '월2,3', ['뉴스포츠 2기', '뉴스포츠 심화', '없는 프로그램', '뉴스포츠 1기']), row(2, '뉴스포츠 2기', '월2,3'), row(1, '과학 1기', '월2,3', ['과학 2기']), row(2, '과학 2기', '월2,3', ['과학 1기']), row(0, '보드게임', '월2,3'),
      row(1, '뉴스포츠 심화', '수5,6'), row(1, '미술', '수5,6'), row(2, '연극', '수5,6'), row(2, '독서', '수5,6'),
    ];
    const careers = [row(1, '스포츠 진로', '화5,6', ['뉴스포츠 심화']), row(1, '목공', '화5,6'), row(2, '요리', '화5,6'), row(2, '창업', '화5,6')];
    const PACK = { '뉴스포츠 1기': '뉴스포츠', '뉴스포츠 2기': '뉴스포츠', '뉴스포츠 심화': '뉴스포츠', '스포츠 진로': '뉴스포츠', '과학 1기': '과학', '과학 2기': '과학' };
    // 잘못된 기, 같은 기에 두 번 적은 수업은 거절
    assert.equal((await t('PUT', `${G}/setup`, { programs: { 주제선택: [row(3, '축구', '월2,3')] } })).status, 400);
    assert.equal((await t('PUT', `${G}/setup`, { programs: { 주제선택: [row(0, '축구', '월2,3'), row(2, '축구', '월2,3')] } })).status, 400);
    const saved = await t('PUT', `${G}/setup`, { programs: { 주제선택: topics, 진로탐색: careers } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.slots, 6);
    assert.equal((await t('PUT', `${G}/setup`, { terms: 1 })).status, 400); // 2기 수업이 남아 있으면 기 수를 줄이지 못한다
    // 이름만 적은 수업: 저장은 되지만 시간대에는 들어가지 않고, 접수 전 점검에 걸린다
    const draftOnly = await t('PUT', `${G}/setup`, { programs: { 진로탐색: [...careers, { name: '아직 미정', term: 1 }, { name: '시간만', term: 2, time: '화5,6' }] } });
    assert.equal(draftOnly.status, 200, JSON.stringify(draftOnly.data));
    assert.equal(draftOnly.data.slots, 6);
    let g0 = (await t('GET', G)).data;
    assert.ok(g0.checks.some((c) => !c.ok && c.text === '요일·교시나 정원이 빠진 수업 2개'), JSON.stringify(g0.checks));
    assert.deepEqual(g0.group.programs['진로탐색'][4], { name: '아직 미정', time: '', cohort: '전체', term: 1, capacity: null, place: '', description: '', clash: [] });
    assert.equal((await t('POST', `/api/teacher/rounds/${g0.rounds[0].id}/open`, {})).status, 200); // 시간대 하나는 따로 열 수 있지만
    await t('POST', `/api/teacher/rounds/${g0.rounds[0].id}/pause`, {});
    await t('PUT', `${G}/setup`, { programs: { 진로탐색: careers } });
    const g = (await t('GET', G)).data;
    assert.ok(g.checks.every((c) => c.ok), JSON.stringify(g.checks));
    assert.deepEqual(g.group.programs['주제선택'][0], { name: '뉴스포츠 1기', time: '월2,3', cohort: '전체', term: 1, capacity: 4, place: '', description: '', clash: ['뉴스포츠 2기', '뉴스포츠 심화'] });
    for (const r of g.rounds) await t('POST', `/api/teacher/rounds/${r.id}/open`, {});

    const school = (await t('GET', '/api/teacher/rounds')).data.schoolUrl.split('/s/')[1];
    const a = session();
    await a('POST', '/api/student/portal/login', { slug: school, code: codes[0].code });
    await a('POST', '/api/student/enter', { slug: (await a('GET', `/api/public/groups/${key}`)).data.loginSlug });
    const view = (await a('GET', `/api/student/group/${key}`)).data;
    const names = (i) => view.slots[i].programs.map((p) => p.name);
    assert.deepEqual(view.slots.map((x) => x.label), ['1기 주제선택 월2,3', '1기 주제선택 수5,6', '1기 진로탐색 화5,6', '2기 주제선택 월2,3', '2기 주제선택 수5,6', '2기 진로탐색 화5,6']);
    assert.deepEqual(names(0), ['뉴스포츠 1기', '과학 1기', '보드게임']); // 기마다 그 기의 수업만
    assert.deepEqual(names(3), ['뉴스포츠 2기', '과학 2기', '보드게임']);
    const dk = (i, n) => view.slots[i].programs.find((p) => p.name === n).dk;
    assert.equal(dk(0, '뉴스포츠 1기'), dk(3, '뉴스포츠 2기'));
    assert.equal(dk(0, '뉴스포츠 1기'), dk(2, '스포츠 진로'));
    assert.notEqual(dk(0, '과학 1기'), dk(0, '뉴스포츠 1기'));
    let n = 0;
    const apply = async (i, name) => (await a('POST', `/api/student/group/${key}/apply`, { requestId: `dup-test-${String(++n).padStart(4, '0')}`, picks: [{ slug: view.slots[i].slug, programId: view.slots[i].programs.find((p) => p.name === name).id }] })).data.outcomes[0];
    assert.equal((await apply(0, '뉴스포츠 1기')).ok, true);
    for (const [i, name] of [[3, '뉴스포츠 2기'], [1, '뉴스포츠 심화'], [2, '스포츠 진로']]) {
      const o = await apply(i, name);
      assert.equal(o.code, 'SEAT_DUPLICATE', name);
      assert.match(o.message, /중복해서 들을 수 없습니다/);
    }
    assert.equal((await apply(3, '과학 2기')).ok, true); // 묶음이 다르면 된다
    assert.equal((await apply(0, '과학 1기')).code, 'SEAT_DUPLICATE'); // 옮기려 해도 2기에 잡은 '과학 2기'와 겹친다
    assert.equal((await apply(0, '보드게임')).ok, true); // 옮기면 묶음이 풀려
    assert.equal((await apply(2, '스포츠 진로')).ok, true); // 이제 고를 수 있다

    // 배정: 남은 학생도 중복 불가 묶음을 지켜 채운다
    for (const r of g.rounds) await t('POST', `/api/teacher/rounds/${r.id}/close`, {});
    const done = await t('POST', `${G}/allocate`, {});
    assert.equal(done.status, 200);
    assert.equal(done.data.forced, 0);
    const pack = new Map([...topics, ...careers].map((p) => [p.name, PACK[p.name] || p.name]));
    const table = (await t('GET', `${G}/table`)).data;
    for (const s of table.rows) {
      const got = Object.values(s.programs).map((p) => pack.get(p));
      assert.equal(got.length, 6);
      assert.equal(new Set(got).size, 6, JSON.stringify(s.programs));
    }
  } finally { close(); }
});


test('자유학기를 끈 사이트: 새 묶음을 만들 수 없고, 선생님 화면에도 알린다', async () => {
  const { t, close } = await setup({ codeOnly: true, freeSemester: false });
  try {
    assert.equal((await t('GET', '/api/teacher/me')).data.teacher.freeSemester, false);
    const r = await t('POST', '/api/teacher/groups', { title: '자유학기', year: 2027, terms: 2, grade: 1 });
    assert.equal(r.status, 403);
    assert.match(JSON.stringify(r.data), /FREE_SEMESTER_OFF/);
  } finally { close(); }
});

test('안내문을 반마다 따로: A반 학생은 A반 글, B반 학생은 B반 글만 보고, 누구인지 모르면 아무 글도 보이지 않는다', async () => {
  const { t, session, close } = await setup({ codeOnly: true });
  try {
    await t('PUT', '/api/teacher/school/numbers', { students: NUMBERS });
    const codes = (await t('POST', '/api/teacher/school/codes', { mode: 'missing' })).data.codes;
    const codeOf = (g, c, n) => codes.find((x) => x.grade === g && x.class === c && x.number === n).code;
    const made = await t('POST', '/api/teacher/groups', { title: '1학년 자유학기', year: 2027, terms: 2, grade: 1 });
    const G = `/api/teacher/groups/${made.data.key}`;
    await t('PUT', `${G}/setup`, { cohorts: [{ name: 'A', classes: [1, 2] }, { name: 'B', classes: [3, 4] }] });
    await t('PUT', `${G}/setup`, { programs: { 주제선택: TOPICS, 진로탐색: CAREERS } });
    const base = { authMode: 'SCHOOL', deviceLock: false, openAt: null, deadlineAt: null, contact: '' };
    const school = (await t('GET', '/api/teacher/rounds')).data.schoolUrl.split('/s/')[1];
    const seen = async (g, c, n) => {
      const s = session();
      assert.equal((await s('POST', '/api/student/portal/login', { slug: school, code: codeOf(g, c, n) })).status, 200);
      const before = (await s('GET', `/api/public/groups/${made.data.key}`)).data;
      await s('POST', '/api/student/enter', { slug: before.loginSlug });
      return [before.notice, (await s('GET', `/api/public/groups/${made.data.key}`)).data.notice];
    };

    // 두 반 같이: 모두 같은 글
    assert.equal((await t('PUT', `${G}/setup`, { settings: { ...base, notice: '모두에게', notices: null } })).status, 200);
    assert.deepEqual(await seen(1, 1, 1), ['모두에게', '모두에게']);
    assert.deepEqual(await seen(1, 3, 1), ['모두에게', '모두에게']);
    assert.equal((await session()('GET', `/api/public/groups/${made.data.key}`)).data.notice, '모두에게');

    // 반마다 따로
    const split = await t('PUT', `${G}/setup`, { settings: { ...base, notice: '모두에게', notices: { A: 'A반만 보는 글', B: 'B반만 보는 글', 없는반: '버려진다' } } });
    assert.equal(split.status, 200, JSON.stringify(split.data));
    const g = (await t('GET', G)).data;
    assert.deepEqual(g.group.settings.notices, { A: 'A반만 보는 글', B: 'B반만 보는 글' });
    assert.deepEqual(await seen(1, 1, 1), ['A반만 보는 글', 'A반만 보는 글']);
    assert.deepEqual(await seen(1, 4, 2), ['B반만 보는 글', 'B반만 보는 글']);
    assert.equal((await session()('GET', `/api/public/groups/${made.data.key}`)).data.notice, ''); // 누구인지 모르면 어느 반 글도 내주지 않는다

    // 한 반만 안내: 다른 반 칸은 비워 둔다
    assert.equal((await t('PUT', `${G}/setup`, { settings: { ...base, notice: '', notices: { A: 'A반만 보는 글', B: '' } } })).status, 200);
    assert.deepEqual(await seen(1, 2, 1), ['A반만 보는 글', 'A반만 보는 글']);
    assert.deepEqual(await seen(1, 3, 2), ['', '']);
    // 길이 제한은 반마다 그대로
    assert.equal((await t('PUT', `${G}/setup`, { settings: { ...base, notice: '', notices: { A: '가'.repeat(601), B: '' } } })).status, 400);
    // 다시 「두 반 같이」로 돌리면 한 글로 돌아온다
    assert.equal((await t('PUT', `${G}/setup`, { settings: { ...base, notice: '다시 모두에게', notices: null } })).status, 200);
    assert.deepEqual(await seen(1, 3, 2), ['다시 모두에게', '다시 모두에게']);
  } finally { close(); }
});
