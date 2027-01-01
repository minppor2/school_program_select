'use strict';
/* 자유학기 운영지원시스템 연동: 공개한 묶음의 배정을 학번만으로 보낸다. 이름과 연동 키는 밖으로 나가지 않는다 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApp } = require('../src/server');
const freesem = require('../src/freesem');

const KEY = 'fs_' + 'a'.repeat(43);

/** 가짜 자유학기 사이트: 받은 요청을 적어 두고, 정해 둔 대로 답한다 */
async function receiver(reply, wait = 0) {
  const got = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      got.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
      const out = req.headers.authorization !== `Bearer ${KEY}` ? [401, { error: '연동 키가 맞지 않습니다.' }]
        : req.method === 'GET' ? [200, { ok: true, school: '시험 중학교', year: 2027 }] : reply(body);
      setTimeout(() => { res.writeHead(out[0], { 'Content-Type': 'application/json' }); res.end(JSON.stringify(out[1])); }, req.method === 'POST' ? wait : 0);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { got, url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } };
}

async function setup(opts) {
  const app = createApp({ dbPath: ':memory:', codeOnly: true, freesemAllowLocal: true, freesemDelay: 30, freesemRetry: [20, 40], ...opts });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const session = () => {
    const jar = new Map();
    return async (method, p, body) => {
      const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Origin: base, Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') }, body: body ? JSON.stringify(body) : undefined });
      for (const c of res.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split('='); jar.set(k, v); }
      const text = await res.text();
      let data; try { data = JSON.parse(text); } catch { data = text; }
      return { status: res.status, data, text };
    };
  };
  return { session, close: () => { app.server.closeAllConnections(); app.server.close(); } };
}

/** 학교를 만들고, 두 시간대짜리 자유학기 묶음을 배정해 검토 단계까지 가져간다 */
async function bundle(t) {
  assert.equal((await t('POST', '/api/teacher/signup', { schoolName: '시험 중학교', name: '담당', loginId: 'link' + Math.random().toString(36).slice(2, 8), password: 'Tt!' + Math.random().toString(36).slice(2, 12) + '9x' })).status, 200);
  const students = [];
  for (let c = 1; c <= 2; c++) for (let n = 1; n <= 4; n++) students.push({ grade: 1, class: c, number: n });
  assert.equal((await t('PUT', '/api/teacher/school/numbers', { students })).status, 200);
  const key = (await t('POST', '/api/teacher/groups', { title: '자유학기', year: 2027, terms: 1, grade: 1 })).data.key;
  const prog = (name, time) => ({ name, time, cohort: '전체', term: 1, capacity: 4, place: '1층', clash: [] });
  const set = await t('PUT', `/api/teacher/groups/${key}/setup`, { programs: { 주제선택: [prog('가', '월2,3'), prog('나', '월2,3')], 진로탐색: [prog('다', '수2,3'), prog('라', '수2,3')] } });
  assert.equal(set.status, 200, JSON.stringify(set.data));
  return key;
}

test('주소 확인: https 만, 사설·내부 주소와 포트·경로는 거절한다', () => {
  assert.equal(freesem.normalizeBase('freesem.vercel.app'), 'https://freesem.vercel.app');
  assert.equal(freesem.normalizeBase(' https://freesem.vercel.app/ '), 'https://freesem.vercel.app');
  for (const bad of ['http://freesem.vercel.app', 'https://localhost', 'https://127.0.0.1', 'https://10.0.0.5', 'https://192.168.0.10', 'https://169.254.169.254', 'https://[::1]', 'https://[fd00::1]',
    'https://intranet', 'https://db.internal', 'https://freesem.vercel.app:8443', 'https://freesem.vercel.app/other', 'https://a:b@freesem.vercel.app', 'https://freesem.vercel.app/?x=1', 'ftp://freesem.vercel.app', '']) {
    assert.throws(() => freesem.normalizeBase(bad), freesem.LinkError, bad);
  }
  for (const ip of ['10.1.2.3', '127.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fc00::1', '::ffff:10.0.0.1', '2001:db8::1']) assert.equal(freesem.isPrivate(ip), true, ip);
  for (const ip of ['76.76.21.21', '8.8.8.8', '172.32.0.1', '2606:4700::1111']) assert.equal(freesem.isPrivate(ip), false, ip);
  assert.throws(() => freesem.cleanKey('fs_short'), freesem.LinkError);
  assert.equal(freesem.cleanKey(` ${KEY} `), KEY);
});

