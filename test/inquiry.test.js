'use strict';
/* 학생 문의 → 교사 문의함 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/server');

test('학생이 남긴 문의가 교사 문의함에 모이고, 열어 보면 읽은 것으로 바뀐다', async () => {
  const app = createApp({ dbPath: ':memory:' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const client = () => {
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
  try {
    const t = client();
    await t('POST', '/api/teacher/signup', { schoolName: '가상중', name: '김교사', loginId: 'inq1', password: 'password-1234' });
    const { id } = (await t('POST', '/api/teacher/rounds', { title: '동아리', year: 2026 })).data;
    const R = `/api/teacher/rounds/${id}`;
    await t('PUT', `${R}/bundle`, { csv: '학년,반,번호,이름\n1,1,1,김하늘\n1,1,2,이지호', programs: [{ name: '축구', target: 1 }, { name: '탁구', target: 1 }] });
    await t('PUT', `${R}/auth`, { authMode: 'NAME' });
    await t('POST', `${R}/open`, {});
    const slug = (await t('GET', R)).data.joinUrl.split('/r/')[1];

    assert.deepEqual((await t('GET', '/api/teacher/inquiries')).data, { unread: 0, items: [] });
    // 들어오지 않은 사람은 문의를 남길 수 없다
    assert.equal((await client()('POST', '/api/student/inquiry', { text: '안녕하세요' })).status, 401);

    const s = client();
    await s('POST', '/api/student/login', { slug, grade: 1, class: 1, number: 1, name: '김하늘' });
    assert.equal((await s('POST', '/api/student/inquiry', { text: '   ' })).status, 400);
    assert.equal((await s('POST', '/api/student/inquiry', { text: 'x'.repeat(501) })).status, 400);
    assert.equal((await s('POST', '/api/student/inquiry', { text: '축구는 운동화가 꼭 필요한가요?' })).status, 200);
    assert.equal((await s('POST', '/api/student/inquiry', { text: '2지망도 꼭 골라야 하나요?' })).status, 200);

    let box = (await t('GET', '/api/teacher/inquiries')).data;
    assert.equal(box.unread, 2);
    assert.deepEqual(box.items.map((q) => [q.who, q.roundTitle, q.text, q.read]), [
      ['1-1-1 김하늘', '동아리', '2지망도 꼭 골라야 하나요?', false],
      ['1-1-1 김하늘', '동아리', '축구는 운동화가 꼭 필요한가요?', false],
    ]);
    // 다른 학교 교사에게는 보이지 않는다
    const other = client();
    await other('POST', '/api/teacher/signup', { schoolName: '다른중', name: '박교사', loginId: 'inq2', password: 'password-1234' });
    assert.equal((await other('GET', '/api/teacher/inquiries')).data.items.length, 0);
    assert.equal((await other('POST', `/api/teacher/inquiries/${box.items[0].id}/delete`, {})).status, 200);
    assert.equal((await t('GET', '/api/teacher/inquiries')).data.items.length, 2);

    // 하나만 읽음으로 넘길 수 있다(다른 학교 교사는 못 넘긴다)
    await other('POST', `/api/teacher/inquiries/${box.items[0].id}/read`, {});
    assert.equal((await t('GET', '/api/teacher/inquiries')).data.unread, 2);
    assert.equal((await t('POST', `/api/teacher/inquiries/${box.items[0].id}/read`, {})).status, 200);
    box = (await t('GET', '/api/teacher/inquiries')).data;
    assert.equal(box.unread, 1);
    assert.deepEqual(box.items.map((q) => q.read), [true, false]);

    // 모두 읽음으로, 지우면 사라진다.
    assert.equal((await t('POST', '/api/teacher/inquiries/read', {})).status, 200);
    box = (await t('GET', '/api/teacher/inquiries')).data;
    assert.equal(box.unread, 0);
    assert.ok(box.items.every((q) => q.read));
    assert.equal((await t('POST', `/api/teacher/inquiries/${box.items[0].id}/delete`, {})).status, 200);
    box = (await t('GET', '/api/teacher/inquiries')).data;
    assert.deepEqual(box.items.map((q) => q.text), ['축구는 운동화가 꼭 필요한가요?']);

    // 미리보기에서 보낸 문의는 '테스트' 쪽지로 들어온다. 교사만 보낼 수 있다.
    assert.equal((await s('POST', '/api/teacher/inquiries/test', { text: '학생은 못 보낸다' })).status, 401);
    assert.equal((await t('POST', '/api/teacher/inquiries/test', { text: ' ' })).status, 400);
    assert.equal((await t('POST', '/api/teacher/inquiries/test', { text: '시연용 문의입니다', title: '동아리', who: '1-1-1 김하늘' })).status, 200);
    box = (await t('GET', '/api/teacher/inquiries')).data;
    assert.equal(box.unread, 1);
    assert.deepEqual([box.items[0].who, box.items[0].roundTitle, box.items[0].text, box.items[0].test], ['1-1-1 김하늘', '동아리', '시연용 문의입니다', true]);
    assert.equal(box.items[1].test, false);
    assert.equal((await t('POST', `/api/teacher/inquiries/${box.items[0].id}/delete`, {})).status, 200);

    // 전체 지우기: 자기 학교 문의만 모두 지운다
    assert.equal((await client()('POST', '/api/teacher/inquiries/clear', {})).status, 401);
    await other('POST', '/api/teacher/inquiries/clear', {});
    assert.equal((await t('GET', '/api/teacher/inquiries')).data.items.length, 1);
    assert.equal((await t('POST', '/api/teacher/inquiries/clear', {})).status, 200);
    assert.deepEqual((await t('GET', '/api/teacher/inquiries')).data, { unread: 0, items: [] });

    // 한 학생이 한 시간에 다섯 번까지만
    const { id: id2 } = (await t('POST', '/api/teacher/rounds', { title: '스포츠', year: 2026 })).data;
    await t('PUT', `/api/teacher/rounds/${id2}/bundle`, { csv: '학년,반,번호,이름\n1,1,2,이지호', programs: [{ name: '축구', target: 1 }] });
    await t('PUT', `/api/teacher/rounds/${id2}/auth`, { authMode: 'NAME' });
    await t('POST', `/api/teacher/rounds/${id2}/open`, {});
    const slug2 = (await t('GET', `/api/teacher/rounds/${id2}`)).data.joinUrl.split('/r/')[1];
    const s2 = client();
    await s2('POST', '/api/student/login', { slug: slug2, grade: 1, class: 1, number: 2, name: '이지호' });
    for (let i = 0; i < 5; i++) assert.equal((await s2('POST', '/api/student/inquiry', { text: `문의 ${i}` })).status, 200);
    assert.equal((await s2('POST', '/api/student/inquiry', { text: '여섯 번째' })).status, 429);

    // 모집을 지우면 그 모집의 문의(학번·이름 포함)도 함께 지워진다. 다른 모집의 문의는 남는다.
    await s('POST', '/api/student/login', { slug, grade: 1, class: 1, number: 1, name: '김하늘' });
    assert.equal((await s('POST', '/api/student/inquiry', { text: '남는 문의' })).status, 200);
    assert.equal((await t('GET', '/api/teacher/inquiries')).data.items.length, 6);
    await t('POST', `/api/teacher/rounds/${id2}/delete`, {});
    assert.deepEqual((await t('GET', '/api/teacher/inquiries')).data.items.map((q) => q.text), ['남는 문의']);
  } finally {
    app.server.closeAllConnections();
    app.server.close();
  }
});

test('함께 쓰는 선생님이 보낸 쪽지는 같은 학교 담당자의 문의함에만 보인다', async () => {
  const app = createApp({ dbPath: ':memory:' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const client = () => { let cookie = ''; return async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.getSetCookie(); if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
    const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; } return { status: res.status, data }; }; };
  try {
    const PW = 'password-1234';
    const admin = client(), a = client(), b = client(), outsider = client(), anon = client();
    await admin('POST', '/api/teacher/signup', { schoolName: '가상중', name: '김담당', loginId: 'note-admin', password: PW });
    const code = (await admin('POST', '/api/teacher/school/invite', {})).data.code;
    assert.equal((await a('POST', '/api/teacher/signup', { name: '이동아리', loginId: 'note-a1', password: PW, inviteCode: code })).status, 200);
    assert.equal((await b('POST', '/api/teacher/signup', { name: '박방과후', loginId: 'note-b1', password: PW, inviteCode: code })).status, 200);
    await outsider('POST', '/api/teacher/signup', { schoolName: '다른중', name: '최담당', loginId: 'note-other', password: PW });

    assert.equal((await anon('POST', '/api/teacher/inquiries/staff', { text: '로그인 없이' })).status, 401);
    assert.equal((await a('POST', '/api/teacher/inquiries/staff', { text: '  ' })).status, 400);
    assert.equal((await a('POST', '/api/teacher/inquiries/staff', { text: '가'.repeat(501) })).status, 400);
    assert.equal((await admin('POST', '/api/teacher/inquiries/staff', { text: '담당자 본인' })).status, 400);
    assert.equal((await a('POST', '/api/teacher/inquiries/staff', { text: '명부는 어디서 넣나요?' })).status, 200);

    const box = (await admin('GET', '/api/teacher/inquiries')).data;
    assert.equal(box.unread, 1);
    assert.equal(box.items[0].who, '이동아리 선생님');
    assert.equal(box.items[0].roundTitle, '선생님 쪽지');
    assert.equal(box.items[0].text, '명부는 어디서 넣나요?');
    assert.equal(box.items[0].staff, true);
    // 보낸 사람 · 다른 선생님 · 다른 학교 담당자에게는 보이지 않고, 지울 수도 없다
    for (const who of [a, b, outsider]) {
      assert.equal((await who('GET', '/api/teacher/inquiries')).data.items.length, 0);
      await who('POST', `/api/teacher/inquiries/${box.items[0].id}/delete`, {});
    }
    assert.equal((await admin('GET', '/api/teacher/inquiries')).data.items.length, 1);
    // 한 시간에 10건까지
    for (let i = 0; i < 9; i++) assert.equal((await a('POST', '/api/teacher/inquiries/staff', { text: '쪽지 ' + i })).status, 200);
    assert.equal((await a('POST', '/api/teacher/inquiries/staff', { text: '열한 번째' })).status, 429);
    assert.equal((await b('POST', '/api/teacher/inquiries/staff', { text: '다른 선생님은 보낼 수 있다' })).status, 200);
    // 담당자는 읽음 처리하고 지울 수 있다
    await admin('POST', `/api/teacher/inquiries/${box.items[0].id}/delete`, {});
    assert.equal((await admin('GET', '/api/teacher/inquiries')).data.items.length, 10);
  } finally { app.server.close(); }
});
