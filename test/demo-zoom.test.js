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

test('체험 중학교: 6학년 500명·접수 중 선착순 모집이 미리 있고, 같은 IP 400명이 한꺼번에 번호를 받아 신청해도 막히지 않는다', async () => {
  const { t, session, close } = await setup({ codeOnly: true });
  try {
    assert.equal((await t('POST', '/api/demo/start', {})).status, 200);
    const list = (await t('GET', '/api/teacher/rounds')).data;
    const perk = list.rounds.find((r) => r.title === '교무실 특권 뽑기 (선착순)');
    assert.equal(perk.status, 'OPEN');
    const d = (await t('GET', `/api/teacher/rounds/${perk.id}`)).data;
    assert.equal(d.round.grade, 6);
    assert.equal(d.students.length, 500);
    assert.deepEqual(d.programs.map((p) => [p.name, p.target, p.place]), [['생기부 AI 빙의 프리패스', 3, '내 자리 컴퓨터'], ['교장선생님 투명인간 모드', 5, '교무실 사각지대'],
      ['4시 30분 00초 순간이동권', 5, '학교 정문'], ["공문서 기안 '반려 없음' 부적", 7, '탕비실'], ['월요일 1교시 자체 휴강 소망권', 10, '교사 휴게실'], ['열정 만렙 교무실 지킴이', 470, '교무실 본진']]);
    const roster = (await t('GET', '/api/teacher/school/roster')).data;
    assert.equal(roster.trial.count, 500);
    assert.equal(roster.trial.claimOn, true);
    assert.equal(roster.students.filter((x) => !x.trial).length, 125); // 1학년 125명은 그대로
    const slug = new URL(list.schoolUrl).pathname.split('/').pop();
    assert.equal((await session()('GET', `/api/public/schools/${slug}`)).data.trialClaim, true);

    const phone = async (i) => {
      const s = session();
      const got = await s('POST', '/api/student/portal/trial-claim', { slug });
      if (got.status !== 200) return { claim: got.status };
      const pub = (await s('GET', `/api/public/schools/${slug}`)).data;
      const it = pub.items.filter((x) => x.status === 'open' && !x.submitted);
      const rslug = it[0].url.split('/r/')[1];
      const key = (await s('GET', `/api/public/rounds/${rslug}`)).data.round.groupKey;
      const en = await s('POST', '/api/student/enter', { slug: rslug });
      if (en.status !== 200) return { claim: 200, enter: en.status, body: en.data };
      const slot = { slug: rslug };
      const want = i < 40 ? d.programs[i % 5] : d.programs[5];
      const ap = await s('POST', `/api/student/group/${key}/apply`, { requestId: `zoom-${i}-aaaaaaaaaaaa`, picks: [{ slug: slot.slug, programId: want.id }] });
      return { claim: 200, open: it.length, me: `${got.data.grade}-${got.data.class}-${got.data.number}`, apply: ap.status, body: ap.data };
    };
    // 400대를 100대씩 겹쳐 돌린다(한 컴퓨터에서 연결 400개를 같은 순간에 열면 운영체제가 대기열에서 거절한다. 실제 줌 연수는 수십 초에 걸쳐 들어온다)
    const res = new Array(400); let next = 0;
    await Promise.all(Array.from({ length: 100 }, async () => { while (next < 400) { const i = next++; res[i] = await phone(i); } }));
    assert.equal(res.filter((r) => r.claim === 200).length, 400, JSON.stringify(res.find((r) => r.claim !== 200)));
    assert.equal(new Set(res.map((r) => r.me)).size, 400);
    assert.ok(res.every((r) => r.me.startsWith('6-')));
    assert.ok(res.every((r) => r.open === 1)); // 들어오자마자 신청할 모집이 하나
    const bad = res.filter((r) => r.apply === 429 || r.apply >= 500);
    assert.equal(bad.length, 0, JSON.stringify(bad[0]));
    const after = (await t('GET', `/api/teacher/rounds/${perk.id}`)).data;
    const taken = after.students.filter((x) => x.app && x.app.kind === 'SUBMITTED').length;
    assert.ok(taken >= 360 && taken <= 400, String(taken)); // 작은 정원이 차서 밀린 학생 말고는 모두 접수
    assert.ok(res.every((r) => r.apply === 200)); // 자리가 찬 프로그램을 고른 학생도 막히지 않고 「자리 없음」 답을 받는다
  } finally { close(); }
});