test('올린 사이트(시험 허용을 켜지 않음)에서는 이 컴퓨터 주소로 연결하지 않는다', async () => {
  const r = await receiver(() => [200, { ok: true }]);
  const { session, close } = await setup({ freesemAllowLocal: false });
  try {
    const t = session();
    await bundle(t);
    const put = await t('PUT', '/api/teacher/freesem', { url: r.url, key: KEY });
    assert.equal(put.status, 400);
    assert.equal(r.got.length, 0); // 요청이 나가지 않았다
  } finally { close(); r.close(); }
});

test('연결 확인 뒤에만 저장하고, 키는 어떤 응답에도 나오지 않는다. 주소를 바꾸면 키를 다시 넣어야 한다', async () => {
  const r = await receiver(() => [200, { ok: true, message: '반영' }]);
  const { session, close } = await setup();
  try {
    const t = session();
    const key = await bundle(t);
    assert.deepEqual((await t('GET', '/api/teacher/freesem')).data, { available: true, canEdit: true, url: '', keySet: false, updatedAt: null });
    assert.equal((await t('PUT', '/api/teacher/freesem', { url: r.url, key: 'fs_' + 'b'.repeat(43) })).status, 400); // 틀린 키 → 저장하지 않음
    assert.equal((await t('GET', '/api/teacher/freesem')).data.keySet, false);
    const put = await t('PUT', '/api/teacher/freesem', { url: r.url, key: KEY });
    assert.deepEqual([put.status, put.data.school, put.data.year], [200, '시험 중학교', 2027]);
    const seen = [put, await t('GET', '/api/teacher/freesem'), await t('GET', `/api/teacher/groups/${key}/freesem`), await t('GET', `/api/teacher/groups/${key}`), await t('GET', '/api/teacher/rounds')];
    for (const x of seen) assert.ok(!x.text.includes(KEY), '연동 키가 응답에 들어 있다');
    assert.equal(seen[1].data.keySet, true);
    assert.equal((await t('PUT', '/api/teacher/freesem', { url: r.url })).status, 200); // 같은 주소면 키를 다시 넣지 않아도 된다
    assert.equal((await t('PUT', '/api/teacher/freesem', { url: 'http://localhost:' + r.url.split(':').pop() })).status, 400); // 다른 주소 → 키 필요
    assert.equal((await t('POST', '/api/teacher/freesem/delete')).status, 200);
    assert.equal((await t('GET', '/api/teacher/freesem')).data.keySet, false);
  } finally { close(); r.close(); }
});

