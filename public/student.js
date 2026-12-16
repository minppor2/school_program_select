'use strict';
/* 학생 화면: QR 접속 → 본인 확인 → 희망 제출 → 접수 확인 → (발표 후) 결과 확인
   문구는 핵심 단어만. 긴 설명은 '자세히' 안에 둔다. 화면마다 주요 버튼 하나, 하단 고정. */
(function () {
  const root = document.getElementById('app');
  const slug = location.pathname.split('/')[2];
  const PREVIEW = location.pathname.startsWith('/preview/'); // 교사 화면의 미리보기: 서버에 묻지 않고, 교사 화면이 넣어 준 자료로 그린다
  const RANKS = ['1지망', '2지망', '3지망'];

  // 아래 안내는 "지망 순차 추첨(RANK_FIRST_LOTTERY_V2)" 방식에만 맞는 문구다. 엔진이 바뀌면 함께 바꾼다.
  const RULE = '정원이 넘으면 추첨하고, 안 되면 남은 곳에 배정됩니다.';
  const NOTICE =
    '학교가 확인한 안전·참여 조건을 반영해 1지망부터 순서대로 검토하고, 같은 지망 단계에서 정원을 넘으면 추첨합니다. ' +
    '제출한 희망에 배정되지 않으면 남은 프로그램에 무작위로 배정됩니다. 모든 학생이 참여하며, 선착순이 아닙니다.';
  const FAQ = [
    ['일찍 신청해야 유리한가요?', '아니요. 신청 기간 안에 접수된 신청은 접수 시각 때문에 우선되지 않습니다.'],
    ['1지망에 무조건 들어가나요?', '정원이 초과되면 추첨하며, 다른 희망이나 남은 프로그램에 배정될 수 있습니다.'],
    ['신청이 됐는지 어떻게 아나요?', '‘접수 완료’와 접수 시각이 표시되어야 합니다. 다시 접속해 제출 내용을 확인할 수 있습니다.'],
    ['희망하지 않은 곳도 갈 수 있나요?', '모든 프로그램에 정해진 인원을 배정하므로 그럴 수 있습니다.'],
    ['입력 오류나 참여하기 어려운 사정이 있나요?', '학교가 안내한 담당자에게 확인을 요청하세요. 안전과 관련된 문제는 신청 기간이 끝난 뒤에도 알릴 수 있습니다.'],
  ];

  let me = null; // 서버가 알려 준 현재 상태
  let draft = null; // 화면에서 고르는 중인 희망 [id|null, ...]
  let celebrate = false;
  let pending = null; // 전송 중이거나 결과를 확인하지 못한 제출 { requestId, prefs, baseVersion }

  /** 모집 목록(학생 공통 화면)으로. 교사 화면의 미리보기에서는 교사 화면을 모집 목록으로 돌린다 */
  const aboutMe = () => ({ title: me.round.title, who: sNo(me.student) }); // 테스트 쪽지에 적을 모집·학생(학번만)
  // 미리보기: 학생마다 기록을 따로 둔다. 다른 학생으로 들어가면 아무것도 하지 않은 처음 화면, 같은 학생으로 다시 들어가면 하던 그대로.
  let previewFresh = null; // 교사 화면이 넣어 준 처음 상태
  let previewKey = null; // 이 모집의 미리보기 기록 이름
  const sNo = (s) => (s.grade === 0 && s.class === 0 ? `${s.number}번` : `${s.grade}-${s.class}-${s.number}`); // 코드만 쓰는 모집은 번호만
  const whoKey = (s) => `${sNo(s)} ${s.name}`.trim();
  let previewAs = PREVIEW ? previewStore.as() : null; // 미리보기의 본인 확인 화면에 적은 학생(적은 칸만)
  const typedStudent = (f) => {
    const n = (v) => (/^[0-9]+$/.test(v.value.trim()) ? Number(v.value.trim()) : null);
    const t = { grade: n(f.grade), class: n(f.cls), number: n(f.number), name: f.name.value.trim() || null };
    previewAs = Object.values(t).some((v) => v) ? t : previewAs;
    previewStore.setAs(previewAs);
  };
  let previewRoster = null; // [학년, 반, 번호, 이름]: 학번만 적었을 때 이름을 찾는다
  const wear = (student) => {
    if (!previewAs) return;
    for (const k of Object.keys(previewAs)) if (previewAs[k]) student[k] = previewAs[k];
    if (!previewAs.name) student.name = ''; // 이름은 찾아 붙이지 않는다(화면은 학번만)
  };
  /** 미리보기: 지금 학생을 정하고, 그 학생이 미리보기에서 낸 신청이 있으면 이어서 보여 준다(마감 뒤에는 접수 내역, 발표 뒤에는 예시 결과) */
  const settle = () => {
    const all = previewKey ? previewStore.read(previewKey) : {};
    const sample = { ...me.student }; // 교사 화면이 골라 준 예시 학생
    if (previewAs) wear(me.student); else if (all._last) Object.assign(me.student, all._last);
    const mine = all[whoKey(me.student)];
    if (!mine) {
      // 미리보기에서 신청한 적이 없는 학생: 마감·발표 화면은 예시 학생의 것을 그 학생 이름 그대로 보여 준다
      if (me.application || me.result) Object.assign(me.student, sample);
      return;
    }
    const prefs = mine.prefs.filter((id) => me.programs.some((p) => p.id === id));
    if (!prefs.length || prefs[0] !== mine.prefs[0]) return; // 교사가 그 프로그램을 지웠다
    me.application = { kind: 'SUBMITTED', prefs, version: 1, acceptedAt: mine.at, receipt: '미리보기', byTeacher: false, unsubmitted: false };
    me.result = null;
    if (me.round.status === 'published') {
      const p = me.programs.find((x) => x.id === prefs[0]);
      me.result = { programName: p.name, place: p.place };
      me.previewResult = true;
    }
  };
  let previewPortal = null; // 미리보기에서 '목록'이 갈 곳
  const toList = (round) => { if (!PREVIEW) location.href = '/s/' + round.schoolSlug; else if (previewPortal) location.href = previewPortal; };
  const appbar = (round, withLogout) => [
    el('header', { class: 'appbar' },
      el('div', { class: 'row' }, PREVIEW || round.schoolSlug ? el('button', { class: 'mini gray', 'aria-label': '모집 목록으로', onclick: () => toList(round) }, '목록') : null, el('div', { class: 'appbar-title' }, round.title)),
      withLogout ? el('button', { class: 'mini gray', onclick: logout }, '나가기') : null),
    withLogout && !PREVIEW ? otherOpenNote(round.schoolSlug) : null];
  const progress = (now) => el('ol', { class: 'progress', 'aria-label': `3단계 중 ${now + 1}단계` },
    [0, 1, 2].map((i) => el('li', { class: i < now ? 'done' : i === now ? 'now' : '' })));
  const who = () => el('div', { class: 'who' }, sNo(me.student)); // 학생 화면에는 학번만(이름은 띄우지 않는다)
  const foot = (round) => (round.contact ? el('footer', { class: 'foot' }, `문의 · ${round.contact}`) : null);
  const more = () =>
    el('details', { class: 'more-info' }, el('summary', {}, '자세히'), el('div', { class: 'prog rule' }, el('b', {}, '배정 기준'), el('span', {}, NOTICE)),
      FAQ.map(([q, a]) => el('div', { class: 'prog' }, el('b', {}, q), el('span', {}, a))));
  const fail = (e) => el('div', { class: 'banner bad', role: 'alert' }, e.message);
  /** 하단 고정 버튼 영역(넓은 화면에서는 본문 안). 가려지지 않게 같은 높이의 여백을 함께 둔다. */
  const actionBar = (...buttons) => [el('div', { class: 'actionbar-space' }), el('div', { class: 'actionbar' }, el('div', { class: 'actionbar-in' }, buttons))];

  async function start() {
    if (PREVIEW) {
      window.addEventListener('message', (ev) => {
        if (ev.origin !== location.origin || !ev.data || !ev.data.me) return;
        const y = window.scrollY;
        mount.still = !!me;
        me = ev.data.me; draft = null; pending = null;
        previewPortal = ev.data.portal || previewPortal;
        previewRoster = ev.data.roster || previewRoster;
        previewFresh = JSON.stringify(me); previewKey = ev.data.pkey || null;
        settle();
        renderMain();
        window.scrollTo(0, y);
      });
      window.parent.postMessage({ previewAt: location.pathname + location.search }, location.origin);
      // 미리보기 안에서 공통 화면의 모집을 눌러 온 경우: 교사 화면과 상관없이 그 모집의 화면을 스스로 읽어 보여 준다
      const open = new URLSearchParams(location.search).get('url');
      if (open) {
        try {
          const data = await api('GET', '/api/teacher/preview?url=' + encodeURIComponent(open));
          if (data.kind === 'group') return location.replace('/preview/group?url=' + encodeURIComponent(open));
          me = data.me; previewPortal = data.portal; previewRoster = data.roster || null;
          previewFresh = JSON.stringify(me); previewKey = data.pkey || null;
          settle();
          renderMain();
        } catch (e) {
          mount(root, el('div', { class: 'hero' }, el('h1', {}, '찜콩')), fail(e));
        }
        return; // 스스로 읽은 화면: 교사 화면의 자료를 받지 않는다
      }
      return window.parent.postMessage({ previewReady: 'student' }, location.origin);
    }
    try {
      const info = await api('GET', `/api/public/rounds/${encodeURIComponent(slug)}`);
      // 선착순 자유학기 묶음은 묶음 화면 하나에서 모든 시간대를 신청한다
      if (info.round.groupKey) return location.replace('/g/' + info.round.groupKey);
      try {
        // 자유학기 묶음이면 다른 시간대에서 한 본인 확인이 이어진다
        const m = await api('GET', '/api/student/me?slug=' + encodeURIComponent(slug));
        if (m.round.slug === slug) {
          me = m;
          return renderMain();
        }
      } catch (e) {
        if (e.status !== 401) throw e;
      }
      // 공통 화면에 코드로 이미 들어와 있으면 다시 묻지 않는다
      if (info.round.codeOnly) {
        try {
          await api('POST', '/api/student/enter', { slug });
          me = await api('GET', '/api/student/me');
          return renderMain();
        } catch (e) {
          if (e.status !== 401) return mount(root, appbar(info.round), fail(e));
        }
      }
      renderLogin(info.round);
    } catch (e) {
      mount(root, el('div', { class: 'hero' }, el('h1', {}, '찜콩')), fail(e));
    }
  }

  /** 입장 전 안내 팝업: 마감·입장 방법·신청 방법과 선생님이 적은 안내문. 한 번 접속에 한 번만 띄운다. */
  let noticeShown = false;
  function showNotice(round, asked) {
    if (noticeShown || !['before', 'scheduled', 'open', 'paused'].includes(round.status)) return;
    // 학교가 적은 안내문이 있을 때만 들어오자마자 띄운다. 일반 안내뿐이면 창을 닫아야 입장할 수 있게 하지 않고, 「신청 안내 보기」로 볼 수 있게 둔다
    if (!asked && !round.notice) return;
    noticeShown = true;
    const enter = round.auth === 'ANON' || round.codeOnly ? '선생님께 받은 신청코드만 입력' : round.auth === 'CODE' ? '학년·반·번호와 선생님께 받은 신청코드' : round.auth === 'PIN' ? '학년·반·번호, 이름, 선생님이 알려 준 입장 번호' : '학년·반·번호와 이름';
    const row = (label, value) => el('div', { class: 'prog' }, el('span', {}, label), el('b', {}, value));
    const dlg = el('dialog', { 'aria-label': '신청 안내' },
      el('h2', {}, round.title),
      round.status === 'before' ? el('div', { class: 'banner warn' }, '아직 시작 전') : null,
      round.status === 'paused' ? el('div', { class: 'banner warn' }, '잠시 멈춤 · 지금은 볼 수만 있습니다') : null,
      round.status === 'scheduled' ? el('div', { class: 'banner info' }, `${fmtShort(round.openAt)}에 시작합니다`) : null,
      round.openAt ? row('신청 시작', fmtShort(round.openAt)) : null,
      round.deadlineAt ? row('신청 마감', fmtShort(round.deadlineAt)) : null,
      row('들어오는 방법', enter),
      row('고르는 방법', '1지망은 꼭, 2·3지망은 원할 때만'),
      row('배정', RULE),
      round.notice ? el('p', { class: 'notice-text' }, round.notice) : null,
      el('p', {}, el('button', { class: 'primary big', autofocus: true, onclick: () => { dlg.close(); dlg.remove(); } }, '확인')));
    document.body.append(dlg);
    dlg.showModal();
  }

  function renderLogin(round) {
    const num = (label, max) => el('input', { type: 'text', inputmode: 'numeric', pattern: '[0-9]*', autocomplete: 'off', maxlength: String(max), 'aria-label': label, placeholder: label, enterkeyhint: 'next' });
    const f = {
      grade: num('학년', 2), cls: num('반', 2), number: num('번호', 3),
      code: el('input', { type: 'text', class: 'code-input', autocomplete: 'off', autocapitalize: 'characters', autocorrect: 'off', spellcheck: 'false', maxlength: '9', placeholder: 'XXXX-XXXX', id: 'code', enterkeyhint: 'go' }),
    };
    f.name = el('input', { type: 'text', id: 'name', autocomplete: 'off', autocorrect: 'off', spellcheck: 'false', maxlength: '40', placeholder: '이름', enterkeyhint: round.auth === 'PIN' ? 'next' : 'go' });
    f.pin = el('input', { type: 'text', class: 'code-input', id: 'pin', inputmode: 'numeric', pattern: '[0-9]*', autocomplete: 'off', maxlength: '4', placeholder: '0000', enterkeyhint: 'go' });
    const only = !!round.codeOnly && !PREVIEW; // 학교 공통 코드: 학년·반·번호 없이 코드만
    const btn = el('button', { class: 'primary big', type: 'submit' }, '시작');
    const msg = el('div', {});
    const form = el('form', { autocomplete: 'off', onsubmit: async (ev) => {
      ev.preventDefault();
      btn.disabled = true;
      try {
        if (PREVIEW) {
          typedStudent(f);
          if (previewFresh) me = JSON.parse(previewFresh);
          settle();
          draft = null; pending = null;
          return renderMain();
        } // 미리보기: 적은 학생으로 들어간다
        await api('POST', '/api/student/login', only ? { slug, code: f.code.value } : { slug, grade: Number(f.grade.value), class: Number(f.cls.value), number: Number(f.number.value), code: f.code.value, name: f.name.value, pin: f.pin.value });
        me = await api('GET', '/api/student/me');
        draft = null;
        renderMain();
      } catch (e) {
        msg.replaceChildren(fail(e));
        btn.disabled = false;
      }
    } },
      round.auth === 'ANON' || only ? null : el('div', { class: 'three' }, f.grade, f.cls, f.number),
      // 입장 방법은 모집마다 다르다: 개인 신청코드 / 이름 / 이름 + 입장 번호
      round.auth === 'CODE' || round.auth === 'ANON' ? [el('label', { for: 'code' }, '신청코드'), f.code,
        round.auth === 'ANON' || only ? el('p', { class: 'field-hint enter-hint' }, '선생님께 받은 신청코드만 입력하세요') : null] : [el('label', { for: 'name' }, '이름'), f.name],
      round.auth === 'PIN' ? [el('label', { for: 'pin' }, '입장 번호'), f.pin] : null,
      msg, btn);
    // 지금 어떤 때인지 먼저 알려 준다(마감·발표 뒤에 들어온 학생이 신청하는 줄 알지 않게)
    const headline = { published: '배정 결과 확인', ended: '열람 기간 종료', closed: '신청 마감' }[round.status] || '신청하기';
    mount(root, appbar(round), round.status === 'published' || round.status === 'ended' ? null : progress(0),
      el('div', { class: 'hero' }, el('h1', {}, headline)),
      round.status === 'before' ? el('div', { class: 'banner warn' }, '아직 시작 전') : null,
      round.status === 'paused' ? el('div', { class: 'banner warn' }, '잠시 멈춤 · 들어가서 낸 신청을 볼 수 있습니다') : null,
      round.status === 'closed' ? el('div', { class: 'banner info' }, '신청이 마감되었습니다 · 들어가서 낸 신청을 볼 수 있습니다') : null,
      round.status === 'published' ? el('div', { class: 'banner ok' }, '결과가 나왔습니다 · 들어가서 확인하세요') : null,
      round.status === 'ended' ? el('div', { class: 'banner warn' }, '결과를 볼 수 있는 기간이 끝났습니다 · 선생님께 문의하세요') : null,
      round.status === 'scheduled' ? el('div', { class: 'banner info' }, `${fmtShort(round.openAt)}에 시작합니다 · 미리 들어와 기다릴 수 있습니다`) : null,
      el('section', { class: 'card' }, form),
      // 시작·마감 시각은 창을 띄우지 않고 화면에 바로 보여 준다
      ['before', 'scheduled', 'open', 'paused'].includes(round.status) && round.deadlineAt ? el('p', { class: 'enter-when' }, `신청 마감 ${fmtShort(round.deadlineAt)}`) : null,
      tip(round.auth === 'ANON' ? '이 모집은 이름·학년·반을 받지 않습니다. 코드로만 신청합니다' : round.codeOnly ? '학번은 이 신청과 배정에만 씁니다' : '학년·반·번호·이름은 이 신청과 배정에만 씁니다', round.schoolSlug ? [' · ', el('a', { href: '/privacy/' + round.schoolSlug, target: '_blank', rel: 'noopener' }, '처리방침')] : null),
      ['before', 'scheduled', 'open', 'paused'].includes(round.status) ? el('button', { class: 'link', onclick: () => { noticeShown = false; showNotice(round, true); } }, round.notice ? '안내 다시 보기' : '신청 안내 보기') : null,
      foot(round));
    showNotice(round);
  }

  async function logout() {
    if (PREVIEW) return renderLogin(me.round); // 미리보기: 본인 확인 화면으로 나간다
    try { await api('POST', '/api/student/logout', {}); } catch (e) { /* 아래에서 화면은 어쨌든 비운다 */ }
    me = null; draft = null; pending = null;
    location.replace(location.pathname); // 화면에 남은 이전 학생 정보를 없앤다
  }

  const nameOf = (id) => (me.programs.find((p) => p.id === id) || { name: '(선택 불가)' }).name;

  async function reload() {
    me = await api('GET', '/api/student/me');
  }

  function renderMain(notice) {
    clearInterval(closeTimer);
    const { round, application, result } = me;
    // 학교가 온라인 동의를 켰으면, 동의가 확인되기 전에는 신청 화면 대신 동의 화면(결과는 그대로 볼 수 있다)
    if (!PREVIEW && me.consent && !me.consent.agreed && !result) {
      return mount(root, appbar(round, true), who(), consentScreen(me.consent, async (agree) => { me.consent = (await api('POST', '/api/student/consent', { agree })).consent; renderMain(); }));
    }
    if (!result && pending) return renderUnknown();
    if (!result && round.status === 'open' && (draft || !application)) return renderForm();
    const parts = [appbar(round, true), result ? null : progress(application ? 2 : 1), who(), notice || null];
    if (result) parts.push(resultCard(), me.previewResult ? el('div', { class: 'banner info' }, '미리보기 · 1지망으로 배정된 예시입니다') : null);
    else if (application) parts.push(receiptCard());
    else if (round.status === 'scheduled') {
      // 시작 시각이 되면 새로 고치지 않아도 신청 화면으로 바뀐다
      parts.push(el('section', { class: 'card' }, el('h1', {}, `${fmtShort(round.openAt)} 시작`), el('p', {}, '시작 시각이 되면 이 화면이 자동으로 바뀝니다.')));
      waitForOpen(round.openAt);
    } else parts.push(el('div', { class: 'banner warn' }, round.status === 'ended' ? '열람 기간이 끝났습니다' : round.status === 'before' ? '아직 시작 전' : round.status === 'paused' ? '잠시 멈춤 · 곧 다시 열립니다' : '접수 내역 없음 · 선생님께 알려 주세요'));
    if (!result && round.status === 'closed' && application) parts.push(el('div', { class: 'banner info' }, '마감 · 결과 발표 대기'));
    if (!result && round.status === 'paused' && application) parts.push(el('div', { class: 'banner warn' }, '잠시 멈춤 · 지금은 고칠 수 없습니다'));
    if (me.group) parts.push(el('button', { class: 'big', onclick: () => { location.href = '/g/' + me.group.key; } }, '다른 시간대 보기'));
    parts.push(inquiryButton(PREVIEW, aboutMe), more(), foot(round));
    mount(root, parts);
  }

  /** 예약된 시작 시각까지 기다렸다가 화면을 바꾼다. 기기 시계가 조금 달라도 되도록 서버에 다시 물어 확인한다 */
  let openTimer = null;
  function waitForOpen(openAt) {
    clearTimeout(openTimer);
    const ms = new Date(openAt).getTime() - Date.now();
    openTimer = setTimeout(async () => {
      try { await reload(); } catch (e) { return; }
      if (me.round.status === 'scheduled') waitForOpen(new Date(Date.now() + 3000).toISOString()); // 아직이면 잠시 뒤 다시
      else renderMain();
    }, Math.min(Math.max(ms, 0) + 500, 2147000000));
  }

  /** 접수 일시: 날짜와 시각을 따로 감싸 사이를 띄우고 숫자 폭을 맞춘다 */
  const whenOf = (iso) => { const [day, time] = fmtTime(iso).split(' '); return [el('span', { class: 'when-day' }, day), ' ', el('span', { class: 'when-time' }, time)]; }; // 날짜와 시각 사이는 진짜 빈칸(복사해도 붙지 않게)
  function prefList(prefs) {
    return el('ol', { class: 'plain' }, prefs.map((id, i) => el('li', {}, el('b', {}, RANKS[i]), nameOf(id))));
  }

  function receiptCard() {
    const a = me.application;
    const open = me.round.status === 'open';
    // 신청하지 않아 남은 자리로 처리된 학생에게 "접수 완료"라고 보여 주지 않는다
    if (a.unsubmitted) return el('section', { class: 'card' }, el('h1', {}, '신청하지 않음'), el('p', {}, '남은 곳에 배정됩니다.'));
    return [el('section', { class: 'card ok' },
      celebrate ? el('div', { class: 'confetti', 'aria-hidden': 'true' }, Array.from({ length: 14 }, () => el('i'))) : null,
      el('div', { class: 'badge', 'aria-hidden': 'true' }, '✓'),
      el('h1', {}, '접수 완료'),
      el('div', { class: 'muted small when' }, '접수 ', whenOf(a.acceptedAt), a.byTeacher ? ' · 선생님 입력' : ''),
      a.kind === 'SUBMITTED' ? prefList(a.prefs) : el('p', {}, '희망 없음 · 남은 곳 배정')),
    open ? el('button', { class: 'big', onclick: () => { draft = a.kind === 'SUBMITTED' ? [...a.prefs] : []; renderForm(); } }, '수정') : null];
  }

  function resultCard() {
    const r = me.result;
    const a = me.application;
    return [el('section', { class: 'card ok' },
      el('div', { class: 'muted small' }, '배정 결과'),
      el('div', { class: 'result-name' }, r.programName),
      r.place ? el('p', {}, r.place) : null,
      me.round.publishedAt ? el('div', { class: 'muted small when' }, '결과 공개 ', whenOf(me.round.publishedAt)) : null,
      me.round.viewUntil ? el('div', { class: 'muted small' }, `${fmtShort(me.round.viewUntil)}까지 볼 수 있습니다`) : null),
    // 발표 뒤에도 내가 무엇을 냈는지 함께 보여 준다
    a ? el('section', { class: 'card' }, el('h2', {}, '내가 낸 희망'),
      a.kind === 'SUBMITTED' ? prefList(a.prefs) : el('p', {}, a.unsubmitted ? '신청하지 않음' : '희망 없음'),
      a.unsubmitted ? null : el('div', { class: 'muted small when' }, '접수 ', whenOf(a.acceptedAt), a.byTeacher ? ' · 선생님 입력' : '')) : null];
  }

  /** 알림 창(확인만) */
  function notify(title, text) {
    const open = document.querySelector('dialog[open]');
    if (open) { open.close(); open.remove(); }
    const close = () => { dlg.close(); dlg.remove(); };
    const dlg = el('dialog', { class: 'confirm', 'aria-label': title }, el('h2', {}, title), text ? el('p', { class: 'confirm-text' }, text) : null,
      el('div', { class: 'row' }, el('button', { class: 'primary grow', autofocus: true, onclick: close }, '확인')));
    document.body.append(dlg);
    dlg.showModal();
  }
  /** 고르는 중에 접수가 마감되거나 멈추면: 알림 창을 띄우고 고르기 화면에서 나온다(10초마다 확인) */
  let closeTimer = null;
  function watchClose() {
    clearInterval(closeTimer);
    if (PREVIEW) return;
    closeTimer = setInterval(async () => {
      if (pending || document.hidden) return;
      try { await reload(); } catch (e) { return; }
      if (me.round.status === 'open') return;
      clearInterval(closeTimer);
      draft = null;
      renderMain();
      notify(me.round.status === 'paused' ? '접수가 잠시 멈췄습니다' : '접수가 마감되었습니다', '지금은 신청하거나 고칠 수 없습니다. 이미 낸 신청은 그대로 남아 있습니다.');
    }, 10000);
  }

  function renderForm(error) {
    watchClose();
    const n = me.maxPrefs;
    const need = Math.max(1, Math.min(me.minPrefs || 1, n)); // 꼭 골라야 하는 지망 수
    if (!draft) draft = me.application && me.application.kind === 'SUBMITTED' ? [...me.application.prefs] : [];
    while (draft.length < n) draft.push(null);
    const keepScroll = window.scrollY;
    const redraw = () => { mount.still = true; renderForm(); window.scrollTo(0, keepScroll); }; // 고를 때마다 화면이 맨 위로 튀지 않게
    const rows = [];
    for (let i = 0; i < n; i++) {
      const sel = el('select', { 'aria-label': RANKS[i], onchange: () => { draft[i] = sel.value ? Number(sel.value) : null; redraw(); } },
        el('option', { value: '' }, i < need ? '선택' : '선택 안 함'),
        me.programs.map((p) => {
          const usedElsewhere = draft.some((v, j) => j !== i && v === p.id);
          return el('option', { value: String(p.id), disabled: usedElsewhere, selected: draft[i] === p.id }, p.name);
        }));
      const swap = (a, b) => { [draft[a], draft[b]] = [draft[b], draft[a]]; redraw(); };
      rows.push(el('div', { class: (n > 1 ? 'rank' : 'rank plain') + (draft[i] ? ' filled' : '') }, el('span', { class: 'tag' }, RANKS[i], i < need ? el('small', {}, '필수') : null), sel,
        n > 1 ? el('button', { type: 'button', 'aria-label': `${RANKS[i]}을 위로`, disabled: i === 0 || !draft[i], onclick: () => swap(i, i - 1) }, '▲') : null,
        n > 1 ? el('button', { type: 'button', 'aria-label': `${RANKS[i]}을 아래로`, disabled: i === n - 1 || !draft[i], onclick: () => swap(i, i + 1) }, '▼') : null));
    }
    const editing = !!me.application;
    const gap = rankGap();
    mount(root, appbar(me.round, true), progress(1), who(),
      el('h1', {}, editing ? '희망 수정' : '희망 고르기'),
      me.round.deadlineAt ? el('p', {}, `마감 ${fmtShort(me.round.deadlineAt)}`) : null,
      me.taken && me.taken.length ? el('div', { class: 'banner info' }, '이미 배정받아 빠진 프로그램 · ' + me.taken.join(', ')) : null,
      need > 1 ? el('div', { class: 'banner info' }, `${need}지망까지 모두 골라야 제출할 수 있습니다`) : null,
      el('section', { class: 'card' }, rows, gap ? el('div', { class: 'banner warn rank-gap', role: 'status' }, gap) : null, error ? fail(error) : null),
      me.group ? el('p', { class: 'muted' }, '다른 시간대에서 배정받은 프로그램은 자동으로 건너뜁니다.') : null,
      inquiryButton(PREVIEW, aboutMe), more(), foot(me.round),
      actionBar(editing ? el('button', { class: 'gray', onclick: () => { draft = null; renderMain(); } }, '취소') : null,
        el('button', { class: 'primary', disabled: draft.slice(0, need).some((v) => !v) || !!gap, onclick: renderConfirm }, '제출')));
  }
  /** 고른 순위에 빈 곳이 있으면 무엇을 해야 하는지 알려 준다(자동으로 순위를 당기지 않는다). 문제없으면 빈 글자 */
  function rankGap() {
    const firstEmpty = draft.findIndex((v) => !v);
    if (firstEmpty === -1) return '';
    const later = draft.findIndex((v, i) => i > firstEmpty && v);
    if (later === -1) return ''; // 뒤쪽만 비었다(1지망이 비었으면 제출 단추가 꺼져 있다)
    if (firstEmpty === 0) return `1지망이 비어 있습니다. ${RANKS[later]}을 1지망으로 옮겨 주세요`;
    return `${RANKS[later]}을 ${RANKS[firstEmpty]}으로 옮기거나 ${RANKS[later]}을 지워 주세요`;
  }

  /** 제출 전 확인: 화면을 바꾸지 않고 팝업으로 고른 희망을 다시 보여 준다 */
  function renderConfirm() {
    const prefs = draft.filter((v) => v);
    // 1지망이 없거나 중간 순위가 비었으면 제출하지 않는다(확인 창과 접수증에는 고른 순위가 그대로 나온다)
    if (!draft[0] || rankGap()) return renderForm({ message: rankGap() || '1지망을 골라 주세요.' });
    const done = (ok) => { dlg.close(); dlg.remove(); if (ok) submit(prefs); };
    const dlg = el('dialog', { class: 'confirm', 'aria-label': '제출 확인' },
      el('h2', {}, '이대로 제출할까요?'),
      prefList(prefs),
      el('p', { class: 'confirm-text' }, RULE),
      el('div', { class: 'row' }, el('button', { class: 'gray', onclick: () => done(false) }, '수정'),
        el('button', { class: 'primary grow', autofocus: true, onclick: () => done(true) }, '제출')));
    dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); done(false); }); // Esc
    document.body.append(dlg);
    dlg.showModal();
  }

  async function submit(prefs) {
    if (PREVIEW && me.round.status !== 'open') { draft = null; renderMain(); return notify('접수가 마감되었습니다', '지금은 신청하거나 고칠 수 없습니다.'); }
    if (PREVIEW) {
      // 미리보기: 실제로 접수하지 않고, 제출한 뒤에 학생이 보게 될 화면만 보여 준다
      me.application = { kind: 'SUBMITTED', prefs, version: 1, acceptedAt: new Date().toISOString(), receipt: '미리보기', byTeacher: false, unsubmitted: false };
      if (previewKey) { // 이 학생이 낸 신청을 기억해 둔다
        previewStore.write(previewKey, whoKey(me.student), { prefs, at: me.application.acceptedAt });
        previewStore.write(previewKey, '_last', me.student);
      }
      draft = null;
      celebrate = true;
      renderMain(el('div', { class: 'banner info' }, '미리보기 · 실제로 접수되지 않습니다'));
      celebrate = false;
      return;
    }
    // 같은 제출의 재시도는 같은 요청 식별자를 쓴다(이중 접수 방지).
    if (!pending) pending = { requestId: newRequestId(), prefs, baseVersion: me.application ? me.application.version : 0 };
    mount(root, appbar(me.round, true), progress(1), who(), el('h1', { 'aria-live': 'polite' }, '저장 중', el('span', { class: 'dots', 'aria-hidden': 'true' }, el('i'), el('i'), el('i'))), el('p', { class: 'muted' }, '창을 닫지 마세요'));
    try {
      await api('POST', '/api/student/application', pending);
      pending = null; draft = null;
      await reload();
      celebrate = true; // 방금 제출에 성공했을 때만 색종이
      renderMain();
      celebrate = false;
    } catch (e) {
      if (e.network || e.status >= 500) return renderUnknown(e);
      pending = null;
      if (e.status === 401) return start();
      try { await reload(); } catch (e2) { /* 아래 안내로 충분 */ }
      if (e.code === 'VERSION_CONFLICT' || e.code === 'CLOSED') { draft = null; return renderMain(fail(e)); }
      renderForm(e);
    }
  }

  // 저장 여부를 모르는 상태. 완료라고 표시하지 않고, 같은 요청으로 다시 확인한다.
  function renderUnknown() {
    mount(root, appbar(me.round, true), progress(1), who(),
      el('h1', {}, '접수 확인 안 됨'),
      el('div', { class: 'banner warn', role: 'alert' }, '다시 시도해 주세요 · 중복 접수되지 않습니다'),
      actionBar(el('button', { class: 'primary', onclick: () => submit(pending.prefs) }, '다시 시도')));
  }

  // 뒤로가기 캐시로 이전 학생 화면이 되살아나지 않게 한다.
  window.addEventListener('pageshow', (ev) => { if (ev.persisted) location.reload(); });
  start();
})();
