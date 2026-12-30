'use strict';
/* 학교 공통 학생 화면: QR 하나로 들어와, 자기 학년에 해당하는 모집(전교생 대상 포함) 가운데
   접수 중이거나 결과가 발표된 것을 골라 들어간다.
   교사 화면의 미리보기 틀 안에서는 모집을 누르면 틀 안에서 그 모집의 학생 화면으로 간다(교사 화면은 그대로). */
(function () {
  const root = document.getElementById('app');
  const slug = location.pathname.split('/')[2];
  const framed = window.top !== window.self;
  const LABEL = { scheduled: '시작 예정', open: '신청 중', published: '결과 발표' };
  const gradeName = (g) => (g ? `${String(g).split('').join('·')}학년` : '전교생'); // 12 → 1·2학년
  const gradesIn = (it) => it.grades || (it.grade ? String(it.grade).split('').map(Number) : []);
  const fail = (e) => el('div', { class: 'banner bad', role: 'alert' }, e.message);
  let school = null;
  let grade = 0; // 고른 학년(0 = 전체 보기)
  try { grade = Number(localStorage.getItem('portal-grade')) || 0; } catch (e) { /* 기억하지 못해도 된다 */ }

  // 머리: 교사 첫 화면과 같은 어두운 무대. 큐브가 QR → 섞기 → 체크로 바뀐다(그림만 그린다)
  let canvas = null;
  function head(schoolName) {
    if (!canvas) canvas = el('canvas', { class: 'front-canvas', 'aria-hidden': 'true' });
    document.body.classList.add('stage-on');
    setTimeout(() => Front.start(canvas), 0); // 화면에 붙은 뒤에 시작
    return el('div', { class: 'stage-head' }, canvas,
      el('p', { class: 'front-brand' }, '찜콩'),
      el('h1', {}, '신청 · 결과 확인'),
      schoolName ? el('p', { class: 'front-sub' }, schoolName) : null);
  }

  // ── 신입생 안내: 실제 접수 전에 프로그램을 보여 주고 연습 신청을 열어 준다(여는 시각은 선생님이 정한다) ──
  const DAYS = '일월화수목금토';
  const whenText = (v) => { const d = new Date(v), p = (n) => String(n).padStart(2, '0'); return `${d.getMonth() + 1}월 ${d.getDate()}일(${DAYS[d.getDay()]}) ${p(d.getHours())}:${p(d.getMinutes())}`; };
  // 선생님의 「그날 화면 미리 보기」: 주소의 ?as= 를 그대로 서버에 넘긴다(그 학교 선생님이 로그인한 브라우저에서만 통한다)
  const AS = (new URLSearchParams(location.search).get('as') || '').replace(/[^0-2]/g, '').slice(0, 1), asQ = AS ? `?as=${AS}` : '';
  const asBanner = () => (school && school.as !== undefined ? el('div', { class: 'banner info gd-as' }, `선생님 미리 보기 · ${['여는 날 전', '프로그램 안내가 열린 뒤', '연습이 열린 뒤'][school.as]} 화면입니다. 학생에게는 보이지 않습니다.`) : null);
  const tryButtons = (g) => el('div', { class: 'gd-btns' }, g.cohorts.map((c) => el('a', { class: 'btn', href: `/try/${g.key}/${c.i}${asQ}` }, c.label ? `${c.label} 연습` : '연습해 보기')));
  let wake = null;
  function guideList() {
    const list = framed ? [] : (school.guides || []);
    // 여는 시각이 되면 화면을 저절로 새로 읽는다
    clearTimeout(wake);
    const next = list.flatMap((g) => [g.guideOpen ? null : g.guideAt, g.trialOpen ? null : g.trialAt]).filter(Boolean).map((v) => new Date(v) - Date.now()).filter((ms) => ms > 0).sort((a, b) => a - b)[0];
    if (next && next < 2e9 && school.as === undefined) wake = setTimeout(start, next + 1500);
    return list;
  }
  const noteOf = (g) => g.note || '입학식 날 · 신청코드는 그날 받습니다';
  function guideCard(g) {
      const step = (n, title, sub, open, body) => el('li', { class: 'gd-step' + (open ? ' on' : '') }, el('span', { class: 'gd-n', 'aria-hidden': 'true' }, String(n)),
        el('div', { class: 'grow' }, el('b', {}, title), el('span', { class: 'gd-sub' }, sub), body || null));
      return el('section', { class: 'card guide' }, el('h2', {}, g.title),
        el('ol', { class: 'gd-steps' },
          step(1, '프로그램 안내', g.guideOpen ? '어떤 활동이 열리는지 볼 수 있습니다' : `${whenText(g.guideAt)}부터 볼 수 있습니다`, g.guideOpen,
            g.guideOpen ? el('div', { class: 'gd-btns' }, el('button', { type: 'button', onclick: () => showGuide(g) }, '프로그램 보기')) : null),
          g.trialAt ? step(2, '연습 신청', g.trialOpen ? (g.cohorts.length > 1 ? '아직 반을 모르니 둘 다 연습해 보세요' : '실제 신청과 똑같이 연습해 보세요') : `${whenText(g.trialAt)}부터 연습할 수 있습니다`, g.trialOpen, g.trialOpen ? tryButtons(g) : null) : null,
          step(g.trialAt ? 3 : 2, '실제 신청', noteOf(g), false)));
  }
  const guideCards = () => { const list = guideList(); return [list.length ? asBanner() : null, ...list.map(guideCard)].filter(Boolean); };

  // ── 공지 팝업: 코드를 넣기 전의 학생에게는 안내를 팝업으로 먼저 띄운다. 닫을 때 한 번 더 묻고, 닫은 뒤에는 「공지 다시 보기」로 다시 연다 ──
  let noticeSeen = null; // 닫은 공지의 상태. 여는 시각이 지나 내용이 바뀌면 다시 띄운다
  const noticeState = (list) => list.map((g) => `${g.key}:${+g.guideOpen}${+g.trialOpen}`).join();
  const dropNotice = () => document.querySelectorAll('dialog.notice').forEach((x) => { x.close(); x.remove(); });
  function openNotice(list, force) {
    if (!list.length || document.querySelector('dialog.notice') || (!force && noticeSeen === noticeState(list))) return;
    const foot = el('div', { class: 'notice-foot' });
    const done = () => { noticeSeen = noticeState(list); dropNotice(); };
    const normal = () => foot.replaceChildren(el('button', { type: 'button', class: 'primary big', id: 'noticeClose', onclick: () => ask() }, '닫기'));
    const ask = () => foot.replaceChildren(el('p', { class: 'notice-ask', role: 'alert' }, '안내를 끝까지 확인했나요?'),
      el('div', { class: 'row' }, el('button', { type: 'button', class: 'primary', id: 'noticeYes', onclick: done }, '네, 확인했습니다'), el('button', { type: 'button', class: 'gray', id: 'noticeNo', onclick: normal }, '다시 읽기')));
    const dlg = el('dialog', { class: 'notice', 'aria-label': '공지' }, el('p', { class: 'notice-tag' }, '공지'), asBanner(), list.map(guideCard), foot);
    normal();
    dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); ask(); }); // Esc·뒤로 가기로도 바로 닫히지 않는다
    dlg.addEventListener('click', (ev) => { if (ev.target.closest('.gd-btns button')) done(); }); // 「프로그램 보기」로 넘어가면 읽은 것으로 본다
    document.body.append(dlg);
    dlg.showModal();
    dlg.scrollTop = 0;
  }
  /** 팝업을 닫은 뒤 화면에 남는 작은 카드: 열린 것으로 가는 단추와 「공지 다시 보기」 */
  const guideMini = (list) => [list.length ? asBanner() : null, ...list.map((g) => el('section', { class: 'card guide mini' }, el('h2', {}, g.title),
    el('div', { class: 'gd-btns' }, g.guideOpen ? el('button', { type: 'button', onclick: () => showGuide(g) }, '프로그램 보기') : null,
      g.trialOpen ? g.cohorts.map((c) => el('a', { class: 'btn', href: `/try/${g.key}/${c.i}${asQ}` }, c.label ? `${c.label} 연습` : '연습해 보기')) : null,
      el('button', { type: 'button', class: 'notice-again', onclick: () => openNotice(guideList(), true) }, '공지 다시 보기'))))].filter(Boolean);
  // 프로그램 안내 화면: 반 묶음을 골라, 기·영역·시간마다 열리는 활동을 본다
  let guideTab = 0;
  async function showGuide(g, back) {
    let data;
    try { data = await api('GET', `/api/public/groups/${encodeURIComponent(g.key)}/guide${asQ}`); } catch (e) { return start(); }
    dropNotice();
    if (!back) history.pushState({ guide: g.key }, '');
    const AREA = { 주제선택: '주제 선택', 진로탐색: '진로 탐색' };
    const drawIt = () => {
      const c = data.cohorts[guideTab] || data.cohorts[0];
      const terms = [...new Set(c.slots.map((x) => x.term))];
      mount(root, head(school.schoolName),
        el('button', { type: 'button', class: 'link gd-back', onclick: () => history.back() }, '← 돌아가기'),
        el('section', { class: 'card guide-list' }, el('h2', {}, `${data.title} · 프로그램 안내`),
          data.cohorts.length > 1 ? el('div', { class: 'seg', role: 'group', 'aria-label': '반 고르기' }, data.cohorts.map((x) => el('button', { type: 'button', class: x.i === c.i ? 'on' : '', 'aria-pressed': x.i === c.i ? 'true' : 'false', onclick: () => { guideTab = x.i; mount.still = true; drawIt(); } }, x.label))) : null,
          c.slots.length ? terms.map((term) => [data.terms > 1 ? el('h3', {}, `${term}기`) : null,
            c.slots.filter((x) => x.term === term).map((x) => el('div', { class: 'gd-slot' }, el('div', { class: 'gd-time' }, el('b', {}, x.time), el('span', {}, AREA[x.area] || x.area)),
              el('ul', {}, x.programs.map((p) => el('li', {}, el('b', {}, p.name), el('span', {}, [p.place, `${p.capacity}명`].filter(Boolean).join(' · ')))))))])
            : el('p', { class: 'muted' }, '아직 등록된 프로그램이 없습니다')),
        data.trialOpen ? el('section', { class: 'card guide' }, el('h2', {}, '연습 신청'), tryButtons(g)) : data.trialAt ? el('p', { class: 'muted gd-foot' }, `연습 신청은 ${whenText(data.trialAt)}부터 할 수 있습니다`) : null);
      window.scrollTo(0, 0);
    };
    drawIt();
  }
  window.addEventListener('popstate', () => { if (school) draw(); });

  // 코드를 나눠 준 학교: 신청코드 하나로 먼저 들어온다(학년·반·번호를 묻지 않는다)
  function drawLogin() {
    const code = el('input', { type: 'text', class: 'code-input', id: 'code', autocomplete: 'off', autocapitalize: 'characters', autocorrect: 'off', spellcheck: 'false', maxlength: '9', placeholder: 'XXXX-XXXX', enterkeyhint: 'go' });
    const btn = el('button', { class: 'primary big', type: 'submit' }, '시작');
    const msg = el('div', {});
    const list = guideList(), guides = guideMini(list);
    // 아직 실제 신청 전인데 코드를 쓰려 하면: 코드를 언제 쓰는지 칸 아래에 알려 준다
    const warn = el('div', {});
    const warnNow = () => { if (list.length && !warn.firstChild) warn.append(el('p', { class: 'code-warn', role: 'alert' }, el('b', {}, '신청코드는 실제 신청 때 씁니다.'), ` ${noteOf(list[0])}`)); };
    code.addEventListener('input', warnNow);
    mount(root, head(school.schoolName), guides,
      el('section', { class: 'card' }, guides.length ? el('p', { class: 'code-when' }, '입학식 날 개별 신청코드를 받게 됩니다') : null, el('form', { autocomplete: 'off', onsubmit: async (ev) => {
        ev.preventDefault();
        btn.disabled = true;
        try {
          await api('POST', '/api/student/portal/login', { slug, code: code.value });
          await start();
        } catch (e) { msg.replaceChildren(fail(e)); warnNow(); btn.disabled = false; }
      } }, el('label', { for: 'code' }, '신청코드'), code, el('p', { class: 'field-hint enter-hint' }, '선생님께 받은 신청코드만 입력하세요'), warn, msg, btn),
        school.trialClaim ? trialBox(msg) : null));
    if (!guides.length) setTimeout(() => code.focus(), 0);
    openNotice(list);
  }
  // 연수·시연: 체험 번호를 받아 바로 들어간다. 받은 번호는 이 기기에 적어 두어(같은 사람이 또 받지 않게) 다시 열면 그 번호로 들어간다
  const TRIAL_KEY = 'trial-code:' + slug;
  function trialBox(msg) {
    let saved = null;
    try { saved = localStorage.getItem(TRIAL_KEY); } catch (e) { /* 기억하지 못해도 된다 */ }
    const b = el('button', { type: 'button', class: 'gray trial-btn', onclick: async () => {
      b.disabled = true;
      try {
        if (saved) await api('POST', '/api/student/portal/login', { slug, code: saved });
        else {
          const got = await api('POST', '/api/student/portal/trial-claim', { slug });
          try { localStorage.setItem(TRIAL_KEY, got.code); } catch (e) { /* 무시 */ }
        }
        await start();
      } catch (e) {
        if (saved && e.status === 401) { try { localStorage.removeItem(TRIAL_KEY); } catch (x) { /* 무시 */ } saved = null; }
        msg.replaceChildren(fail(e)); b.disabled = false;
      }
    } }, saved ? `내 체험 번호로 들어가기 (${saved})` : '내 체험 번호 바로 받기');
    return el('div', { class: 'trial-box' }, tip('연수·체험용입니다. 실제 학생은 선생님께 받은 신청코드를 쓰세요.'), b);
  }
  async function logout() {
    try { await api('POST', '/api/student/logout', {}); } catch (e) { /* 화면은 어쨌든 비운다 */ }
    start();
  }

  function draw() {
    if (school.codeLogin && !school.me && !framed) return drawLogin();
    if (school.me) grade = 0; // 들어온 학생에게는 자기 모집만 온다
    const grades = [...new Set(school.items.flatMap(gradesIn))].sort((a, b) => a - b);
    if (grade && !grades.includes(grade)) grade = 0;
    // 내 학년 모집과 전교생 대상 모집을 함께 보여 준다
    const mine = school.items.filter((it) => !grade || !it.grade || gradesIn(it).includes(grade));
    const row = (it) => {
      const inner = [
        el('div', { class: 'grow' }, el('b', {}, it.title),
          el('span', {}, [gradeName(it.grade), it.status === 'open' && it.deadlineAt ? `마감 ${fmtShort(it.deadlineAt)}` : it.status === 'scheduled' && it.openAt ? `${fmtShort(it.openAt)} 시작` : null].filter(Boolean).join(' · '))),
        el('span', { class: 'state ' + (it.status === 'published' || it.submitted ? 'ok' : it.status === 'open' ? 'todo' : '') }, it.result ? it.result.programName : it.status === 'open' && it.submitted ? '신청 완료' : LABEL[it.status]),
        el('span', { class: 'chev', 'aria-hidden': 'true' }, '›')]; // 눌러서 들어가는 카드
      return framed
        ? el('button', { type: 'button', class: 'prog row slot as-link', onclick: () => { location.href = '/preview/student?url=' + encodeURIComponent(it.url); } }, inner) // 미리보기: 틀 안에서 그 모집의 화면으로
        : el('a', { class: 'prog row slot', href: it.url }, inner);
    };
    const pick = (g) => el('button', { type: 'button', class: g === grade ? 'on' : '', 'aria-pressed': g === grade ? 'true' : 'false', onclick: () => {
      grade = g;
      try { localStorage.setItem('portal-grade', String(g)); } catch (e) { /* 무시 */ }
      mount.still = true;
      draw();
    } }, g ? gradeName(g) : '전체');
    const open = mine.filter((it) => it.status !== 'published');
    const done = mine.filter((it) => it.status === 'published');
    const list = guideList(), guides = school.me ? guideCards() : guideMini(list);
    mount(root,
      head(school.schoolName),
      school.me ? el('div', { class: 'portal-me' }, el('b', {}, `${school.me.grade}학년 ${school.me.class}반 ${school.me.number}번`), el('button', { type: 'button', class: 'mini gray', onclick: logout }, '나가기'))
        : grades.length ? el('div', { class: 'seg grades', role: 'group', 'aria-label': '학년 고르기' }, pick(0), grades.map(pick)) : null,
      guides,
      open.length ? el('section', { class: 'card' }, el('h2', {}, '신청'), open.map(row)) : null,
      done.length ? el('section', { class: 'card' }, el('h2', {}, '배정 결과'), done.map(row)) : null,
      mine.length || guides.length ? null : el('div', { class: 'banner info' }, grade ? `${gradeName(grade)} 대상으로 신청을 받거나 결과를 발표한 모집이 없습니다` : school.me ? '지금 열린 신청이나 발표된 결과가 없습니다' : '지금 신청을 받거나 결과를 발표한 모집이 없습니다'));
    if (!school.me) openNotice(list);
  }

  // 개인 QR 쪽지로 온 학생: 주소의 # 뒤에 든 코드로 바로 들어간다. 코드는 읽자마자 주소에서 지운다(주소 기록·화면에 남지 않게)
  async function enterByQr() {
    const m = /^#([A-Za-z0-9]{4}-?[A-Za-z0-9]{4})$/.exec(location.hash || '');
    if (!m || framed) return null;
    try { history.replaceState(null, '', location.pathname); } catch (e) { location.hash = ''; }
    try { await api('POST', '/api/student/portal/login', { slug, code: m[1] }); return null; } catch (e) { return e; }
  }
  let qrError = null; // 쪽지 QR의 코드가 맞지 않을 때 한 번 보여 준다
  // 연수·시연(체험 번호 자동 입장을 켠 학교): 코드 입력 없이 번호를 받아 바로 들어간다.
  // 이 기기에 받아 둔 번호가 있으면 그 번호로, 없으면 서버가 안 나간 번호 하나를 거래 하나로 골라 준다(중복 없음)
  let autoTried = false, autoErr = null;
  async function autoTrial() {
    autoTried = true;
    let saved = null;
    try { saved = localStorage.getItem(TRIAL_KEY); } catch (e) { /* 기억하지 못해도 된다 */ }
    try {
      if (saved) {
        try { await api('POST', '/api/student/portal/login', { slug, code: saved }); return true; } catch (e) {
          if (e.status !== 401) throw e;
          try { localStorage.removeItem(TRIAL_KEY); } catch (x) { /* 무시 */ } // 지워진 번호: 새로 받는다
        }
      }
      const got = await api('POST', '/api/student/portal/trial-claim', { slug });
      try { localStorage.setItem(TRIAL_KEY, got.code); } catch (e) { /* 무시 */ }
      return true;
    } catch (e) { autoErr = e; return false; }
  }

  async function start() {
    if (framed) window.parent.postMessage({ previewAt: location.pathname }, location.origin); // 교사 화면에 지금 위치만 알린다
    try {
      school = await api('GET', `/api/public/schools/${encodeURIComponent(slug)}${asQ}`);
      if (school.trialClaim && !school.me && !framed && !autoTried && await autoTrial()) {
        school = await api('GET', `/api/public/schools/${encodeURIComponent(slug)}`);
        // 막 들어왔고 아직 안 낸 신청이 하나뿐이면 그 신청 화면으로 바로 간다(목록으로 돌아오면 다시 넘기지 않는다)
        const todo = school.me ? school.items.filter((it) => it.status === 'open' && !it.submitted) : [];
        if (todo.length === 1) return location.replace(todo[0].url);
      }
      draw();
      if (autoErr && !school.me) { const box = root.querySelector('form'); if (box) box.prepend(fail(autoErr)); autoErr = null; }
      if (qrError && !school.me) { const box = root.querySelector('form'); if (box) box.prepend(el('div', { class: 'banner bad', role: 'alert' }, '쪽지의 QR이 예전 것입니다. 새 쪽지를 받거나 신청코드를 직접 넣어 주세요.')); }
      qrError = null;
    } catch (e) {
      mount(root, head(''), el('div', { class: 'banner bad', role: 'alert' }, e.message));
    }
  }
  window.addEventListener('pageshow', (ev) => { if (ev.persisted) location.reload(); });
  enterByQr().then((e) => { qrError = e; start(); });
})();