test('공개하면 저절로 묶음 전체가 나가고, 학번만 간다. 다시 보내기도 된다', async () => {
  const r = await receiver((body) => [200, { ok: true, message: `학생 8명 · 배정 ${body.rows.length}건 반영`, failed: ['1학년 2반 4번: 학생 명부에 없습니다.'] }]);
  const { session, close } = await setup();
  try {
    const t = session();
    const key = await bundle(t);
    assert.equal((await t('PUT', '/api/teacher/freesem', { url: r.url, key: KEY })).status, 200);
    const empty = await t('POST', `/api/teacher/groups/${key}/freesem`, {});
    assert.deepEqual([empty.status, empty.data.ok], [200, false]); // 배정 전에는 보낼 것이 없다
    assert.match(empty.data.text, /아직 배정한 시간대가 없습니다/);

    const rounds = (await t('GET', `/api/teacher/groups/${key}`)).data.rounds;
    assert.equal(rounds.length, 2);
    for (const x of rounds) assert.equal((await t('POST', `/api/teacher/rounds/${x.id}/open`, {})).status, 200);
    for (const x of rounds) assert.equal((await t('POST', `/api/teacher/rounds/${x.id}/close`, {})).status, 200);
    const alloc = await t('POST', `/api/teacher/groups/${key}/allocate`, {});
    assert.equal(alloc.status, 200, JSON.stringify(alloc.data));
    const before = r.got.length;
    // 배정 번호를 먼저 다 읽고 공개를 잇달아 한다: 「모두 공개」처럼 공개 사이에 틈이 없어야 한 번으로 모인다(PC가 느릴 때 시험이 흔들리지 않게)
    const runIds = [];
    for (const x of rounds) runIds.push((await t('GET', `/api/teacher/rounds/${x.id}`)).data.run.id);
    const pubs = await Promise.all(rounds.map((x, i) => t('POST', `/api/teacher/rounds/${x.id}/publish`, { runId: runIds[i] })));
    for (const pub of pubs) assert.equal(pub.status, 200, JSON.stringify(pub.data));
    await new Promise((res) => setTimeout(res, 400));
    const posts = r.got.slice(before).filter((x) => x.method === 'POST');
    assert.equal(posts.length, 1, '시간대 둘을 공개해도 전송은 한 번');
    const sent = posts[0];
    assert.deepEqual([sent.url, sent.auth, sent.body.year, sent.body.mode, sent.body.rows.length], ['/api/integrations/zzimkong', `Bearer ${KEY}`, 2027, 'apply', 16]);
    assert.deepEqual(Object.keys(sent.body.rows[0]).sort(), ['area', 'capacity', 'class', 'cohort', 'grade', 'number', 'place', 'program', 'term', 'time']); // 이름이 없다
    assert.ok(sent.body.rows.every((x) => x.grade === 1 && ['주제선택', '진로탐색'].includes(x.area) && ['월2,3', '수2,3'].includes(x.time) && x.capacity === 4 && x.place === '1층'));
    const slug = (await t('GET', '/api/teacher/privacy')).data.url.split('/privacy/')[1];
    assert.equal((await session()('GET', `/api/public/privacy/${slug}`)).data.sendsTo, r.url.replace('http://', '')); // 처리방침에 보내는 곳이 적힌다
    const last = (await t('GET', `/api/teacher/groups/${key}/freesem`)).data;
    assert.deepEqual([last.linked, last.last.ok, last.last.auto, last.last.rows, last.last.failed], [true, true, true, 16, ['1학년 2반 4번: 학생 명부에 없습니다.']]);

    const again = await t('POST', `/api/teacher/groups/${key}/freesem`, {});
    assert.deepEqual([again.status, again.data.ok, again.data.rows, again.data.auto], [200, true, 16, false]);
    const pre = await t('POST', `/api/teacher/groups/${key}/freesem`, { mode: 'preview' });
    assert.equal(r.got[r.got.length - 1].body.mode, 'preview');
    assert.equal(pre.data.ok, true);
    assert.equal((await t('GET', `/api/teacher/groups/${key}/freesem`)).data.last.auto, false); // 미리 보기는 기록을 바꾸지 않는다
  } finally { close(); r.close(); }
});

test('받는 쪽이 느려 전송이 가는 중에 다음 시간대를 공개해도, 마지막 전송에는 모든 시간대가 들어 있다', async () => {
  const r = await receiver((body) => [200, { ok: true, message: `배정 ${body.rows.length}건 반영` }], 300);
  const { session, close } = await setup();
  try {
    const t = session();
    const key = await bundle(t);
    assert.equal((await t('PUT', '/api/teacher/freesem', { url: r.url, key: KEY })).status, 200);
    const rounds = (await t('GET', `/api/teacher/groups/${key}`)).data.rounds;
    for (const x of rounds) await t('POST', `/api/teacher/rounds/${x.id}/open`, {});
    for (const x of rounds) await t('POST', `/api/teacher/rounds/${x.id}/close`, {});
    assert.equal((await t('POST', `/api/teacher/groups/${key}/allocate`, {})).status, 200);
    const before = r.got.length;
    const publish = async (x) => assert.equal((await t('POST', `/api/teacher/rounds/${x.id}/publish`, { runId: (await t('GET', `/api/teacher/rounds/${x.id}`)).data.run.id })).status, 200);
    await publish(rounds[0]);
    await new Promise((res) => setTimeout(res, 150)); // 첫 전송(8건)이 가는 중
    await publish(rounds[1]);
    await new Promise((res) => setTimeout(res, 1000));
    const posts = r.got.slice(before).filter((x) => x.method === 'POST');
    assert.deepEqual(posts.map((x) => x.body.rows.length), [8, 16]);
    assert.equal((await t('GET', `/api/teacher/groups/${key}/freesem`)).data.last.rows, 16);
  } finally { close(); r.close(); }
});

