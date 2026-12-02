'use strict';
/* 학기 초 시나리오: 학교 공통 명단 · 생활기록부 이름 검사 · 미리 배정 · 출석부 · 가정통신문 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/server');

async function boot() {
  const app = createApp({ dbPath: ':memory:' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const client = () => {
    let cookie = '';
    return async (method, p, body) => {
      const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
      const set = res.headers.getSetCookie();
      if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
      const buf = Buffer.from(await res.arrayBuffer());
      let data; try { data = JSON.parse(buf.toString('utf8')); } catch { data = buf; }
      return { status: res.status, data, type: res.headers.get('content-type') || '' };
    };
  };
  return { app, client, stop: () => { app.server.closeAllConnections(); app.server.close(); } };
}
let seq = 0;
async function teacher(ctx) {
  const t = ctx.client();
  seq++;
  await t('POST', '/api/teacher/signup', { schoolName: '가상중', name: '김교사', loginId: `termt${seq}`, password: 'term-test-pw-1' });
  return t;
}

test('학교 공통 명단: 한 번 넣고 다시 바꾸고 지운다(다른 학교는 못 본다)', async () => {
  const ctx = await boot();
  try {
    const t = await teacher(ctx);
    assert.deepEqual((await t('GET', '/api/teacher/school/roster')).data, { students: [] });
    const csv = '학년,반,번호,이름\n1,1,1,김하늘\n1,1,2,이바다\n1,2,1,박나래\n2,1,1,최도윤';
    assert.equal((await t('PUT', '/api/teacher/school/roster', { csv })).data.count, 4);
    assert.deepEqual((await t('GET', '/api/teacher/school/roster')).data.students.map((s) => s.name), ['김하늘', '이바다', '박나래', '최도윤']);
    assert.equal((await t('PUT', '/api/teacher/school/roster', { csv: '학년,반,번호,이름\n1,1,1,김하늘\n1,1,1,중복' })).status, 400);
    const other = await teacher(ctx);
    assert.equal((await other('GET', '/api/teacher/school/roster')).data.students.length, 0);
    assert.equal((await ctx.client()('GET', '/api/teacher/school/roster')).status, 401);
    await t('POST', '/api/teacher/school/roster/clear', {});
    assert.equal((await t('GET', '/api/teacher/school/roster')).data.students.length, 0);
  } finally { ctx.stop(); }
});

test('생활기록부 이름 검사: 영문 이름은 막고, 일반화된 명사(AI·SNS 등)는 허용, 학교 설정으로 끌 수 있다', async () => {
  const ctx = await boot();
  try {
    const t = await teacher(ctx);
    assert.equal((await t('GET', '/api/teacher/school/settings')).data.recordNames, true); // 기본은 켜짐
    const { id } = (await t('POST', '/api/teacher/rounds', { title: '동아리', year: 2026 })).data;
    const put = (names) => t('PUT', `/api/teacher/rounds/${id}/programs`, { programs: names.map((name) => ({ name, target: 1 })) });
    const blocked = await put(['코딩 동아리', 'Coding Club']);
    assert.equal(blocked.status, 400);
    assert.equal(blocked.data.error.code, 'RECORD_NAME');
    assert.deepEqual(blocked.data.error.names, ['Coding Club']);
    assert.equal((await put(['AI 코딩반', 'SNS 기자단', 'UCC 제작반'])).status, 200);
    assert.equal((await put(['K-POP 댄스'])).status, 400); // POP 은 되지만 K 는 남는다
    await t('PUT', '/api/teacher/school/settings', { recordNames: false });
    assert.equal((await put(['Coding Club'])).status, 200); // 학업성적관리위원회 심의를 거쳐 끈 경우
  } finally { ctx.stop(); }
});

test('미리 배정(추첨): 정원보다 희망이 많아도 미리 배정한 학생은 그 프로그램에 들어가고, 다른 것은 고를 수 없다', async () => {
  const ctx = await boot();
  try {
    const t = await teacher(ctx);
    const { id } = (await t('POST', '/api/teacher/rounds', { title: '스포츠클럽', year: 2026 })).data;
    const R = `/api/teacher/rounds/${id}`;
    const csv = '학년,반,번호,이름\n' + Array.from({ length: 6 }, (_, i) => `1,1,${i + 1},학생${i + 1}`).join('\n');
    await t('PUT', `${R}/bundle`, { csv, programs: [{ name: '축구', target: 2 }, { name: '탁구', target: 2 }, { name: '줄넘기', target: 2 }] });
    await t('PUT', `${R}/auth`, { authMode: 'NAME' });
    let d = (await t('GET', R)).data;
    const soccer = d.programs.find((p) => p.name === '축구').id;
    const pong = d.programs.find((p) => p.name === '탁구').id;
    const s6 = d.students.find((s) => s.number === 6).id;
    // 정원보다 많이 미리 배정할 수는 없다
    assert.equal((await t('PUT', `${R}/preassign`, { items: d.students.slice(0, 3).map((s) => ({ studentId: s.id, programId: soccer })) })).status, 400);
    assert.equal((await t('PUT', `${R}/preassign`, { items: [{ studentId: s6, programId: soccer }] })).status, 200);
    d = (await t('GET', R)).data;
    assert.deepEqual(d.preassign, [{ studentId: s6, programId: soccer }]);
    assert.equal(d.restrictions.length, 0); // 교사가 정한 제한 목록에는 섞이지 않는다
    await t('POST', `${R}/open`, {});
    d = (await t('GET', R)).data;
    const app6 = d.students.find((s) => s.id === s6).app;
    assert.deepEqual([app6.prefs, app6.note], [[soccer], '미리 배정']); // 접수 시작 때 신청으로 들어갔다
    const slug = d.joinUrl.split('/r/')[1];
    // 미리 배정된 학생은 다른 프로그램을 고를 수 없다
    const s = ctx.client();
    await s('POST', '/api/student/login', { slug, grade: 1, class: 1, number: 6, name: '학생6' });
    assert.deepEqual((await s('GET', '/api/student/me')).data.programs.map((p) => p.name), ['축구']);
    assert.equal((await s('POST', '/api/student/application', { prefs: [pong], requestId: 'pre-try-01', baseVersion: app6.version })).status, 400);
    // 나머지 다섯 명이 모두 축구를 1지망으로 내도, 6번은 반드시 축구
    for (let n = 1; n <= 5; n++) {
      const c = ctx.client();
      await c('POST', '/api/student/login', { slug, grade: 1, class: 1, number: n, name: `학생${n}` });
      await c('POST', '/api/student/application', { prefs: [soccer, pong], requestId: `pre-lot-${n}0`, baseVersion: 0 });
    }
    await t('POST', `${R}/close`, {});
    const al = await t('POST', `${R}/allocate`, {});
    assert.equal(al.status, 200, JSON.stringify(al.data));
    d = (await t('GET', R)).data;
    assert.equal(d.students.find((x) => x.id === s6).result.programId, soccer);
    assert.equal(d.run.verification.ok, true);
  } finally { ctx.stop(); }
});

test('미리 배정(선착순): 접수 시작과 함께 자리를 먼저 잡아 남은 자리가 줄어든다', async () => {
  const ctx = await boot();
  try {
    const t = await teacher(ctx);
    const { id } = (await t('POST', '/api/teacher/rounds', { title: '선착순', year: 2026 })).data;
    const R = `/api/teacher/rounds/${id}`;
    await t('PUT', `${R}/bundle`, { csv: '학년,반,번호,이름\n1,1,1,선수\n1,1,2,일반', programs: [{ name: '축구', target: 1 }, { name: '탁구', target: 1 }] });
    await t('PUT', `${R}/mode`, { mode: 'FCFS' });
    let d = (await t('GET', R)).data;
    const soccer = d.programs.find((p) => p.name === '축구').id;
    await t('PUT', `${R}/preassign`, { items: [{ studentId: d.students.find((s) => s.name === '선수').id, programId: soccer }] });
    await t('POST', `${R}/open`, {});
    d = (await t('GET', R)).data;
    const c = ctx.client();
    await c('POST', '/api/student/login', { slug: d.joinUrl.split('/r/')[1], grade: 1, class: 1, number: 2, name: '일반' });
    const r = await c('POST', `/api/student/group/${d.round.groupKey}/apply`, { picks: [{ slug: d.joinUrl.split('/r/')[1], programId: soccer }], requestId: 'fcfspre01' });
    assert.equal(r.data.outcomes[0].ok, false); // 선수가 이미 자리를 잡았다
  } finally { ctx.stop(); }
});

test('출석부: 배정 뒤 프로그램마다 PDF·CSV, 시수·날짜를 정한다', async () => {
  const ctx = await boot();
  try {
    const t = await teacher(ctx);
    const { id } = (await t('POST', '/api/teacher/rounds', { title: '동아리', year: 2026 })).data;
    const R = `/api/teacher/rounds/${id}`;
    await t('PUT', `${R}/bundle`, { csv: '학년,반,번호,이름\n1,1,1,김하늘\n1,1,2,이바다', programs: [{ name: '축구', target: 1 }, { name: '탁구', target: 1 }] });
    await t('PUT', `${R}/auth`, { authMode: 'NAME' });
    assert.equal((await t('GET', `${R}/attendance`)).status, 409); // 배정 전
    await t('POST', `${R}/open`, {});
    await t('POST', `${R}/close`, {});
    await t('POST', `${R}/allocate`, { includeUnsubmitted: true });
    const pdf = await t('GET', `${R}/attendance?sessions=34&dates=3/10,3/17&blank=3&teacher=${encodeURIComponent('김교사')}`);
    assert.equal(pdf.status, 200);
    assert.match(pdf.type, /application\/pdf/);
    assert.equal(pdf.data.subarray(0, 5).toString(), '%PDF-');
    const csv = await t('GET', `${R}/attendance?format=csv&sessions=17&dates=3/10`);
    const text = csv.data.toString('utf8');
    assert.match(text, /3\/10/);
    assert.match(text, /17차시/);
    assert.ok(text.includes('김하늘') && text.includes('이바다'));
    assert.equal((await t('GET', `${R}/attendance?sessions=0`)).status, 400);
    assert.equal((await t('GET', `${R}/attendance?sessions=81`)).status, 400);
    const other = await teacher(ctx);
    assert.equal((await other('GET', `${R}/attendance`)).status, 404);
  } finally { ctx.stop(); }
});

test('가정통신문: 동의서와 신청 안내문(QR·일정) PDF', async () => {
  const ctx = await boot();
  try {
    const t = await teacher(ctx);
    const { id } = (await t('POST', '/api/teacher/rounds', { title: '동아리', year: 2026 })).data;
    await t('PUT', `/api/teacher/rounds/${id}/settings`, { title: '동아리', year: 2026, contact: '', deadlineAt: '2026-03-12T08:00:00.000Z', openAt: '2026-03-10T07:00:00.000Z', allowNoPref: false });
    for (const kind of ['consent', 'apply']) {
      const r = await t('GET', `/api/teacher/notice/${kind}?no=2026-12&dept=${encodeURIComponent('교육과정부')}&tel=02-000-0000&date=${encodeURIComponent('2026. 3. 2.')}`);
      assert.equal(r.status, 200, kind);
      assert.equal(r.data.subarray(0, 5).toString(), '%PDF-');
    }
    assert.equal((await t('GET', '/api/teacher/notice/other')).status, 404);
    assert.equal((await ctx.client()('GET', '/api/teacher/notice/consent')).status, 401);
  } finally { ctx.stop(); }
});

test('가정통신문 한글 파일(.hwpx): 한글이 여는 묶음 구조, 안내문에는 QR 그림, 특수문자는 안전하게', async () => {
  const ctx = await boot();
  try {
    const t = await teacher(ctx);
    // 모집 이름에 XML 특수문자를 넣어도 문서가 깨지지 않아야 한다
    const { id } = (await t('POST', '/api/teacher/rounds', { title: '동아리 <특별> & 체육', year: 2026 })).data;
    await t('PUT', `/api/teacher/rounds/${id}/settings`, { title: '동아리 <특별> & 체육', year: 2026, contact: '', deadlineAt: '2026-03-12T08:00:00.000Z', openAt: '2026-03-10T07:00:00.000Z', allowNoPref: false });
    const names = (buf) => {
      // 무압축 zip 의 파일 이름들을 순서대로 읽는다
      const out = []; let i = 0;
      while (i + 30 <= buf.length && buf.readUInt32LE(i) === 0x04034b50) {
        const size = buf.readUInt32LE(i + 18), nlen = buf.readUInt16LE(i + 26), xlen = buf.readUInt16LE(i + 28);
        out.push({ name: buf.toString('utf8', i + 30, i + 30 + nlen), data: buf.subarray(i + 30 + nlen + xlen, i + 30 + nlen + xlen + size) });
        i += 30 + nlen + xlen + size;
      }
      return out;
    };
    for (const kind of ['consent', 'apply']) {
      const r = await t('GET', `/api/teacher/notice/${kind}?format=hwpx&no=2026-12&dept=${encodeURIComponent('교육과정부 <A&B>')}`);
      assert.equal(r.status, 200, kind);
      assert.match(r.type, /application\/hwp\+zip/);
      const files = names(r.data);
      assert.equal(files[0].name, 'mimetype'); // 한글은 mimetype 이 맨 앞이어야 연다
      assert.equal(files[0].data.toString(), 'application/hwp+zip');
      const section = files.find((f) => f.name === 'Contents/section0.xml').data.toString('utf8');
      assert.ok(section.includes('가 정 통 신'));
      assert.ok(section.includes('교육과정부 &lt;A&amp;B&gt;')); // 특수문자는 글자로
      assert.ok(!section.includes('<A&B>'));
      const png = files.find((f) => f.name === 'BinData/image1.png');
      if (kind === 'apply') {
        assert.ok(png && png.data.subarray(1, 4).toString() === 'PNG', 'QR 그림');
        assert.ok(section.includes('binaryItemIDRef="image1"'));
        assert.ok(section.includes('동아리 &lt;특별&gt; &amp; 체육')); // 일정 표에 모집 이름
      } else assert.equal(png, undefined);
    }
  } finally { ctx.stop(); }
});

test('온라인 동의: 정한 학년은 본인 동의, 그 아래는 보호자 종이 동의를 교사가 체크해야 신청된다', async () => {
  const ctx = await boot();
  try {
    const t = await teacher(ctx);
    await t('PUT', '/api/teacher/school/roster', { csv: '학년,반,번호,이름\n1,1,1,일학년\n3,1,1,삼학년\n3,1,2,거부생' });
    await t('PUT', '/api/teacher/school/consent/settings', { on: true, selfGrade: 3 });
    const { id } = (await t('POST', '/api/teacher/rounds', { title: '동아리', year: 2026 })).data;
    const R = `/api/teacher/rounds/${id}`;
    await t('PUT', `${R}/bundle`, { csv: '학년,반,번호,이름\n1,1,1,일학년\n3,1,1,삼학년\n3,1,2,거부생', programs: [{ name: '축구', target: 1 }, { name: '탁구', target: 1 }, { name: '줄넘기', target: 1 }] });
    await t('PUT', `${R}/auth`, { authMode: 'NAME' });
    await t('POST', `${R}/open`, {});
    const d = (await t('GET', R)).data;
    const slug = d.joinUrl.split('/r/')[1];
    const pid = d.programs[0].id;
    const login = async (g, n, name) => { const c = ctx.client(); await c('POST', '/api/student/login', { slug, grade: g, class: 1, number: n, name }); return c; };

    // 3학년: 본인이 동의하면 신청된다
    const s3 = await login(3, 1, '삼학년');
    let me = (await s3('GET', '/api/student/me')).data;
    assert.deepEqual([me.consent.self, me.consent.agreed], [true, false]);
    assert.equal((await s3('POST', '/api/student/application', { prefs: [pid], requestId: 'consent-01', baseVersion: 0 })).data.error.code, 'CONSENT_REQUIRED');
    assert.equal((await s3('POST', '/api/student/consent', { agree: true })).data.consent.agreed, true);
    assert.equal((await s3('POST', '/api/student/application', { prefs: [pid], requestId: 'consent-02', baseVersion: 0 })).status, 200);
    // 거부하면 신청할 수 없다
    const r3 = await login(3, 2, '거부생');
    assert.equal((await r3('POST', '/api/student/consent', { agree: false })).data.consent.refused, true);
    assert.equal((await r3('POST', '/api/student/application', { prefs: [pid], requestId: 'consent-03', baseVersion: 0 })).status, 403);

    // 1학년(만 14세 미만): 학생이 스스로 동의할 수 없고, 교사가 종이 동의서를 체크해야 신청된다
    const s1 = await login(1, 1, '일학년');
    me = (await s1('GET', '/api/student/me')).data;
    assert.equal(me.consent.self, false);
    assert.equal((await s1('POST', '/api/student/consent', { agree: true })).data.error.code, 'GUARDIAN_REQUIRED');
    assert.equal((await s1('POST', '/api/student/application', { prefs: [pid], requestId: 'consent-04', baseVersion: 0 })).status, 403);
    assert.equal((await t('PUT', '/api/teacher/school/consent/paper', { keys: ['1-1-1'] })).data.added, 1);
    assert.equal((await s1('POST', '/api/student/application', { prefs: [pid], requestId: 'consent-05', baseVersion: 0 })).status, 200);
    // 명단에 없는 학번은 체크할 수 없고, 학생은 교사용 길을 못 쓴다
    assert.equal((await t('PUT', '/api/teacher/school/consent/paper', { keys: ['9-9-9'] })).status, 400);
    assert.equal((await s1('PUT', '/api/teacher/school/consent/paper', { keys: ['1-1-1'] })).status, 401);
    // 체크를 풀면 종이 동의가 지워진다
    assert.equal((await t('PUT', '/api/teacher/school/consent/paper', { keys: [] })).data.removed, 1);
    assert.equal((await s1('GET', '/api/student/me')).data.consent.agreed, false);
    // 현황은 우리 학교 것만
    const other = await teacher(ctx);
    assert.equal((await other('GET', '/api/teacher/school/consent')).data.records.length, 0);
    assert.equal((await t('GET', '/api/teacher/school/consent')).data.records.length, 2);
    // 끄면 예전처럼 동의 화면 없이 신청한다
    await t('PUT', '/api/teacher/school/consent/settings', { on: false, selfGrade: 3 });
    assert.equal((await s1('GET', '/api/student/me')).data.consent, null);
  } finally { ctx.stop(); }
});

test('온라인 동의: 선착순 신청도 동의 전에는 서버에서 막힌다', async () => {
  const ctx = await boot();
  try {
    const t = await teacher(ctx);
    await t('PUT', '/api/teacher/school/consent/settings', { on: true, selfGrade: 3 });
    const { id } = (await t('POST', '/api/teacher/rounds', { title: '선착순', year: 2026 })).data;
    const R = `/api/teacher/rounds/${id}`;
    await t('PUT', `${R}/bundle`, { csv: '학년,반,번호,이름\n3,1,1,삼학년', programs: [{ name: '축구', target: 1 }] });
    await t('PUT', `${R}/mode`, { mode: 'FCFS' });
    await t('POST', `${R}/open`, {});
    const d = (await t('GET', R)).data;
    const slug = d.joinUrl.split('/r/')[1];
    const c = ctx.client();
    await c('POST', '/api/student/login', { slug, grade: 3, class: 1, number: 1, name: '삼학년' });
    const view = (await c('GET', `/api/student/group/${d.round.groupKey}`)).data;
    assert.equal(view.consent.agreed, false);
    const pick = { picks: [{ slug, programId: d.programs[0].id }], requestId: 'fcfs-consent-1' };
    assert.equal((await c('POST', `/api/student/group/${d.round.groupKey}/apply`, pick)).data.error.code, 'CONSENT_REQUIRED');
    assert.equal((await c('POST', `/api/student/group/${d.round.groupKey}/apply-ranked`, { slug, prefs: [d.programs[0].id], requestId: 'fcfs-consent-2' })).data.error.code, 'CONSENT_REQUIRED');
    await c('POST', '/api/student/consent', { agree: true });
    assert.equal((await c('POST', `/api/student/group/${d.round.groupKey}/apply`, pick)).data.outcomes[0].ok, true);
  } finally { ctx.stop(); }
});
