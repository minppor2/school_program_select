'use strict';
/* 체험 중학교: 줌 연수 400명 시연 — 학생 공통 QR로 들어오면 6학년 체험 번호를 자동으로 받아 선착순 모집에 바로 신청한다 */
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
  return { app, t, session, close: () => { app.server.closeAllConnections(); app.server.close(); } };
}
const numbers = (g, c, n) => Array.from({ length: n }, (_, i) => ({ grade: g, class: c, number: i + 1 }));
const codeOf = (codes, g, c, n) => codes.find((x) => x.grade === g && x.class === c && x.number === n).code;

test('체험 중학교: 1학년 500명(코드 발급)·모집 셋(모두 준비)이 있고, 같은 IP 400명이 QR로 번호를 받아 선착순에 신청해도 막히지 않는다', async () => {
  const { t, session, close } = await setup({ codeOnly: true });
  try {
    assert.equal((await t('POST', '/api/demo/start', {})).status, 200);
    const list = (await t('GET', '/api/teacher/rounds')).data;
    assert.deepEqual(list.rounds.map((r) => [r.title, r.status, r.students]), [['교무실 특권 뽑기', 'PREP', 500], ['스포츠클럽', 'PREP', 500], ['동아리 신청', 'PREP', 500]]);
    const get = async (title) => (await t('GET', `/api/teacher/rounds/${list.rounds.find((r) => r.title === title).id}`)).data;
    const perk = await get('교무실 특권 뽑기'), sports = await get('스포츠클럽'), club = await get('동아리 신청');
    assert.equal(perk.round.fcfs, true);
    assert.deepEqual(perk.programs.map((p) => [p.name, p.target]), [['생기부 AI 빙의 프리패스', 3], ['교장선생님 투명인간 모드', 5], ['4시 30분 00초 순간이동권', 5], ["공문서 기안 '반려 없음' 부적", 7], ['월요일 1교시 자체 휴강 소망권', 10], ['열정 만렙 교무실 지킴이', 470]]);
    assert.equal(sports.round.fcfs, false);
    assert.equal(sports.round.maxPrefs, 1); // 1지망만 · 단일 추첨
    assert.equal(club.round.maxPrefs, 3);
    for (const x of [sports, club]) assert.ok(x.programs.reduce((n, p) => n + p.target, 0) >= 500);
    const roster = (await t('GET', '/api/teacher/school/roster')).data;
    assert.equal(roster.students.length, 500);
    assert.ok(roster.students.every((x) => x.grade === 1 && x.hasCode));
    const slug = new URL(list.schoolUrl).pathname.split('/').pop();
    assert.equal((await session()('GET', `/api/public/schools/${slug}`)).data.trialClaim, true);
    // 강사가 첫 모집을 연다
    assert.equal((await t('POST', `/api/teacher/rounds/${perk.round.id}/open`, {})).status, 200);

    const phone = async (i) => {
      const s = session();
      const got = await s('POST', '/api/student/portal/trial-claim', { slug });
      if (got.status !== 200) return { claim: got.status, body: got.data };
      const pub = (await s('GET', `/api/public/schools/${slug}`)).data;
      const it = pub.items.filter((x) => x.status === 'open' && !x.submitted);
      const rslug = it[0].url.split('/r/')[1];
      const key = (await s('GET', `/api/public/rounds/${rslug}`)).data.round.groupKey;
      const en = await s('POST', '/api/student/enter', { slug: rslug });
      if (en.status !== 200) return { claim: 200, enter: en.status, body: en.data };
      const want = i < 40 ? perk.programs[i % 5] : perk.programs[5];
      const ap = await s('POST', `/api/student/group/${key}/apply`, { requestId: `zoom-${i}-aaaaaaaaaaaa`, picks: [{ slug: rslug, programId: want.id }] });
      return { claim: 200, open: it.length, me: `${got.data.grade}-${got.data.class}-${got.data.number}`, apply: ap.status, body: ap.data };
    };
    // 400대를 100대씩 겹쳐 돌린다(한 컴퓨터에서 연결 400개를 같은 순간에 열면 시험 서버의 기본 대기열이 거절한다. 실제 서버는 대기열 4096)
    const res = new Array(400); let next = 0;
    await Promise.all(Array.from({ length: 100 }, async () => { while (next < 400) { const i = next++; res[i] = await phone(i); } }));
    assert.equal(res.filter((r) => r.claim === 200).length, 400, JSON.stringify(res.find((r) => r.claim !== 200)));
    assert.equal(new Set(res.map((r) => r.me)).size, 400);
    assert.ok(res.every((r) => r.me.startsWith('1-')));
    assert.ok(res.every((r) => r.open === 1)); // 들어오자마자 신청할 모집이 하나
    const bad = res.filter((r) => r.apply !== 200);
    assert.equal(bad.length, 0, JSON.stringify(bad[0]));
    const after = (await t('GET', `/api/teacher/rounds/${perk.round.id}`)).data;
    const taken = after.students.filter((x) => x.app && x.app.kind === 'SUBMITTED').length;
    assert.ok(taken >= 360 && taken <= 400, String(taken)); // 작은 정원이 차서 밀린 학생 말고는 모두 접수
    // 다음 모집(스포츠클럽)을 열면, 받은 번호 그대로 1지망 하나만 낸다
    assert.equal((await t('POST', `/api/teacher/rounds/${sports.round.id}/open`, {})).status, 200);
    const s = session();
    const got = (await s('POST', '/api/student/portal/trial-claim', { slug })).data;
    await s('POST', '/api/student/portal/login', { slug, code: got.code }); // 기기에 기억한 번호로 다시
    const rs = (await s('GET', `/api/public/schools/${slug}`)).data.items.find((x) => x.title === '스포츠클럽').url.split('/r/')[1];
    assert.equal((await s('POST', '/api/student/enter', { slug: rs })).status, 200);
    assert.equal((await s('GET', '/api/student/me')).data.maxPrefs, 1);
    assert.equal((await s('POST', '/api/student/application', { prefs: [sports.programs[0].id, sports.programs[1].id], requestId: 'one-pref-aaaaaaaa', baseVersion: 0 })).status, 400);
    assert.equal((await s('POST', '/api/student/application', { prefs: [sports.programs[0].id], requestId: 'one-pref-bbbbbbbb', baseVersion: 0 })).status, 200);
  } finally { close(); }
});