test('받는 쪽이 거절해도 공개는 그대로이고, 까닭을 교사에게 보여 준다', async () => {
  const r = await receiver(() => [409, { error: '학년도가 다릅니다. 자유학기 사이트는 2028학년도를 준비 중입니다.', problems: ['year'] }]);
  const { session, close } = await setup();
  try {
    const t = session();
    const key = await bundle(t);
    assert.equal((await t('PUT', '/api/teacher/freesem', { url: r.url, key: KEY })).status, 200);
    const rounds = (await t('GET', `/api/teacher/groups/${key}`)).data.rounds;
    for (const x of rounds) await t('POST', `/api/teacher/rounds/${x.id}/open`, {});
    for (const x of rounds) await t('POST', `/api/teacher/rounds/${x.id}/close`, {});
    await t('POST', `/api/teacher/groups/${key}/allocate`, {});
    for (const x of rounds) {
      const d = (await t('GET', `/api/teacher/rounds/${x.id}`)).data;
      assert.equal((await t('POST', `/api/teacher/rounds/${x.id}/publish`, { runId: d.run.id })).status, 200);
    }
    await new Promise((res) => setTimeout(res, 400));
    assert.ok((await t('GET', `/api/teacher/groups/${key}`)).data.rounds.every((x) => x.status === 'PUBLISHED'));
    const last = (await t('GET', `/api/teacher/groups/${key}/freesem`)).data.last;
    assert.deepEqual([last.ok, last.auto], [false, true]);
    assert.match(last.text, /학년도가 다릅니다/);
  } finally { close(); r.close(); }
});

test('체험 학교와 다른 학교는 쓸 수 없다', async () => {
  const r = await receiver(() => [200, { ok: true }]);
  const { session, close } = await setup();
  try {
    const demo = session();
    const demoKey = (await demo('POST', '/api/demo/start', { kind: 'free' })).data.group;
    assert.equal((await demo('GET', '/api/teacher/freesem')).data.available, false);
    assert.equal((await demo('PUT', '/api/teacher/freesem', { url: r.url, key: KEY })).status, 403);
    assert.equal((await demo('POST', `/api/teacher/groups/${demoKey}/freesem`, {})).status, 403);
    const a = session(), b = session();
    const key = await bundle(a);
    await bundle(b);
    assert.equal((await a('PUT', '/api/teacher/freesem', { url: r.url, key: KEY })).status, 200);
    assert.equal((await b('GET', '/api/teacher/freesem')).data.keySet, false); // 학교마다 따로
    assert.equal((await b('POST', `/api/teacher/groups/${key}/freesem`, {})).status, 404); // 남의 묶음
    assert.equal((await session()('GET', `/api/teacher/groups/${key}/freesem`)).status, 401);
    assert.equal(r.got.filter((x) => x.method === 'POST').length, 0);
  } finally { close(); r.close(); }
});

/** 묶음을 접수 → 마감 → 배정까지(공개 전, 배정 검토) 가져간다 */
async function toReview(t, key) {
  const rounds = (await t('GET', `/api/teacher/groups/${key}`)).data.rounds;
  for (const x of rounds) assert.equal((await t('POST', `/api/teacher/rounds/${x.id}/open`, {})).status, 200);
  for (const x of rounds) assert.equal((await t('POST', `/api/teacher/rounds/${x.id}/close`, {})).status, 200);
  assert.equal((await t('POST', `/api/teacher/groups/${key}/allocate`, {})).status, 200);
  return rounds;
}

test('공개하기 전에도 미리 확인할 수 있다: 받는 쪽 요약과 경고를 보여 주고, 기록도 전송도 남기지 않는다', async () => {
  const summary = { students: 8, newStudents: 8, removes: 3, programs: 4, courses: 4, enrolls: 16, groups: ['A 1~2반'], times: [{ label: '주제선택', times: ['A 월 2·3교시'] }, { label: '진로탐색', times: ['A 수 2·3교시'] }, { label: 7, times: 'x' }], warnings: ['주제선택에 이미 등록된 강좌의 수업 시간이 파일대로 바뀝니다.'] };
  const r = await receiver((body) => [200, body.mode === 'preview' ? { ok: true, summary, failed: [] } : { ok: true, message: '반영', summary }]);
  const { session, close } = await setup();
  try {
    const t = session();
    const key = await bundle(t);
    await toReview(t, key);
    assert.equal((await t('PUT', '/api/teacher/freesem', { url: r.url, key: KEY })).status, 200);
    const pre = (await t('POST', `/api/teacher/groups/${key}/freesem`, { mode: 'preview' })).data;
    const sent = r.got[r.got.length - 1];
    assert.deepEqual([sent.method, sent.body.mode, sent.body.rows.length], ['POST', 'preview', 16]);
    assert.ok(sent.body.rows.every((x) => x.cohort === '' && !('name' in x))); // 반을 나누지 않은 묶음은 반 묶음을 비워 보낸다
    assert.deepEqual([pre.ok, pre.preview, pre.rows], [true, true, 16]);
    assert.equal(pre.text, '보낼 수 있습니다 · 학생 8명 · 프로그램 4개 · 강좌 4개 · 배정 16건');
    assert.deepEqual(pre.notes, ['반 묶음: A · 1~2반', '주제선택: A 월 2·3교시', '진로탐색: A 수 2·3교시', '새 학생 8명: 학번으로 만들어집니다 · 이름은 자유학기 사이트에 명부를 붙여 넣으면 채워집니다', '찜콩에 없는 배정 3건: 자유학기 사이트에서 빠집니다(그 출결 기록도 함께)']); // 모양이 이상한 줄은 버린다 · 명부에 없던 학번은 받는 쪽에서 학생이 된다
    assert.deepEqual(pre.warnings, summary.warnings);
    assert.equal((await t('GET', `/api/teacher/groups/${key}/freesem`)).data.last, null);
    const real = (await t('POST', `/api/teacher/groups/${key}/freesem`, {})).data; // 공개 전(배정 검토)에도 선생님이 직접 보낼 수 있다: 자유학기 사이트에서 검토한 뒤 공개한다
    assert.equal(real.ok, true);
    assert.equal(real.rows, 16);
    const applied = r.got.filter((x) => x.method === 'POST' && x.body.mode === 'apply');
    assert.equal(applied.length, 1);
    assert.equal(applied[0].body.rows.length, 16);
    assert.ok(applied[0].body.rows.every((x) => !('name' in x))); // 학번만 간다
    assert.ok((await t('GET', `/api/teacher/groups/${key}`)).data.rounds.every((x) => x.status === 'REVIEW')); // 보내도 학생 공개는 아니다
  } finally { close(); r.close(); }
});

test('받는 서버가 잠깐 안 될 때(5xx)는 다시 보내서 넘기고, 끝내 안 되면 까닭을 남긴다', async () => {
  let n = 0;
  const r = await receiver(() => (++n <= 2 ? [503, {}] : [200, { ok: true, message: '반영' }]));
  const { session, close } = await setup();
  try {
    const t = session();
    const key = await bundle(t);
    await toReview(t, key);
    assert.equal((await t('PUT', '/api/teacher/freesem', { url: r.url, key: KEY })).status, 200);
    const ok = (await t('POST', `/api/teacher/groups/${key}/freesem`, { mode: 'preview' })).data;
    assert.deepEqual([ok.ok, n], [true, 3]); // 두 번 실패한 뒤 세 번째에 됐다
    n = -10;
    const no = (await t('POST', `/api/teacher/groups/${key}/freesem`, { mode: 'preview' })).data;
    assert.deepEqual([no.ok, n], [false, -7]); // 세 번까지만 한다
    assert.match(no.text, /받지 않았습니다. \(응답 503\)/);
    r.close();
    const down = (await t('POST', `/api/teacher/groups/${key}/freesem`, { mode: 'preview' })).data;
    assert.equal(down.ok, false);
    assert.match(down.text, /연결하지 못했습니다/);
  } finally { close(); r.close(); }
});

test('받는 쪽이 통째로 거절할 내용은 접수 전 점검과 보내기 전에 찜콩이 먼저 알려 준다', async () => {
  assert.equal(freesem.readableTime('월5,6'), true);
  assert.equal(freesem.readableTime('수 2-3교시'), true);
  for (const bad of ['화요일', '토3', '5,6', '', '월13']) assert.equal(freesem.readableTime(bad), false, bad);
  assert.deepEqual(freesem.problemsOf([{ area: '주제선택', time: '월2,3', name: '가' }, { area: '진로탐색', time: '수2,3', name: '나' }]), []);
  const r = await receiver(() => [200, { ok: true }]);
  const { session, close } = await setup();
  try {
    const t = session();
    assert.equal((await t('POST', '/api/teacher/signup', { schoolName: '시험 중학교', name: '담당', loginId: 'pre' + Math.random().toString(36).slice(2, 8), password: 'Tt!' + Math.random().toString(36).slice(2, 12) + '9x' })).status, 200);
    const students = [];
    for (let n = 1; n <= 4; n++) students.push({ grade: 1, class: 1, number: n });
    assert.equal((await t('PUT', '/api/teacher/school/numbers', { students })).status, 200);
    const key = (await t('POST', '/api/teacher/groups', { title: '자유학기', year: 2027, terms: 1, grade: 1 })).data.key;
    const prog = (name, time) => ({ name, time, cohort: '전체', term: 1, capacity: 4, place: '', clash: [] });
    assert.equal((await t('PUT', `/api/teacher/groups/${key}/setup`, { programs: { 주제선택: [prog('같은 이름', '화요일')], 진로탐색: [prog('같은 이름', '수2,3')] } })).status, 200);
    const checks = (await t('GET', `/api/teacher/groups/${key}`)).data.checks.filter((c) => !c.ok).map((c) => c.text);
    assert.ok(checks.some((x) => /"화요일".*읽지 못합니다.*월5,6/.test(x)), checks.join(' | '));
    assert.ok(checks.some((x) => /"같은 이름".*주제선택과 진로탐색에 모두/.test(x)), checks.join(' | '));
    await toReview(t, key);
    assert.equal((await t('PUT', '/api/teacher/freesem', { url: r.url, key: KEY })).status, 200);
    const before = r.got.length;
    const pre = (await t('POST', `/api/teacher/groups/${key}/freesem`, { mode: 'preview' })).data;
    assert.equal(pre.ok, false);
    assert.match(pre.text + ' ' + pre.failed.join(' '), /"화요일".*읽지 못합니다/);
    assert.match(pre.text + ' ' + pre.failed.join(' '), /주제선택과 진로탐색에 모두/);
    assert.equal(r.got.length, before, '받는 쪽에 보내지 않고 먼저 알려 준다');
  } finally { close(); r.close(); }
});

test('프로그램 조사 불러오기: 자유학기 사이트가 준 영역·1기·2기 이름만 추려 돌려준다(저장하지 않는다)', async () => {
  let reply = [200, { ok: true, year: 2027, programs: [
    { area: '주제선택', title1: '생태 탐구 1기', title2: '생태 탐구 2기', name: '김교사', content: '내용', half: '모름', room: '  미술실 \u0007 ' },
    { area: '진로탐색', title1: '직업 \u0007세계', title2: '', half: '앞반 · 뒷반' },
    { area: '엉뚱한 영역', title1: 'x', title2: 'y' }, { area: '주제선택', title1: '', title2: '빈 이름' }, null, 'text',
    { area: '주제선택', title1: '가'.repeat(80), title2: 5, half: '<b>뒷반</b>', room: 7 },
  ] }];
  const hits = [];
  const site = http.createServer((req, res) => {
    hits.push(req.method + ' ' + req.url);
    const out = req.headers.authorization !== `Bearer ${KEY}` ? [401, { error: 'x' }] : req.url.endsWith('/programs') ? reply : [200, { ok: true, school: '시험 중학교', year: 2027 }];
    res.writeHead(out[0], { 'Content-Type': 'application/json' }); res.end(JSON.stringify(out[1]));
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const x = await setup();
  try {
    const t = x.session();
    const key = await bundle(t);
    const p = `/api/teacher/groups/${key}/freesem/programs`;
    assert.equal((await t('GET', p)).data.error.code, 'FREESEM_NOT_LINKED'); // 연동 전
    assert.equal((await t('PUT', '/api/teacher/freesem', { url: `http://127.0.0.1:${site.address().port}`, key: KEY })).status, 200);
    const before = JSON.stringify((await t('GET', `/api/teacher/groups/${key}`)).data.group.programs);
    const r = await t('GET', p);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.year, 2027);
    assert.equal(r.data.sameYear, true);
    assert.deepEqual(r.data.programs, [
      { area: '주제선택', title1: '생태 탐구 1기', title2: '생태 탐구 2기', room: '미술실' },
      { area: '진로탐색', title1: '직업 세계', title2: '', half: '앞반 · 뒷반' }, // 맡는 반은 정해진 세 값만 받는다
      { area: '주제선택', title1: '가'.repeat(40), title2: '' },
    ]);
    assert.ok(hits.includes('GET /api/integrations/zzimkong/programs'));
    assert.equal(JSON.stringify((await t('GET', `/api/teacher/groups/${key}`)).data.group.programs), before); // 가져오기만 한다
    reply = [404, {}];
    assert.match((await t('GET', p)).data.error.message, /아직 프로그램 조사를 내주지 않습니다/);
    // 로그인하지 않았거나 다른 학교 선생님은 가져올 수 없다
    assert.equal((await x.session()('GET', p)).status, 401);
    const other = x.session();
    await other('POST', '/api/teacher/signup', { schoolName: '다른 학교', name: '남', loginId: 'oth' + Math.random().toString(36).slice(2, 8), password: 'Tt!' + Math.random().toString(36).slice(2, 12) + '9x' });
    assert.equal((await other('GET', p)).status, 404);
  } finally { x.close(); site.closeAllConnections(); site.close(); }
});
