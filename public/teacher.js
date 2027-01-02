'use strict';
/* 교사 화면: 준비 → 접수 확인 → 배정·공개. 문구는 핵심 단어만, 주의할 내용은 누를 때 확인 창으로 묻는다. */
(function () {
  const root = document.getElementById('app');
  const STEPS = [['PREP', '준비'], ['OPEN', '접수 중'], ['CLOSED', '마감'], ['REVIEW', '배정 검토'], ['PUBLISHED', '공개']];
  const STAGE = { 1: '1지망', 2: '2지망', 3: '3지망', R: '남은 자리' };
  const SAMPLE = '학년,반,번호,이름\n1,1,1,김하나\n1,1,2,이두리\n1,2,1,박세찬\n';
  let teacher = null;
  let d = null; // 현재 모집의 서버 상태
  let issued = null; // 방금 발급한 코드(원문은 이 화면에서만, 한 번만)

  const fail = (e) => el('div', { class: 'banner bad', role: 'alert' }, e.message, e.data && e.data.errors ? el('ul', {}, e.data.errors.map((x) => el('li', {}, x)), e.data.errorCount > e.data.errors.length ? el('li', {}, `… 외 ${e.data.errorCount - e.data.errors.length}건`) : null) : null);
  const msgBox = () => el('div', {});
  const intOrNull = (v) => (String(v).trim() === '' ? null : Number(v));
  const toLocalInput = (isoStr) => {
    if (!isoStr) return '';
    const t = new Date(isoStr);
    return new Date(t.getTime() - t.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  };
  const fromLocalInput = (v) => (v ? new Date(v).toISOString() : null);
  // 코드만 쓰는 모집(이름 없는 명단)의 학생은 학년·반이 0이고 번호만 있다
  const sNo = (s) => (s.grade === 0 && s.class === 0 ? `${s.number}번` : `${s.grade}-${s.class}-${s.number}`);
  // 이름: 서버가 준 것이 없으면(이름을 저장하지 않는 서버) 이 창에서 연 대조표에서 찾는다. 브라우저 안에서만 맞추고 서버로 보내지 않는다
  const lName = (s) => s.name || schoolNames.get(`${s.grade}-${s.class}-${s.number}`) || ''; // 내려받는 파일(엑셀·출석부)에만 쓴다
  // 화면에는 이름을 띄우지 않는다(이름 저장 잠금): 대조표를 열어 두어도 화면은 학번만, 이름은 내려받는 파일에만
  const vName = (s) => (teacher.codeOnly ? '' : s.name || '');
  const sName = (s) => `${sNo(s)} ${vName(s)}`.trim();
  const showNames = () => !teacher.codeOnly;
  const sHit = (s, q) => !q || (vName(s) && vName(s).includes(q)) || `${s.grade}-${s.class}-${s.number}`.includes(q) || `${s.grade}${String(s.class).padStart(2, '0')}${String(s.number).padStart(2, '0')}`.includes(q);
  // 모집의 대상 학년: 0 = 전교생, 그 밖에는 고른 학년을 이어 쓴 수(12 = 1·2학년)
  const gradesOf = (g) => (g ? String(g).split('').map(Number) : []);
  const gradeName = (g) => (g ? `${gradesOf(g).join('·')}학년` : '전교생');
  /** 대상 고르기: 「전교생」 또는 학년 여러 개(초등 1~6학년까지). .value 는 서버에 보낼 수(0, 1, 12, 456 …) */
  const gradeSelect = (value, id) => {
    const on = new Set(gradesOf(value || 0));
    const box = el('div', { class: 'grade-pick', id, role: 'group', 'aria-label': '대상 학년' });
    const draw = () => box.replaceChildren(
      el('button', { type: 'button', class: on.size ? '' : 'on', 'aria-pressed': String(!on.size), onclick: () => { on.clear(); draw(); } }, '전교생'),
      ...[1, 2, 3, 4, 5, 6].map((g) => el('button', { type: 'button', class: on.has(g) ? 'on' : '', 'aria-pressed': String(on.has(g)), title: `${g}학년`, onclick: () => { if (on.has(g)) on.delete(g); else on.add(g); draw(); } }, `${g}`)));
    Object.defineProperty(box, 'value', { get: () => Number([...on].sort((a, b) => a - b).join('')) || 0 });
    draw();
    return box;
  };
  class Cancel extends Error {}
  /**
   * 확인 창. 브라우저 기본 확인 창(confirm)은 환경에 따라 뜨지 않아 버튼이 먹통처럼 보일 수 있어, 화면 안의 창으로 묻는다.
   * 첫 줄은 제목, 나머지는 설명. "확인"이면 계속하고 "취소"면 Cancel 을 던져 동작을 멈춘다.
   */
  function ask(text, okLabel = '확인', cancelLabel = '취소', opts = {}) {
    const [title, ...rest] = String(text).split('\n');
    // 되돌릴 수 없는 동작(opts.risky): 안전한 쪽(취소·돌아가기)이 강조·기본 포커스를 받고, 실행 단추는 옅은 빨강. 엔터 한 번으로 실행되지 않는다
    const risky = !!opts.risky;
    return new Promise((resolve, reject) => {
      const done = (ok) => { dlg.close(); dlg.remove(); if (ok) resolve(); else reject(new Cancel()); };
      const dlg = el('dialog', { class: risky ? 'confirm risky' : 'confirm' }, el('h2', {}, title),
        rest.length ? el('p', { class: 'confirm-text' }, rest.join('\n')) : null,
        el('div', { class: 'row' }, el('button', { class: risky ? 'primary grow safe' : 'gray', autofocus: risky, 'data-role': 'cancel', onclick: () => done(false) }, cancelLabel),
          el('button', { class: risky ? 'danger' : 'primary grow', autofocus: !risky, 'data-role': 'ok', onclick: () => done(true) }, okLabel)));
      dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); done(false); }); // Esc
      document.body.append(dlg);
      dlg.showModal();
    });
  }
  /** 되돌릴 수 없는 동작의 확인 창: 기본 포커스는 「취소」 쪽 */
  const askRisky = (text, okLabel = '확인', cancelLabel = '취소') => ask(text, okLabel, cancelLabel, { risky: true });
  /** 알림 창(확인만) */
  function tell(text) {
    return ask(text).catch(() => {});
  }
  /** 저장 뒤, 고친 내용 때문에 다시 미제출이 된 신청이 있으면 알려 준다 */
  const tellReset = (res) => (res && res.reset > 0 ? tell(`제출 ${res.reset}건이 다시 미제출이 되었습니다\n고른 프로그램이 없어지거나 참여할 수 없게 된 학생입니다. 학생이 다시 고르거나, 확인해 대신 입력해 주세요.`) : null);

  /** 버튼 동작 공통: 중복 클릭 방지, 오류는 가까운 곳에 표시 */
  function action(box, fn) {
    return async (ev) => {
      const b = ev.currentTarget;
      b.disabled = true;
      box.replaceChildren();
      try {
        await fn();
      } catch (e) {
        if (e.status === 401) return boot();
        if (!(e instanceof Cancel)) box.replaceChildren(fail(e));
      } finally {
        if (b.isConnected) b.disabled = false; // 화면이 그대로면(내려받기 등) 버튼을 다시 누를 수 있게
      }
    };
  }

  let demoFree = false; // 자유학기 체험도 열어 두었는가
  let demoOn = false; // 이 서버가 「체험해 보기」를 열어 두었는가
  /** 체험 학교의 안내 띠: 학생으로 들어가 보기 · 가상 대조표 */
  let demoWho = null, schoolList = null; // 체험: 마지막으로 들어가 본 학생
  let demoBookAll = false; // 체험: 이 창이 모든 학생의 코드를 안다(대조표를 재발급 없이 다시 받을 수 있다)
  function demoBar() {
    const box = el('span', { class: 'muted small' });
    // 어느 학생으로 들어갈지 고른다: 선생님 화면에서 본 그 학생의 신청·결과를 학생 화면에서 그대로 확인할 수 있게
    const enter = async (who) => {
      const w = window.open('', '_blank'); // 누른 순간에 창을 먼저 연다(막히지 않게)
      try {
        const r = await api('POST', '/api/demo/student', who || {});
        if (w) w.location = r.url; else location.href = r.url;
        demoWho = r.student;
        box.textContent = `${r.student.grade}학년 ${r.student.class}반 ${r.student.number}번으로 들어갔습니다`;
      } catch (e) { if (w) w.close(); tell(e.message); }
    };
    const asStudent = () => {
      const list = (schoolList || []).length ? schoolList : (d && d.students ? d.students.map((x) => [x.grade, x.class, x.number]) : []);
      const cur = demoWho || (list[0] ? { grade: list[0][0], class: list[0][1], number: list[0][2] } : { grade: 1, class: 1, number: 1 });
      const num = (v, label, max) => el('input', { type: 'number', inputmode: 'numeric', min: '1', max: String(max), value: String(v), 'aria-label': label });
      const g = num(cur.grade, '학년', 6), c = num(cur.class, '반', 30), n = num(cur.number, '번호', 60);
      const close = () => { dlg.close(); dlg.remove(); };
      const dlg = el('dialog', { class: 'confirm', 'aria-label': '들어갈 학생 고르기' }, el('h2', {}, '어느 학생으로 들어갈까요?'),
        tip('고른 학번의 학생 화면이 새 창으로 열립니다. 선생님 화면에서 본 학생과 같은 학번을 넣으면 같은 결과가 보입니다.'),
        el('div', { class: 'row who-row' }, el('label', { class: 'grow' }, '학년', g), el('label', { class: 'grow' }, '반', c), el('label', { class: 'grow' }, '번호', n)),
        el('div', { class: 'row' }, el('button', { class: 'gray', onclick: close }, '취소'),
          el('button', { class: 'gray', onclick: () => { close(); enter(null); } }, '아무 학생'),
          el('button', { class: 'primary grow', onclick: () => { const who = { grade: Number(g.value), class: Number(c.value), number: Number(n.value) }; close(); enter(who); } }, '들어가기')));
      dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); close(); });
      document.body.append(dlg); dlg.showModal(); n.select();
    };
    // 가상 이름을 넣은 대조표. 이 창이 모든 학생의 코드를 알면(앞서 발급·대조표 열기) 새로 발급하지 않고 그대로 다시 받는다.
    // 모르면 전체 코드를 새로 발급해야 하므로(지금 접속한 학생은 모두 끊김) 먼저 확인 창을 띄운다. 이름은 서버로 가지 않는다
    const A = '김이박최정강조윤장임한오서신권황안송류전', B = ['하늘', '바다', '서연', '민준', '지우', '도윤', '하은', '예준', '수아', '시우', '지호', '서윤', '주원', '채원', '건우', '다은', '현우', '유나', '선우', '가을', '우진', '소율', '은호', '나연', '태윤'];
    const fakeBook = (codes) => downloadBlob('찜콩_학생_대조표(체험용_가상_이름).xlsx', xlsxBlob(WorkbookForm.buildSchoolCodeSheet({ title: teacher.schoolName,
      codes: codes.map((c, i) => ({ ...c, name: A[(i * 7) % A.length] + B[(i * 3 + c.class) % B.length] })) })));
    const knownAll = (list) => list.length > 0 && list.every((x) => !x.hasCode || schoolCodes.has(sKey(x)));
    const bookLabel = () => (demoBookAll ? '대조표 다시 받기' : '새 코드로 대조표 받기');
    const bookBtn = el('button', { class: 'mini gray', 'data-demo': 'book' }, bookLabel());
    const book = async () => {
      try {
        const list = (await api('GET', '/api/teacher/school/roster')).students.filter((x) => !x.trial);
        if (knownAll(list)) { // 재발급 없이: 이 창이 아는 코드로 다시 만든다
          demoBookAll = true; bookBtn.textContent = bookLabel();
          fakeBook(list.map((x) => ({ grade: x.grade, class: x.class, number: x.number, code: schoolCodes.get(sKey(x)) || '' }))); bookSaved = true;
          box.textContent = '코드는 그대로 · 받은 파일을 「대조표 열기」로 열어 보세요';
          return;
        }
        if (list.some((x) => x.hasCode)) await askRisky(`전체 코드를 새로 발급할까요?\n이 창은 지금 코드를 모릅니다. 대조표를 만들려면 ${list.length}명의 코드를 모두 새로 발급해야 하고, 지금 접속한 학생은 모두 끊깁니다. 예전 쪽지·대조표는 쓸 수 없게 됩니다.\n이미 받은 대조표가 있으면 「취소」 뒤 학교 설정에서 「대조표 열기」로 여세요.`, '전체 재발급하고 받기', '취소');
        const codes = (await api('POST', '/api/teacher/school/codes', { mode: 'all' })).codes;
        schoolCodes = new Map(codes.map((c) => [sKey(c), c.code]));
        freshCodes = new Map(schoolCodes); demoBookAll = true; keepCodes();
        fakeBook(codes); bookSaved = true;
        bookBtn.textContent = bookLabel();
        box.textContent = '받은 파일을 「대조표 열기」로 열어 보세요';
      } catch (e) { if (!(e instanceof Cancel)) tell(e.message); }
    };
    bookBtn.addEventListener('click', book);
    // 동료 선생님들이 학생이 되어 보는 QR: 들어오는 기기마다 다른 학번을 저절로 받는다
    const shareQr = () => {
      const close = () => { dlg.close(); dlg.remove(); };
      const link = el('div', { class: 'url' });
      const dlg = el('dialog', { class: 'confirm', 'aria-label': '체험 QR' }, el('h2', {}, '휴대전화로 학생이 되어 보세요'),
        el('img', { class: 'qr demo-qr', alt: '체험 QR', src: '/api/teacher/school/qr.svg' }), link,
        el('p', { class: 'confirm-text' }, '찍으면 기기마다 다른 학번을 받고, 버전 1과 버전 2를 골라 신청해 봅니다.\n가상 자료이며 만든 지 3시간 뒤 모두 지워집니다.'),
        el('div', { class: 'row' }, el('button', { class: 'gray', onclick: async () => { try { await navigator.clipboard.writeText(link.textContent); notice('주소를 복사했습니다'); } catch (e) { notice('주소를 길게 눌러 복사해 주세요'); } } }, '주소 복사'), el('button', { class: 'primary grow', autofocus: true, onclick: close }, '닫기')));
      dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); close(); });
      document.body.append(dlg); dlg.showModal();
      api('GET', '/api/teacher/rounds').then((r) => { link.textContent = r.schoolUrl; }).catch(() => {}); // QR 과 같은 주소
    };
    return el('div', { class: 'demo-bar no-print' }, el('b', {}, '체험 중'), el('span', {}, '가상 자료'),
      el('button', { class: 'mini', onclick: asStudent }, '학생 화면 보기'),
      teacher.demoGroup ? el('button', { class: 'mini', onclick: shareQr }, '체험 QR 함께 쓰기') : bookBtn,
      teacher.demoGroup ? el('button', { class: 'mini gray', onclick: async (ev) => {
        const b = ev.currentTarget; b.disabled = true;
        try { const r = await api('POST', '/api/demo/crowd', {}); box.textContent = r.count ? `버전 1에 가상 학생 ${r.count}명이 신청했습니다` : '더 신청할 가상 학생이 없습니다'; } catch (e) { tell(e.message); }
        b.disabled = false;
      } }, '가상 학생 신청시키기') : null, box);
  }

  async function boot() {
    try {
      const me = await api('GET', '/api/teacher/me');
      teacher = me.teacher;
      // 로그인이 풀렸거나 다른 계정이면, 이 탭이 기억하던 코드는 지운다
      try { for (const k of Object.keys(sessionStorage)) if (k.startsWith('codes:') && (!teacher || k !== 'codes:' + teacher.loginId)) sessionStorage.removeItem(k); } catch (e) { /* 저장소를 못 쓰는 환경 */ }
      loadCodes();
      demoOn = !!me.demoOn; demoFree = !!me.demoFree;
      if (!teacher) return renderAuth(me.signupCodeRequired);
      Front.stop();
      document.body.classList.remove('front-on');
      inboxMount();
      if (location.hash === '#school') return renderSchool();
      const id = Number(location.hash.replace('#round-', ''));
      if (id) return openRound(id);
      if (location.hash.startsWith('#group-')) openGroup = location.hash.slice(7);
      renderRounds();
    } catch (e) {
      mount(root, fail(e));
    }
  }

  let schoolBack = null; // 학교 설정으로 오기 전에 보던 모집(돌아가는 단추를 보여 준다)
  let focusNew = false; // 모집 목록을 그린 뒤 「새 모집」 이름 칸에 커서를 둔다
  let guiding = false; // 학교 설정에 첫 설정 안내가 떠 있는 동안
  let bookSaved = false; // 이 창에서 「대조표 저장」을 눌렀는지(첫 설정 안내에서 다음 단계를 강조할 때 쓴다)
  const goSchool = () => { location.hash = 'school'; renderSchool().catch((e) => tell(e.message)); };
  const goNewRound = () => { schoolBack = null; focusNew = true; location.hash = ''; renderRounds().catch((e) => tell(e.message)); };
  /**
   * 첫 설정 안내: 학번 등록 → 학생 코드 발급·대조표 저장 → 첫 모집 만들기.
   * 새 화면이나 강제 단계가 아니라, 지금 할 일 하나를 알려 주고 기존 화면으로 이어 준다. 준비가 끝난 학교에는 나오지 않는다.
   */
  function setupGuide(school, roundCount, at) {
    if (!teacher.codeOnly || !school) return null;
    const done = [school.students > 0, school.students > 0 && school.coded > 0, roundCount > 0];
    if (done.every(Boolean)) return null;
    if (roundCount > 0 && at === 'list' && !teacher.admin) return null;
    const cur = done.indexOf(false);
    const names = ['학번 등록', '학생 코드 발급 · 대조표 저장', '첫 모집 만들기'];
    const steps = el('ol', { class: 'guide-steps' }, names.map((n, i) => el('li', { class: done[i] ? 'done' : i === cur ? 'now' : '', 'aria-current': i === cur ? 'step' : null }, el('b', {}, done[i] ? '✓' : String(i + 1)), n)));
    let text, btn = null;
    if (cur < 2 && !teacher.admin) text = '학번 등록과 코드 발급은 학교 관리자 선생님이 합니다.';
    else if (cur === 0) {
      text = at === 'school' ? '아래 「전교생 학번」에 명렬표(엑셀)를 올려 주세요.' : '먼저 전교생 학번을 등록합니다(학기 초에 한 번).';
      if (at === 'list') btn = el('button', { class: 'primary', onclick: goSchool }, '학번 등록하러 가기');
    } else if (cur === 1) {
      text = at === 'school' ? '아래 「전교생 코드 발급」을 누른 뒤, 이어서 뜨는 「대조표 받기」를 눌러 주세요.' : `학번 ${school.students}명 등록됨. 이제 학생 코드를 발급합니다.`;
      if (at === 'list') btn = el('button', { class: 'primary', onclick: goSchool }, '학생 코드 발급하러 가기');
    } else {
      const wait = at === 'school' && schoolIssued && schoolIssued.some((c) => c.fresh) && !bookSaved; // 방금 발급하고 아직 저장하지 않았다
      text = at === 'school' ? (wait ? '새 코드는 지금만 볼 수 있습니다. 「대조표 받기」를 먼저 누른 뒤 첫 모집을 만드세요.' : '학생 준비가 끝났습니다. 이제 첫 모집을 만듭니다.') : '학생 준비가 끝났습니다. 아래 「새 모집」에 이름을 적고 「만들기」를 누르세요.';
      if (at === 'school') btn = el('button', { class: wait ? '' : 'primary', onclick: goNewRound }, '첫 모집 만들기 →');
    }
    return el('section', { class: 'card guide no-print', 'aria-label': '첫 설정 안내' }, el('h2', {}, '처음 한 번만 준비합니다'), steps,
      el('div', { class: 'row guide-now' }, el('p', { class: 'grow' }, text), btn));
  }

  /** 설명은 핵심 한 줄만 보이고, 나머지는 그 줄 끝 「?」를 눌러 본다 */
  /** 이름 저장 잠금의 사실 그대로(서버에 남는 것·남지 않는 것·공용 PC 주의) */
  const PRIVACY_FACT = '학번과 신청 내역은 서버에 저장되고, 이름은 선생님 PC의 대조표에만 있습니다. 대조표·출석부 파일은 공용 PC에 남기지 마세요.';
  const brief = (one, ...more) => el('div', { class: 'brief' }, el('p', {}, one),
    tip(more));

  function topBar(back) {
    return [topHead(back), teacher.demo ? demoBar() : null];
  }
  /** 학생 공통 QR: 어느 화면에서나 맨 위 QR 아이콘으로 크게 보고, 프린터 단추로 종이에 뽑는다(학생이 들어오는 길은 이 QR 하나) */
  function schoolQrDialog(open) {
    const link = el('div', { class: 'url' });
    const print = el('button', { class: 'gray qr-print-btn', type: 'button', id: 'qrPrint', 'aria-label': '인쇄', title: '인쇄', onclick: () => {
      dlg.close();
      printSheet(el('div', { class: 'print-root qr-paper' }, el('h1', {}, teacher.schoolName), el('p', { class: 'qr-paper-sub' }, '찜콩 · 학생 신청'),
        el('img', { alt: '학생 공통 QR', src: '/api/teacher/school/qr.svg' }), el('p', { class: 'qr-paper-url' }, link.textContent)));
    } }, el('span', { class: 'icon-print', 'aria-hidden': 'true' }));
    const box = msgBox();
    // ① 학번 · 결번: 반마다 끝 번호와 결번만 적으면 학번이 맞춰지고 새 학번의 코드가 바로 발급된다(학교 관리자)
    const stepNumbers = action(box, async () => {
      const cur = (await api('GET', '/api/teacher/school/roster')).students.filter((x) => !x.trial);
      const had = new Set(cur.map(sKey));
      dlg.close();
      numbersDialog(had, async (students) => {
        try {
          const keys = new Set(students.map(sKey)), added = [...keys].filter((k) => !had.has(k)).length, removed = [...had].filter((k) => !keys.has(k)).length;
          if (!added && !removed) { notice('지금 학번과 같습니다 · 바꿀 것이 없습니다'); return schoolQrDialog(); }
          if (had.size) await ask(`학번을 맞출까요?\n새로 들어오는 학생 ${added}명 · 빠지는 학생 ${removed}명${removed ? '\n빠진 학생의 코드는 더 쓸 수 없고, 그 학생의 신청도 함께 지워집니다.' : ''}\n이미 있는 학생의 코드 · 신청 · 배정은 그대로 둡니다.`, '맞추기');
          await api('PUT', '/api/teacher/school/numbers', { students: students.map((x) => ({ grade: x.grade, class: x.class, number: x.number })) });
          const out = await api('POST', '/api/teacher/school/codes', { mode: 'missing' });
          for (const x of out.codes) schoolCodes.set(sKey(x), x.code);
          keepCodes();
          notice(`학번 ${students.length}명 · 새 코드 ${out.codes.length}명 발급`);
          if (where === 'list' && location.hash === '#school') await renderSchool();
          schoolQrDialog('slips');
        } catch (e) { if (!(e instanceof Cancel)) tell(e.message); }
      });
    });
    // ② 개인 QR 쪽지: 전체 · 반 · 학번 한 명을 골라 바로 뽑는다. 대조표는 묻지 않는다(코드를 볼 수 없는 학생은 확인 뒤 새로 발급)
    const toPic = (svg) => { const pic = svg ? new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement : null; return pic && pic.nodeName === 'svg' ? document.importNode(pic, true) : null; };
    const qrOf = async (codes) => { const out = []; for (let i = 0; i < codes.length; i += 300) out.push(...(await api('POST', '/api/teacher/school/slip-qr', { codes: codes.slice(i, i + 300) })).svgs); return out; };
    const slipOf = (x, svg) => { const q = el('div', { class: 'slip-qr', 'aria-hidden': 'true' }); const pic = toPic(svg); if (pic) q.append(pic);
      return el('div', { class: 'slip' }, el('div', { class: 'slip-text' }, el('div', { class: 'small' }, teacher.schoolName), el('div', { class: 'slip-who' }, `${x.grade}학년 ${x.class}반 ${x.number}번`), el('div', { class: 'code' }, schoolCodes.get(sKey(x)))), q); };
    const sel = { mode: 'all', cls: null, one: null }; // 전체 · 반 · 개인
    let roster = null;
    const parseNo = (v) => { // 10312 · 1312 · 1-3-12 · 1 3 12
      const p = String(v).trim().split(/[^0-9]+/).filter(Boolean).map(Number);
      if (p.length === 3) return { grade: p[0], class: p[1], number: p[2] };
      const d = String(v).replace(/[^0-9]/g, '');
      if (d.length === 5) return { grade: Number(d[0]), class: Number(d.slice(1, 3)), number: Number(d.slice(3)) };
      if (d.length === 4) return { grade: Number(d[0]), class: Number(d[1]), number: Number(d.slice(2)) };
      return null;
    };
    const chosen = () => (!roster ? [] : sel.mode === 'all' ? roster : sel.mode === 'class' ? roster.filter((x) => `${x.grade}-${x.class}` === sel.cls) : sel.one ? [sel.one] : []);
    const slipsView = el('div', { class: 'slip-pick' });
    const printSel = action(box, async () => {
      const list = chosen();
      if (!list.length) throw new Error(sel.mode === 'one' ? '학번을 적어 주세요.' : '뽑을 학생이 없습니다.');
      const need = list.filter((x) => !schoolCodes.has(sKey(x)));
      if (need.length) {
        const old = need.filter((x) => x.hasCode).length;
        if (old) await askRisky(`${old}명은 코드를 볼 수 없어 새로 발급합니다\n예전에 발급한 코드라 서버에 보관되어 있지 않습니다. 새로 발급하면 그 학생에게 이미 나눠 준 쪽지는 쓸 수 없게 됩니다.\n(대조표가 있으면 학교 설정에서 한 번 열어 두면 새로 발급하지 않아도 됩니다)`, '새로 발급하고 뽑기');
        for (let i = 0; i < need.length; i += 500) for (const x of (await api('POST', '/api/teacher/school/codes', { mode: 'some', students: need.slice(i, i + 500).map((s) => ({ grade: s.grade, class: s.class, number: s.number })) })).codes) schoolCodes.set(sKey(x), x.code);
        for (const x of need) x.hasCode = true;
        keepCodes();
      }
      const svgs = await qrOf(list.map((x) => schoolCodes.get(sKey(x))));
      const classes = new Map();
      list.forEach((x, i) => { const k = `${x.grade}학년 ${x.class}반`; if (!classes.has(k)) classes.set(k, []); classes.get(k).push(slipOf(x, svgs[i])); });
      dlg.close();
      if (need.length && location.hash === '#school') await renderSchool();
      printSheet(el('div', { class: 'print-root' }, [...classes].map(([k, slips]) => el('div', { class: 'slip-class' }, el('h3', {}, `${k} · ${slips.length}명`), el('p', { class: 'cut-note' }, '✂ 점선을 따라 잘라 한 명씩 나눠 주세요'), el('div', { class: 'slips' }, slips)))));
    });
    const drawSlips = () => {
      const tab = (mode, label) => el('button', { type: 'button', class: 'lf' + (sel.mode === mode ? ' on' : ''), onclick: () => { sel.mode = mode; drawSlips(); } }, label);
      const classes = [...new Set(roster.map((x) => `${x.grade}-${x.class}`))];
      if (sel.mode === 'class' && !classes.includes(sel.cls)) sel.cls = classes[0] || null;
      const list = chosen(), need = list.filter((x) => !schoolCodes.has(sKey(x))).length;
      const found = el('div', { class: 'slip-found' });
      const showOne = async () => {
        found.replaceChildren();
        const x = sel.one;
        if (!x) return;
        if (!schoolCodes.has(sKey(x))) return found.replaceChildren(el('p', { class: 'slip-none' }, `${x.grade}학년 ${x.class}반 ${x.number}번 · ${x.hasCode ? '코드를 볼 수 없습니다(인쇄를 누르면 새로 발급)' : '아직 코드가 없습니다(인쇄를 누르면 발급)'}`));
        const slip = slipOf(x, null); slip.classList.add('one'); found.replaceChildren(slip);
        try { const pic = toPic((await qrOf([schoolCodes.get(sKey(x))]))[0]); if (pic && sel.one === x) slip.querySelector('.slip-qr').replaceChildren(pic); } catch (e) { /* QR 없이도 코드는 보인다 */ }
      };
      const find = el('input', { type: 'text', inputmode: 'numeric', id: 'slipFind', 'aria-label': '학번', placeholder: '학번 · 예) 10312 또는 1-3-12', value: sel.text || '' });
      const count = el('span', { class: 'slip-count' });
      const tally = () => { const l = chosen(), n = l.filter((x) => !schoolCodes.has(sKey(x))).length; count.textContent = l.length ? `${l.length}명${n ? ` · 새로 발급 ${n}명` : ''}` : ''; };
      find.addEventListener('input', () => {
        sel.text = find.value;
        const k = parseNo(find.value);
        sel.one = k ? roster.find((x) => x.grade === k.grade && x.class === k.class && x.number === k.number) || null : null;
        if (k && !sel.one) found.replaceChildren(el('p', { class: 'slip-none' }, '등록되지 않은 학번입니다')); else showOne();
        tally();
      });
      slipsView.replaceChildren(...[
        el('div', { class: 'lf-group slip-mode', role: 'group', 'aria-label': '뽑을 범위' }, tab('all', '전체'), tab('class', '반'), tab('one', '개인')),
        sel.mode === 'class' ? el('div', { class: 'slip-classes', role: 'group', 'aria-label': '반' }, classes.map((k) => el('button', { type: 'button', class: 'lf' + (k === sel.cls ? ' on' : ''), onclick: () => { sel.cls = k; drawSlips(); } }, k))) : null,
        sel.mode === 'one' ? [find, found] : null,
        el('div', { class: 'row slip-go' }, el('button', { type: 'button', class: 'primary slip-print', id: 'slipPrint', title: '쪽지 인쇄', onclick: printSel }, el('span', { class: 'icon-print light', 'aria-hidden': 'true' }), '인쇄'), count, el('span', { class: 'grow' }), el('button', { type: 'button', onclick: () => dlg.close() }, '닫기'))].flat().filter(Boolean));
      tally();
      if (sel.mode === 'one') { showOne(); find.focus(); }
    };
    const qrView = el('div', {}, el('img', { class: 'qr', alt: '학생 공통 QR', src: '/api/teacher/school/qr.svg' }), link,
      el('div', { class: 'row' }, print, el('span', { class: 'grow' }), el('button', { type: 'button', onclick: () => dlg.close() }, '닫기')));
    const view = el('div', { class: 'prep-view' }, qrView), steps = el('div', { class: 'prep-steps' });
    let at = 'qr';
    const show = (v) => { at = v; box.replaceChildren(); view.replaceChildren(v === 'slips' ? slipsView : qrView); drawSteps(); };
    const openSlips = action(box, async () => {
      await pullCodes();
      roster = (await api('GET', '/api/teacher/school/roster')).students.filter((x) => !x.trial);
      if (!roster.length) throw new Error(teacher.admin ? '먼저 ① 학번을 등록해 주세요.' : '학교 관리자가 학번을 먼저 등록해야 합니다.');
      show('slips'); drawSlips();
    });
    const step = (n, icon, label, fn, id, on) => el('button', { type: 'button', class: 'prep-step' + (on ? ' on' : ''), id, 'aria-current': on ? 'step' : null, title: label, onclick: fn }, el('span', { class: 'prep-n' }, String(n)), el('span', { class: `prep-ico ${icon}`, 'aria-hidden': 'true' }), el('span', { class: 'prep-label' }, label));
    const arrow = () => el('span', { class: 'prep-arrow', 'aria-hidden': 'true' }, '›');
    const drawSteps = () => steps.replaceChildren(...[teacher.codeOnly && teacher.admin ? [step(1, 'icon-roll', '학번 · 결번', stepNumbers, 'prepNumbers'), arrow()] : [], teacher.codeOnly ? [step(2, 'icon-slip', '개인 QR 쪽지', openSlips, 'prepSlips', at === 'slips'), arrow()] : [], [step(3, 'icon-qr-dark', '공통 QR', () => show('qr'), 'prepQr', at === 'qr')]].flat());
    const dlg = el('dialog', { class: 'confirm qr-dlg qr-big', 'aria-label': '학생 QR · 학번' }, steps, box, view);
    drawSteps();
    api('GET', '/api/teacher/rounds').then((r) => { link.textContent = r.schoolUrl || ''; if (/^http:\/\/(localhost|127\.)/.test(r.schoolUrl || '')) link.after(el('div', { class: 'banner warn' }, '이 컴퓨터에서만 열리는 주소')); }).catch(() => {});
    dlg.addEventListener('close', () => dlg.remove()); document.body.append(dlg); dlg.showModal();
    if (open === 'slips') openSlips({ currentTarget: steps });
  }
  function topHead(back) {
    return el('header', { class: 'appbar no-print' },
      el('div', { class: 'row' },
        back ? el('button', { class: 'mini gray top-back', 'aria-label': '이전 화면으로', onclick: () => { if (schoolBack && location.hash === '#school') { const id = schoolBack.id; schoolBack = null; return openRound(id); } openGroup = where === 'round' && d && d.round.groupKey ? d.round.groupKey : null; location.hash = openGroup ? `group-${openGroup}` : ''; renderRounds(); } }, '← 이전') : null,
        el('div', { class: 'appbar-title' }, el('span', { class: 'appbar-name' }, teacher.schoolName))),
      el('div', { class: 'row' },
        el('button', { class: 'mini gray qr-top', id: 'qrTop', type: 'button', 'aria-label': '학생 QR · 학번', title: '학생 QR · 학번', onclick: () => schoolQrDialog() }, el('span', { class: 'icon-qr', 'aria-hidden': 'true' })), // 맨 앞: 학번 → 개인 QR 쪽지 → 공통 QR 을 차례로
        inbox.btn || null, // 문의 단추는 위쪽 줄에(화면 구석에 떠서 내용을 가리지 않게)
        el('button', { class: 'mini gray', title: '사용설명서(PDF) 내려받기', onclick: () => window.open('/guide.pdf', '_blank', 'noopener') }, '사용법'),
        el('button', { class: 'mini gray', onclick: () => { if (where === 'round' && d) schoolBack = { id: d.round.id, title: d.round.title }; goSchool(); } }, '학교 설정'),
        el('button', { class: 'mini gray', onclick: async () => { await api('POST', '/api/teacher/logout', {}); try { sessionStorage.removeItem(codesKey()); } catch (e) { /* 없음 */ } schoolNames = new Map(); schoolCodes = new Map(); freshCodes = new Map(); schoolIssued = null; location.replace('/teacher'); } }, '로그아웃')));
  }

  /** 개인정보 처리방침: 학교마다 다른 내용만 적는다. 나머지 조항은 처리방침 화면이 채운다 */
  async function privacyDialog() {
    const { settings, url } = await api('GET', '/api/teacher/privacy');
    const rows = [
      ['officer', '개인정보 보호책임자', '이름 · 직위 · 전화'],
      ['manager', '담당 교사', '이름 · 전화'],
      ['retention', '보유 기간', '비우면 "해당 학기가 끝날 때"'],
      ['place', '운영 위치', '비우면 "학교 안에 설치한 서버"'],
      ['alternative', '동의하지 않는 학생의 신청 방법', '비우면 "종이 신청서"'],
      ['effective', '시행일', '예: 2026년 12월 1일'],
    ].map(([key, label, hint]) => ({ key, label, input: el('input', { type: 'text', id: 'pv-' + key, maxlength: '100', placeholder: hint, value: settings[key], autocomplete: 'off' }) }));
    const msg = el('div', {});
    const close = () => { dlg.close(); dlg.remove(); };
    const save = el('button', { class: 'primary grow', onclick: async () => {
      save.disabled = true;
      try {
        await api('PUT', '/api/teacher/privacy', Object.fromEntries(rows.map((r) => [r.key, r.input.value])));
        close();
      } catch (e) {
        msg.replaceChildren(el('div', { class: 'banner bad', role: 'alert' }, e.message));
        save.disabled = false;
      }
    } }, '저장');
    const dlg = el('dialog', { class: 'confirm privacy-dlg', 'aria-label': '개인정보 처리방침' }, el('h2', {}, '개인정보 처리방침'),
      el('p', { class: 'privacy-url' }, el('a', { href: url, target: '_blank', rel: 'noopener' }, url)),
      rows.map((r) => [el('label', { for: 'pv-' + r.key }, r.label), r.input]), msg,
      el('div', { class: 'row account-links' },
        el('button', { class: 'link small', onclick: () => { close(); changePassword(); } }, '비밀번호 바꾸기'),
        el('button', { class: 'link small', onclick: () => { close(); issueRecovery().catch((e) => tell(e.message)); } }, '비밀번호 복구 코드 새로 받기')),
      el('div', { class: 'row' }, el('button', { class: 'gray', onclick: close }, '닫기'), save));
    document.body.append(dlg);
    dlg.showModal();
  }

  // ───────── 로그인 / 학교 공간 개설 ─────────
  function renderAuth(codeRequired, mode = 'login') {
    inboxHide();
    closePreview();
    const box = msgBox();
    const f = {};
    const field = (key, label, type = 'text', extra = {}) => [el('label', { for: key }, label), (f[key] = el('input', { id: key, type, ...extra }))];
    const isJoin = mode === 'join'; // 초대 코드로 같은 학교에 들어오기
    const isSignup = mode === 'signup' || isJoin;
    const isRecover = mode === 'recover';
    const again = (m) => () => renderAuth(codeRequired, m);
    const way = (title, hint, onclick) => el('button', { type: 'button', class: 'way', onclick }, el('b', {}, title), el('span', {}, hint));
    const form = el('form', { onsubmit: (ev) => { ev.preventDefault(); } },
      isJoin ? [field('inviteCode', '학교 초대 코드', 'text', { autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'XXXX-XXXX-XXXX', class: 'recovery-input' }), field('name', '이름')]
        : isSignup ? [field('schoolName', '학교'), field('name', '이름'), codeRequired ? [field('signupCode', '개설 코드', 'text', { autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: '서비스 운영자에게 받은 코드' }),
          tip('개설 코드는 찜콩 서비스 운영자에게 받습니다. 받은 그대로(띄어쓰기·대소문자까지) 넣으세요.')] : null] : null,
      field('loginId', '아이디', 'text', { autocomplete: 'username', autocapitalize: 'off', spellcheck: 'false' }),
      isRecover ? field('recoveryCode', '복구 코드', 'text', { autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'XXXX-XXXX-XXXX-XXXX', class: 'recovery-input' }) : null,
      isSignup || isRecover
        ? [field('password', isRecover ? '새 비밀번호 · 10자 이상' : '비밀번호 · 10자 이상', 'password', { autocomplete: 'new-password' }), field('password2', '비밀번호 한 번 더', 'password', { autocomplete: 'new-password' })]
        : field('password', '비밀번호', 'password', { autocomplete: 'current-password' }),
      box,
      el('button', { class: 'primary big', type: 'submit', onclick: action(box, async () => {
        const v = Object.fromEntries(Object.entries(f).map(([k, x]) => [k, x.value]));
        if ((isSignup || isRecover) && v.password !== v.password2) throw new Error('두 비밀번호가 서로 다릅니다. 다시 확인해 주세요.');
        delete v.password2;
        if (isRecover) {
          const res = await api('POST', '/api/teacher/recover', { loginId: v.loginId, recoveryCode: v.recoveryCode, newPassword: v.password });
          await showRecovery(res.recoveryCode, '새 비밀번호로 바꿨습니다', '쓴 복구 코드는 이제 쓸 수 없습니다. 아래 새 복구 코드를 적어 두세요.');
          return boot();
        }
        let res;
        try {
          res = await api('POST', isSignup ? '/api/teacher/signup' : '/api/teacher/login', v);
        } catch (e) {
          if (isSignup || (e.code !== 'BAD_LOGIN' && e.code !== 'LOCKED')) throw e;
          f.password.value = '';
          return loginFailed(e, again('recover'));
        }
        if (res.recoveryCode) await showRecovery(res.recoveryCode, '비밀번호 복구 코드', '비밀번호를 잊으면 이 코드로 새 비밀번호를 정합니다. 이 창을 닫으면 다시 볼 수 없으니 안전한 곳에 적어 두세요.');
        boot();
      }) }, isJoin ? '가입' : isSignup ? '만들기' : isRecover ? '새 비밀번호로 바꾸기' : '로그인'),
      isRecover ? tip('복구 코드도 없으면 학교를 개설한 관리자 선생님께 「비밀번호 초기화」를 부탁하세요(학교 설정 → 선생님). 관리자 본인이면 찜콩을 설치·관리하는 분께 요청하세요.') : null);
    // 첫 화면 무대: 어두운 바탕에서 큐브가 QR → 섞기 → 체크로 바뀌고, 아래 세 단계가 차례로 켜진다
    const steps = ['QR로 신청', '버튼 한 번 배정', '한 명도 빠짐없이'].map((t, i) => el('li', {}, el('b', {}, String(i + 1)), t));
    if (!frontCanvas) frontCanvas = el('canvas', { class: 'front-canvas', 'aria-hidden': 'true' });
    document.body.classList.add('front-on');
    mount(root, el('div', { class: 'front' }, frontCanvas,
      el('div', { class: 'front-in' },
        el('div', { class: 'front-copy' },
          el('p', { class: 'front-brand' }, '찜콩'),
          el('h1', {}, el('span', {}, '가위바위보 대신'), el('span', {}, 'QR과 버튼 하나')),
          el('p', { class: 'front-sub' }, '학교 프로그램 신청·배정'),
          el('ol', { class: 'front-steps' }, steps)),
        el('div', { class: 'front-side' },
          // 보조 단추는 모두 카드 안에: 로그인 아래에 「처음이신가요?」 세 갈래(만들기 · 합류 · 체험)를 설명과 함께 둔다
          el('section', { class: 'card' }, el('h2', { class: 'front-title' }, isJoin ? '기존 학교에 합류' : isSignup ? '우리 학교 처음 만들기' : isRecover ? '비밀번호 다시 정하기' : '선생님 로그인'),
            isJoin ? tip('초대 코드는 학교 관리자 선생님께 받습니다. 같은 학교의 모집을 함께 봅니다.') : null,
            isSignup && !isJoin ? tip(codeRequired ? '학교에서 처음 쓰는 선생님이 만듭니다. 개설 코드는 서비스 운영자에게 받습니다.' : '학교에서 처음 쓰는 선생님이 만듭니다. 만든 분이 학교 관리자가 됩니다.') : null,
            form,
            mode === 'login' ? el('p', { class: 'auth-forgot' }, el('button', { class: 'link small', onclick: again('recover') }, '비밀번호를 잊었어요')) : null,
            mode === 'login' ? el('p', { class: 'auth-forgot' }, el('button', { class: 'link small', onclick: () => window.open('/guide.pdf', '_blank', 'noopener') }, '사용설명서 받기 (PDF)')) : null,
            mode === 'login' ? el('div', { class: 'ways' }, el('p', { class: 'ways-title' }, '처음이신가요?'),
              way('우리 학교 처음 만들기', codeRequired ? '개설 코드는 서비스 운영자에게 받습니다' : '학교 공간을 새로 만듭니다', again('signup')),
              way('기존 학교에 합류', '초대 코드는 학교 관리자 선생님께 받습니다', again('join')),
              demoOn ? way('가상 학교로 체험하기', '가입 없이 교사 운영과 학생 신청을 모두 해 봅니다', action(box, async () => { await api('POST', '/api/demo/start', {}); location.hash = ''; await boot(); })) : null,
              demoFree ? way('자유학기 체험하기', '버전 1 자리가 넉넉할 때 · 버전 2 신청 마감 안내', action(box, async () => { await api('POST', '/api/demo/start', { kind: 'free' }); location.hash = ''; await boot(); })) : null)
              : el('p', { class: 'auth-forgot' }, el('button', { class: 'link small', onclick: again('login') }, '← 로그인으로')))))));
    Front.start(frontCanvas, (k) => steps.forEach((li, i) => li.classList.toggle('on', i === k)));
  }
  let frontCanvas = null;

  /** 로그인 실패: 다시 확인해 달라는 창. 잠겼으면 잠겼다고, 비밀번호를 잊었으면 찾기로 */
  function loginFailed(e, toRecover) {
    return new Promise((resolve) => {
      const close = (next) => { dlg.close(); dlg.remove(); resolve(); if (next) next(); };
      const locked = e.code === 'LOCKED';
      const dlg = el('dialog', { class: 'confirm', role: 'alertdialog' },
        el('h2', {}, locked ? '잠시 잠겼습니다' : '아이디와 비밀번호를 다시 확인해 주세요'),
        locked ? el('p', { class: 'confirm-text' }, e.message)
          : el('ul', { class: 'check-list' }, el('li', {}, '아이디의 철자와 대소문자'), el('li', {}, '키보드의 한/영, Caps Lock'), el('li', {}, '비밀번호 앞뒤의 띄어쓰기')),
        el('div', { class: 'row' },
          el('button', { class: 'gray', onclick: () => close(toRecover) }, '비밀번호를 잊었어요'),
          el('button', { class: 'primary grow', autofocus: true, onclick: () => close() }, locked ? '확인' : '다시 입력')));
      dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); close(); });
      document.body.append(dlg);
      dlg.showModal();
    });
  }

  /** 복구 코드를 한 번만 보여 준다. 적어 두었다고 표시해야 닫힌다 */
  function showRecovery(code, title, text, what = '복구 코드', savedLabel = '안전한 곳에 적어 두었습니다') {
    return new Promise((resolve) => {
      const ok = el('button', { class: 'primary grow', disabled: true, onclick: () => { dlg.close(); dlg.remove(); resolve(); } }, '확인');
      const check = el('input', { type: 'checkbox', id: 'rc-saved', onchange: () => { ok.disabled = !check.checked; } });
      const codeBox = el('output', { class: 'recovery-code', 'aria-label': what }, code);
      const copy = el('button', { class: 'mini gray', onclick: async () => {
        try { await navigator.clipboard.writeText(code); copy.textContent = '복사함'; } catch { getSelection().selectAllChildren(codeBox); copy.textContent = '선택함 · Ctrl+C'; }
      } }, '복사');
      const dlg = el('dialog', { class: 'confirm recovery-dlg' }, el('h2', {}, title), el('p', { class: 'confirm-text' }, text),
        el('div', { class: 'row recovery-row' }, codeBox, copy),
        el('label', { class: 'row recovery-saved', for: 'rc-saved' }, check, savedLabel),
        el('div', { class: 'row' }, ok));
      dlg.addEventListener('cancel', (ev) => ev.preventDefault()); // 적어 두기 전에 Esc 로 닫히지 않게
      document.body.append(dlg);
      dlg.showModal();
    });
  }

  /** 비밀번호 바꾸기(관리자가 준 임시 비밀번호를 바꿀 때도) */
  function changePassword() {
    const input = (id, ac) => el('input', { type: 'password', id, autocomplete: ac });
    const cur = input('cp-cur', 'current-password'), n1 = input('cp-new', 'new-password'), n2 = input('cp-new2', 'new-password');
    const msg = el('div', {});
    const close = () => { dlg.close(); dlg.remove(); };
    const go = el('button', { class: 'primary grow', onclick: async () => {
      msg.replaceChildren();
      if (n1.value !== n2.value) return msg.replaceChildren(el('div', { class: 'banner bad', role: 'alert' }, '두 새 비밀번호가 서로 다릅니다.'));
      go.disabled = true;
      try {
        await api('POST', '/api/teacher/password', { password: cur.value, newPassword: n1.value });
        close();
        tell('비밀번호를 바꿨습니다\n다른 곳에 열려 있던 교사 화면은 로그아웃되었습니다.');
      } catch (e) { msg.replaceChildren(el('div', { class: 'banner bad', role: 'alert' }, e.message)); go.disabled = false; }
    } }, '바꾸기');
    const dlg = el('dialog', { class: 'confirm privacy-dlg' }, el('h2', {}, '비밀번호 바꾸기'),
      el('label', { for: 'cp-cur' }, '지금 비밀번호'), cur,
      el('label', { for: 'cp-new' }, '새 비밀번호 · 10자 이상'), n1,
      el('label', { for: 'cp-new2' }, '새 비밀번호 한 번 더'), n2, msg,
      el('div', { class: 'row' }, el('button', { class: 'gray', onclick: close }, '취소'), go));
    document.body.append(dlg);
    dlg.showModal();
  }

  /** 관리자: 다른 선생님의 비밀번호 초기화. 내 비밀번호를 한 번 더 확인하고, 임시 비밀번호를 한 번만 보여 준다 */
  async function resetTeacherPassword(x) {
    const pw = el('input', { type: 'password', id: 'rp-pw', autocomplete: 'current-password' });
    const msg = el('div', {});
    const temp = await new Promise((resolve) => {
      const close = (v) => { dlg.close(); dlg.remove(); resolve(v); };
      const go = el('button', { class: 'danger', 'data-role': 'ok', onclick: async () => {
        go.disabled = true;
        try { close((await api('POST', `/api/teacher/school/teachers/${x.id}/reset-password`, { password: pw.value })).tempPassword); } catch (e) { msg.replaceChildren(el('div', { class: 'banner bad', role: 'alert' }, e.message)); go.disabled = false; }
      } }, '초기화');
      const dlg = el('dialog', { class: 'confirm risky' }, el('h2', {}, `${x.name} 선생님의 비밀번호를 초기화할까요?`),
        el('p', { class: 'confirm-text' }, `임시 비밀번호를 새로 만듭니다. 예전 비밀번호와 복구 코드는 쓸 수 없게 되고, 이 선생님이 열어 둔 화면은 모두 로그아웃됩니다.\n모집과 신청 자료는 그대로입니다.\n\n확인을 위해 내(관리자) 비밀번호를 적어 주세요.`),
        el('label', { for: 'rp-pw' }, '내 비밀번호'), pw, msg,
        el('div', { class: 'row' }, el('button', { class: 'primary grow safe', 'data-role': 'cancel', onclick: () => close(null) }, '취소'), go));
      dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); close(null); });
      document.body.append(dlg);
      dlg.showModal();
    });
    if (!temp) return;
    await showRecovery(temp, `${x.name} 선생님의 임시 비밀번호`, `아이디 ${x.loginId} · 이 창을 닫으면 다시 볼 수 없습니다.\n선생님께 직접 건네 주세요(메신저·메일에 남기지 않기). 선생님은 이 비밀번호로 들어온 뒤 「검사 · 계정」에서 비밀번호를 바꾸고 복구 코드를 새로 받습니다.`, '임시 비밀번호', '선생님께 전했거나 적어 두었습니다');
  }
  /** 복구 코드 새로 받기(지금 비밀번호 확인) */
  async function issueRecovery() {
    const pw = el('input', { type: 'password', id: 'rc-pw', autocomplete: 'current-password' });
    const msg = el('div', {});
    const code = await new Promise((resolve) => {
      const close = (v) => { dlg.close(); dlg.remove(); resolve(v); };
      const go = el('button', { class: 'primary grow', onclick: async () => {
        go.disabled = true;
        try { close((await api('POST', '/api/teacher/recovery-code', { password: pw.value })).recoveryCode); } catch (e) { msg.replaceChildren(el('div', { class: 'banner bad', role: 'alert' }, e.message)); go.disabled = false; }
      } }, '복구 코드 받기');
      const dlg = el('dialog', { class: 'confirm' }, el('h2', {}, '비밀번호 복구 코드'),
        el('p', { class: 'confirm-text' }, '지금 비밀번호를 한 번 더 적어 주세요. 새 코드를 받으면 예전 코드는 쓸 수 없습니다.'),
        el('label', { for: 'rc-pw' }, '비밀번호'), pw, msg,
        el('div', { class: 'row' }, el('button', { class: 'gray', onclick: () => close(null) }, '취소'), go));
      document.body.append(dlg);
      dlg.showModal();
    });
    if (!code) return;
    await showRecovery(code, '새 복구 코드', '비밀번호를 잊으면 이 코드로 새 비밀번호를 정합니다. 이 창을 닫으면 다시 볼 수 없습니다.');
    teacher.hasRecovery = true;
    renderRounds();
  }

  // ───────── 준비 탭 ─────────
  // 준비할 것들을 아래로 늘어놓지 않고, 위의 탭을 눌러 한 번에 하나씩 본다. 알약이 고른 탭으로 미끄러지고 내용은 옆에서 밀려 들어온다.
  const tabAt = new Map(); // 화면 → 고른 탭(다시 그려도 그 자리에 머문다)
  /** 탭 안에 넣을 카드: 제목 앞 번호를 떼고, 접는 카드는 펼친 카드로 바꾼다 */
  function plain(card) {
    if (!card) return null;
    const strip = (t) => t.replace(/^[①-⑳]\s*/, '');
    const h = card.querySelector('h2');
    if (h && h.firstChild && h.firstChild.nodeType === 3) h.firstChild.nodeValue = strip(h.firstChild.nodeValue); // 맨 앞 글자만 고친다(제목 안의 작은 글씨를 지우지 않게)
    else if (h && strip(h.textContent) !== h.textContent) h.textContent = strip(h.textContent);
    if (card.tagName !== 'DETAILS') return card;
    const sum = card.querySelector('summary');
    const sec = el('section', { class: 'card' }, el('h2', {}, strip(sum.textContent)));
    sum.remove();
    sec.append(...card.childNodes);
    return sec;
  }
  /** items: [{ id, label, done, node }] → [탭 줄, 내용, 이전·다음] */
  function tabs(items, opts = {}) {
    const list = items.filter((x) => x && x.node);
    const key = opts.key || (where === 'group' && G ? 'g' + G.group.key : d ? 'r' + d.round.id : '');
    let cur = list.findIndex((x) => x.id === tabAt.get(key));
    if (cur < 0) cur = Math.max(0, list.findIndex((x) => !x.done)); // 처음에는 아직 안 넣은 것부터
    const thumb = el('li', { class: 'steps-thumb', 'aria-hidden': 'true' });
    const lis = list.map((x, i) => el('li', { class: x.done ? 'done' : '' }, el('button', { type: 'button', role: 'tab', onclick: () => go(i) }, x.label)));
    const bar = el('ol', { class: 'steps tabs no-print', role: 'tablist' }, thumb, lis);
    bar.style.setProperty('--n', list.length);
    const body = el('div', { class: 'tab-body' });
    const prev = el('button', { class: 'gray step-back', onclick: () => go(cur - 1) }, '← 이전');
    const next = el('button', { class: 'gray', onclick: () => go(cur + 1) }, '다음 →');
    const go = (i, first) => {
      const dir = i >= cur ? 'from-right' : 'from-left';
      cur = i;
      tabAt.set(key, list[i].id);
      thumb.style.setProperty('--i', i);
      lis.forEach((li, j) => { li.classList.toggle('sel', j === i); li.firstChild.setAttribute('aria-selected', j === i ? 'true' : 'false'); });
      const node = list[i].node;
      node.classList.remove('from-right', 'from-left');
      body.replaceChildren(node);
      if (!first) { void node.offsetWidth; node.classList.add(dir); }
      prev.disabled = i === 0;
      prev.textContent = i > 0 ? '← ' + list[i - 1].label : '←'; prev.hidden = i === 0;
      next.disabled = i === list.length - 1;
      next.textContent = i < list.length - 1 ? list[i + 1].label + ' →' : '→'; next.hidden = i === list.length - 1;
    };
    go(cur, true);
    return opts.plain ? [bar, body] : [bar, body, el('div', { class: 'row tab-nav no-print' }, prev, el('div', { class: 'grow' }), next)];
  }

  // ───────── 문의함 ─────────
  // 학생이 남긴 문의를 모아 본다. 탭이 아니라 화면 구석의 작은 쪽지 버튼이고, 새 문의가 오면 숫자가 붙는다.
  const inbox = { btn: null, badge: null, panel: null, items: [], open: false, timer: null };
  function inboxMount() {
    if (!inbox.btn) {
      inbox.badge = el('span', { class: 'inbox-badge', hidden: true });
      inbox.btn = el('button', { class: 'inbox-btn no-print', 'aria-label': '문의', title: '문의', onclick: () => inboxToggle() }, el('span', { class: 'icon-mail', 'aria-hidden': 'true' }), inbox.badge);
      inbox.panel = el('aside', { class: 'inbox-panel no-print', 'aria-label': '문의', hidden: true });
      document.body.append(inbox.btn, inbox.panel);
      inbox.timer = setInterval(inboxRefresh, 30000); // 30초마다 새 문의를 확인한다
    }
    inbox.btn.hidden = false;
    inboxRefresh();
  }
  function inboxHide() {
    if (!inbox.btn) return;
    inbox.btn.hidden = true;
    inbox.panel.hidden = true;
    inbox.open = false;
  }
  async function inboxRefresh() {
    if (!teacher || !inbox.btn || inbox.btn.hidden) return;
    try {
      const r = await api('GET', '/api/teacher/inquiries');
      inbox.items = r.items;
      inbox.badge.textContent = r.unread > 99 ? '99+' : String(r.unread);
      inbox.badge.hidden = !r.unread;
      inbox.btn.setAttribute('aria-label', r.unread ? `문의 · 새 문의 ${r.unread}건` : '문의');
      if (inbox.open) inboxDraw();
    } catch (e) { /* 다음 확인 때 다시 읽는다 */ }
  }
  /** 담당자에게 쪽지: 함께 쓰는 선생님에게만 보인다(담당자 본인에게는 없다) */
  function inboxNote() {
    const box = el('textarea', { rows: 4, maxlength: 500, 'aria-label': '쪽지 내용', placeholder: '담당자에게 물어볼 내용' });
    const send = el('button', { class: 'primary', type: 'button' }, '보내기');
    send.onclick = async () => {
      const text = box.value.trim();
      if (!text) return box.focus();
      send.disabled = true;
      try { await api('POST', '/api/teacher/inquiries/staff', { text }); inbox.note = false; inboxDraw(); tell('담당자에게 보냈습니다'); }
      catch (e) { send.disabled = false; tell(e.message); }
    };
    setTimeout(() => box.focus(), 0);
    return el('div', { class: 'inbox-note' }, el('b', { class: 'small' }, '담당자에게 쪽지'), box, el('div', { class: 'row' }, send, el('button', { class: 'gray', type: 'button', onclick: () => { inbox.note = false; inboxDraw(); } }, '취소')));
  }
  function inboxDraw() {
    const fresh = inbox.items.filter((q) => !q.read);
    const seen = inbox.items.filter((q) => q.read);
    if (!inbox.tab) inbox.tab = fresh.length ? 'new' : 'read';
    const list = inbox.tab === 'new' ? fresh : seen;
    const tab = (id, label, n) => el('button', { type: 'button', class: inbox.tab === id ? 'on' : '', 'aria-pressed': inbox.tab === id ? 'true' : 'false', onclick: () => { inbox.tab = id; inboxDraw(); } }, `${label} ${n}`);
    const act = async (path) => { try { await api('POST', path, {}); } catch (e) { /* 다음 확인 때 다시 읽는다 */ } await inboxRefresh(); };
    inbox.panel.replaceChildren(
      el('div', { class: 'row inbox-head' }, el('b', { class: 'grow' }, '문의'),
        teacher && !teacher.admin && !inbox.note ? el('button', { class: 'mini', type: 'button', onclick: () => { inbox.note = true; inboxDraw(); } }, '담당자에게 쪽지') : null,
        el('button', { class: 'mini gray', onclick: () => inboxToggle() }, '닫기')),
      ...(inbox.note && teacher && !teacher.admin ? [inboxNote()] : []),
      el('div', { class: 'seg', role: 'group', 'aria-label': '문의 나누어 보기' }, tab('new', '안 읽음', fresh.length), tab('read', '읽음', seen.length)),
      ...(list.length ? list.map((q) => el('div', { class: 'inbox-item' + (q.read ? '' : ' new') },
        el('div', { class: 'row' }, el('b', { class: 'grow' }, q.who, q.test ? el('span', { class: 'test-chip' }, '테스트') : null), el('span', { class: 'muted small' }, fmtShort(q.at))),
        el('div', { class: 'muted small' }, q.roundTitle),
        el('p', {}, q.text),
        el('div', { class: 'row' },
          q.read ? null : el('button', { class: 'mini', onclick: () => act(`/api/teacher/inquiries/${q.id}/read`) }, '읽음'),
          el('button', { class: 'link', onclick: async () => {
            try { await askRisky('이 문의를 지울까요?', '지우기'); } catch (e) { return; }
            await act(`/api/teacher/inquiries/${q.id}/delete`);
          } }, '지우기')))) : [el('p', { class: 'muted' }, inbox.tab === 'new' ? '새 문의가 없습니다' : '읽은 문의가 없습니다')]),
      el('div', { class: 'row inbox-foot' },
        inbox.tab === 'new' && fresh.length > 1 ? el('button', { class: 'link', onclick: () => act('/api/teacher/inquiries/read') }, '모두 읽음') : null,
        el('span', { class: 'grow' }),
        inbox.items.length ? el('button', { class: 'link danger', onclick: async () => {
          try { await askRisky(`문의 ${inbox.items.length}건을 모두 지울까요? 되돌릴 수 없습니다.`, '전체 지우기'); } catch (e) { return; }
          await act('/api/teacher/inquiries/clear');
        } }, '전체 지우기') : null));
  }
  function inboxToggle() {
    inbox.open = !inbox.open;
    inbox.panel.hidden = !inbox.open;
    if (!inbox.open) return;
    inbox.note = false;
    inbox.tab = null; // 열 때마다: 새 문의가 있으면 '안 읽음'부터
    inboxDraw();
  }

  // ───────── 카드 접기 ─────────
  // 화면이 길어지지 않게, 이미 넣은 카드는 제목 줄만 남긴다. 누르면 펼쳐지고, 펼치거나 접은 상태는 다시 그려도 그대로 둔다.
  const folds = new Map(); // "화면:카드" → 펼침 여부(사용자가 직접 바꾼 것만)
  // 접어 둔 것은 화면을 새로 열어도(새로 고침) 이 창을 닫기 전까지 그대로 둔다
  try { for (const [k, v] of JSON.parse(sessionStorage.getItem('folds') || '[]')) folds.set(k, !!v); } catch (e) { /* 저장소를 못 쓰면 기억하지 않는다 */ }
  const keepFolds = () => { try { sessionStorage.setItem('folds', JSON.stringify([...folds].slice(-60))); } catch (e) { /* 무시 */ } };
  /** 펼침 대신: 작은 글 단추를 누르면 창이 뜬다. kids 는 누를 때 만든다(함수) */
  function popBtn(label, title, kids, cls) {
    return el('button', { class: 'link pop-open', type: 'button', onclick: () => {
      const dlg = el('dialog', { class: 'confirm pop-dlg ' + (cls || ''), 'aria-label': title }, el('h2', {}, title), el('div', { class: 'pop-body' }, kids()),
        el('div', { class: 'row' }, el('span', { class: 'grow' }), el('button', { type: 'button', class: 'gray', onclick: () => dlg.close() }, '닫기')));
      dlg.addEventListener('close', () => dlg.remove()); document.body.append(dlg); dlg.showModal();
    } }, label);
  }
  function fold(card, id, openByDefault) {
    if (!card) return null;
    const key = `${where === 'group' && G ? 'g' + G.group.key : d ? 'r' + d.round.id : ''}:${id}`;
    let det = card;
    if (card.tagName !== 'DETAILS') {
      const h = card.querySelector('h2');
      det = el('details', { class: 'card fold' }, el('summary', {}, h ? h.textContent : ''));
      if (h) h.remove();
      card.className = 'fold-body'; // 카드에 걸어 둔 동작(파일 끌어다 놓기 등)은 그대로 남는다
      det.append(card);
    }
    void openByDefault; void key; void keepFolds;
    det.open = true; det.classList.add('flat'); // 접지 않는다: 펼쳐야 보이는 곳을 줄인다
    return det;
  }

  /** 자주 쓰지 않는 설정은 한 줄로 모아 둔다 */
  function moreCard(cards, open) {
    const list = cards.filter(Boolean);
    for (const c of list) { if (c.tagName === 'DETAILS') c.open = c.open || false; }
    return fold(el('details', { class: 'card more' }, el('summary', {}, '추가 설정'), el('div', { class: 'more-body' }, list)), 'more', open);
  }

  // ───────── 학생 화면 미리보기(휴대전화 모양) ─────────
  // 교사가 프로그램을 고치는 대로(저장 전에도) 학생이 볼 화면을 옆에 보여 준다. 자료는 이 화면에서 틀 안으로 넣어 주며 서버에 저장하지 않는다.
  const preview = { on: false, kind: null, ready: false, data: null, tab: 'form', dock: null, frame: null, tabs: null, toggle: null, base: null, rows: null, rebuild: null, collapsed: false };
  // 기본은 접어 둔다(첫 화면이 단정하게). 펼쳐 둔 사람만 이 브라우저에 기억한다
  preview.collapsed = true;
  // 화면에 들어올 때는 언제나 접힌 채로 시작한다(펴 둔 상태를 기억하지 않는다)
  window.addEventListener('message', (ev) => {
    if (ev.origin !== location.origin || !ev.data) return;
    if (ev.data.previewInquiry) return inboxRefresh(); // 미리보기에서 테스트 쪽지를 보냄
    if (ev.data.previewAt) { preview.at = ev.data.previewAt; return; } // 미리보기 틀이 지금 어느 화면에 있는지(안에서 스스로 돌아다닌다)
    if (!ev.data.previewReady) return;
    preview.ready = true;
    sendPreview();
  });
  function sendPreview() {
    // 미리보기가 안에서 다른 화면(목록·다른 모집)으로 가 있으면, 지금 교사 화면에 맞는 화면으로 다시 부른다
    if (preview.on && preview.kind && preview.kind !== 'portal' && preview.at && preview.at !== `/preview/${preview.kind}`) {
      preview.at = null; preview.ready = false; preview.frame.src = `/preview/${preview.kind}`;
      return;
    }
    if (preview.on && preview.ready && preview.data && preview.frame.contentWindow) preview.frame.contentWindow.postMessage(preview.data, location.origin);
  }
  function showPreview(kind, data, rebuild) {
    if (!preview.dock) {
      preview.frame = el('iframe', { title: '학생 화면 미리보기' });
      preview.tabs = el('div', { class: 'seg preview-tabs', role: 'group', 'aria-label': '미리 볼 화면' }, [['form', '신청 화면'], ['result', '결과 화면']].map(([value, label]) =>
        el('button', { type: 'button', 'data-tab': value, onclick: () => { preview.tab = value; if (preview.rebuild) preview.rebuild(); } }, label)));
      preview.dock = el('aside', { class: 'preview-dock no-print', 'aria-label': '학생 화면 미리보기' },
        // 접었다 펼 수 있다. 접어 둔 상태는 이 브라우저에 기억해 다음에도 그대로 둔다
        el('div', { class: 'preview-head' }, el('b', { class: 'grow' }, '학생 화면 미리보기', el('span', { class: 'muted small' }, ' · 연습용')),
          (preview.toggle = el('button', { class: 'mini gray', onclick: () => {
            preview.collapsed = !preview.collapsed;
            syncDock();
            sendPreview();
          } }))),
        preview.tabs,
        el('div', { class: 'phone' }, preview.frame));
      document.body.append(preview.dock);
    }
    // 미리보기에는 학생 이름을 넘기지 않는다(학번만)
    // 미리보기에서 한 신청을 모집별로 기억하는 이름
    if (data) data.pkey = kind === 'student' ? (d ? 'r' + d.round.id : null) : where === 'group' && G ? G.group.key : where === 'round' && d ? d.round.groupKey : preview.base ? preview.base.key : null;
    if (data && preview.portal) data.portal = preview.portal; // 미리보기의 '목록'이 갈 곳
    if (kind === 'portal') { preview.kind = kind; preview.at = null; preview.frame.src = preview.portal; } // 공통 화면은 실제 화면을 그대로 띄운다(열 때마다 새로 읽는다)
    else if (preview.kind !== kind) { preview.kind = kind; preview.ready = false; preview.at = null; preview.frame.src = `/preview/${kind}`; }
    preview.data = data;
    preview.rebuild = rebuild || null;
    preview.tabs.hidden = kind !== 'group';
    for (const b of preview.tabs.children) b.classList.toggle('on', b.getAttribute('data-tab') === preview.tab);
    preview.dock.hidden = false;
    syncDock();
    sendPreview();
  }
  /** 접힘 상태를 화면에 반영한다. 펼쳐 있을 때만 본문이 옆으로 비켜 준다 */
  function syncDock() {
    preview.dock.classList.toggle('collapsed', preview.collapsed);
    preview.toggle.textContent = preview.collapsed ? '보기' : '접기';
    preview.toggle.setAttribute('aria-expanded', preview.collapsed ? 'false' : 'true');
    document.body.classList.toggle('previewing', !preview.collapsed);
  }
  function closePreview() {
    preview.on = false;
    if (preview.dock) preview.dock.hidden = true;
    document.body.classList.remove('previewing');
  }
  const previewPrograms = (rows) => rows.filter((p) => String(p.name || '').trim()).map((p, i) => ({ id: p.id || -(i + 1), name: String(p.name).trim(), description: p.description || '', place: p.place || '', capacity: p.target || 0, left: p.target || 0 }));
  /** 자유학기 묶음: 시간대들을 학생이 보는 모양으로. 결과 화면은 프로그램을 하나씩 넣은 예시다 */
  function groupPayload(info, slots) {
    const result = preview.tab === 'result';
    return { info, view: { title: info.title, contact: info.contact, student: { grade: 1, class: 1, number: 1, name: '김하늘' },
      slots: slots.map((s, i) => {
        const p = s.programs[i % Math.max(1, s.programs.length)] || { name: '프로그램 이름', place: '' };
        return { slug: s.slug, label: s.label, area: s.area, status: result ? 'published' : 'open', deadlineAt: s.deadlineAt, member: true, programs: s.programs, claim: null, byTeacher: false,
          result: result ? { programName: p.name, place: p.place, picked: i % 2 === 0 } : null };
      }) } };
  }
  /** 지금 단계에서 학생 화면이 어떤 상태인지(준비 단계는 접수가 열렸을 때의 모습) */
  const previewStatus = () => ({ PREP: 'open', OPEN: d.round.deadlinePassed ? 'closed' : d.round.scheduled ? 'scheduled' : 'open', CLOSED: 'closed', REVIEW: 'closed', PUBLISHED: 'published' }[d.round.status]);

  /** 모집 화면에서 편집 중인 프로그램(저장 전 포함)으로 미리보기를 새로 그린다 */
  function pushPreview(rows) {
    preview.rows = rows;
    if (!preview.on || !d) return;
    const list = previewPrograms(rows);
    if (d.round.fcfs) {
      if (!preview.base || preview.base.key !== d.round.groupKey) return;
      const slug = d.joinUrl.split('/r/')[1];
      const slots = preview.base.slots.map((s) => (s.slug === slug ? { ...s, programs: list } : s));
      const payload = { ...groupPayload(preview.base.info, slots), focus: slug };
      payload.view.ranked = !!d.round.ranked; // 1~3지망을 적어 내는 선착순
      payload.view.minPrefs = d.round.minPrefs || 1;
      if (preview.tab !== 'result') for (const s of payload.view.slots) s.status = previewStatus(); // 마감했으면 마감 화면
      return showPreview('group', payload, () => pushPreview(rows));
    }
    const state = previewStatus();
    // 예시 학생: 공개 뒤에는 배정받은 학생, 마감 뒤에는 신청을 낸 학생
    const shown = state === 'published' ? d.students.find((s) => s.result) : state === 'closed' ? d.students.find((s) => s.app && s.app.kind === 'SUBMITTED') : null;
    const got = shown && shown.result && state === 'published' ? d.programs.find((p) => p.id === shown.result.programId) : null;
    showPreview('student', { me: {
      round: { auth: d.round.authMode, slug: 'preview', schoolName: teacher.schoolName, year: d.round.year, title: d.round.title, groupKey: null, contact: d.round.contact, deadlineAt: d.round.deadlineAt, openAt: d.round.openAt, viewUntil: d.round.viewUntil, notice: '', status: state },
      student: (({ grade, class: c, number }) => ({ grade, class: c, number, name: '' }))(shown || d.students.slice().sort((a, b) => a.grade - b.grade || a.class - b.class || a.number - b.number)[0] || { grade: 1, class: 1, number: 1 }), // 화면에는 학번만
      programs: list.map((p) => ({ id: p.id, name: p.name, description: p.description, place: p.place })),
      maxPrefs: Math.min(d.round.maxPrefs || 3, list.length), minPrefs: Math.min(d.round.minPrefs || 1, list.length), taken: [], group: null,
      application: shown && shown.app ? { kind: shown.app.kind, prefs: shown.app.prefs, version: shown.app.version, acceptedAt: shown.app.acceptedAt, receipt: '', byTeacher: !!shown.app.enteredBy, unsubmitted: /^미제출/.test(shown.app.note || '') } : null,
      result: got ? { programName: got.name, place: got.place } : null,
    } });
  }
  /** 모집 목록에서: 준비 중인 자유학기 묶음의 학생 화면을 저장된 프로그램으로 보여 준다 */
  async function listPreview(key) {
    preview.on = true;
    await loadPreviewBase(key);
    const draw = () => showPreview('group', groupPayload(preview.base.info, preview.base.slots), draw);
    draw();
  }
  async function loadPreviewBase(key) {
    preview.base = { key, ...(await api('GET', `/api/teacher/groups/${key}/preview`)) };
  }

  // ───────── 모집 목록 ─────────
  let openGroup = null; // 들어가 있는 자유학기 묶음. null 이면 모집 목록
  let lastList = { rounds: [], setups: [] }; // 마지막으로 읽은 모집 목록(미리보기에서 누른 모집을 찾는다)
  let where = 'list'; // 지금 화면: list 목록 · group 묶음 · round 모집
  async function renderRounds(error) {
    closePreview();
    const box = msgBox();
    if (error && !(error instanceof Cancel)) box.replaceChildren(fail(error));
    // 처음 쓰는 선생님이 가장 먼저 묻는 것: 개인정보는 괜찮은가, 결재는 어떻게 올리나, 가정통신문은 어디 있나
    const brief3 = () => ['「찜콩」은 학교 프로그램 신청·배정에만 쓰는 서비스이며, ' + (teacher.codeOnly ? '학생 이름·연락처·주민등록번호를 서버에 저장하지 않습니다(학년·반·번호와 신청·배정 결과만 저장).' : '학년·반·번호·이름과 신청·배정 결과만 저장하고 연락처·주민등록번호는 받지 않습니다.'),
      teacher.codeOnly ? '학생 이름은 담당 교사 PC의 엑셀 대조표에만 두고 서버로 보내지 않으며, 명단을 내려받을 때 브라우저 안에서 합칩니다. 학생 신청코드는 암호화해 저장하며 학교 관리자만 열람합니다.' : '학생은 학교가 정한 방법(학번·이름 또는 신청코드)으로만 들어오며, 교사 비밀번호와 신청코드는 원문이 아닌 확인값으로 저장합니다.',
      `모집 자료는 담당 교사가 언제든 삭제할 수 있고${teacher.autoDeleteDays ? `, 결과 공개 ${teacher.autoDeleteDays}일 뒤 그 모집 자료가 자동 삭제되도록 설정되어 있습니다` : ''}. 개인정보 처리방침과 가정통신문(안내·동의) 양식을 함께 제공합니다.`].map((x, i) => `${i + 1}. ${x}`).join(String.fromCharCode(10));
    const copy3 = el('button', { class: 'mini gray', onclick: async () => { const ok = await copyText(brief3()); copy3.textContent = ok ? '✓ 복사됨' : '복사 실패'; setTimeout(() => { copy3.textContent = '기안·결재용 3줄 요약 복사'; }, 1800); } }, '기안·결재용 3줄 요약 복사');
    // 이름 저장 잠금 안내는 익명처럼 읽히지 않게 사실대로: 학번·신청 내역은 서버에, 이름은 교사 PC의 대조표에만
    const assure = el('div', { class: 'assure no-print' }, el('div', { class: 'assure-text' }, el('span', { class: 'assure-badge' }, teacher.codeOnly ? '✓ 학생 이름은 서버에 저장되지 않습니다' : '✓ 연락처·주민등록번호는 받지 않습니다'),
      teacher.codeOnly ? el('span', { class: 'assure-fact' }, PRIVACY_FACT) : null), el('span', { class: 'grow' }), copy3,
      el('button', { class: 'mini gray', onclick: () => { tabAt.set('school', 'papers'); goSchool(); } }, '가정통신문 받기'));
    // 복구 코드 안내는 모집 목록을 가리지 않게 화면 맨 아래에 작게 둔다
    const recoveryNote = teacher && !teacher.hasRecovery && !teacher.demo ? el('p', { class: 'recovery-note no-print' }, el('span', {}, '비밀번호를 잊었을 때 쓸 복구 코드가 아직 없습니다'), el('button', { class: 'link', onclick: () => issueRecovery().catch((e) => tell(e.message)) }, '복구 코드 만들기')) : null;
    const { rounds, groups: setups = [], schoolUrl, school } = await api('GET', '/api/teacher/rounds');
    lastList = { rounds, setups };
    schoolBack = null; guiding = false;
    const guide = setupGuide(school, rounds.length + setups.length, 'list');
    const guideBusy = !!guide && !!guide.querySelector('button.primary'); // 안내가 먼저 할 일을 가리키는 동안에는 「만들기」를 강조하지 않는다
    // 한 화면에서 준비하는 자유학기 묶음 안
    if (openGroup && setups.some((g) => g.key === openGroup)) return renderGroup(openGroup, box);
    const stepName = (r) => STEPS.find((s) => s[0] === r.status)[1];
    /** 삭제 아이콘: 반드시 확인 창을 거친 뒤에만 지운다 */
    const trash = (label, text, remove) => el('button', { class: 'icon-btn del-btn', 'aria-label': `${label} 삭제`, title: '삭제', onclick: async (ev) => {
      const b = ev.currentTarget;
      try {
        await askRisky(text, '삭제');
        b.disabled = true;
        await remove();
        await renderRounds();
      } catch (e) {
        if (e instanceof Cancel) return;
        if (e.status === 401) return boot();
        await renderRounds(e);
      }
    } }, el('span', { class: 'icon-trash', 'aria-hidden': 'true' }), el('span', { class: 'del-text' }, '삭제'));
    const row = (r, label) => el('div', { class: 'prog row' },
      el('div', { class: 'grow' }, el('b', {}, label), el('span', {}, `${gradeName(r.grade)} · ${stepName(r)} · ${r.students}명${r.owner ? ` · ${r.owner} 선생님` : ''}`)),
      el('button', { onclick: () => openRound(r.id) }, '열기'),
      el('button', { class: 'gray mini clone-btn', title: '프로그램·정원·안내·참여 제한을 그대로 가져와 새 모집을 만듭니다', onclick: async () => {
        try {
          await ask(`「${label}」을 복제해 새 모집을 만들까요?\n프로그램·정원·안내·참여 제한을 그대로 가져옵니다.\n신청과 배정 결과는 가져오지 않습니다.`, '복제');
          const c = await api('POST', `/api/teacher/rounds/${r.id}/clone`, {});
          openRound(c.id);
        } catch (e) { if (!(e instanceof Cancel)) tell(e.message); }
      } }, '복제'),
      trash(label, `정말 삭제할까요?\n「${label}」 모집의 명부·프로그램·신청·배정 결과가 모두 지워지고 되돌릴 수 없습니다.`, () => api('POST', `/api/teacher/rounds/${r.id}/delete`, {})));
    // 자유학기 묶음은 시간대들을 한 카드에 모은다
    const groups = new Map();
    for (const r of rounds) if (r.groupKey && !r.configured && !r.solo) groups.set(r.groupKey, [...(groups.get(r.groupKey) || []), r]); // 예전 방식 묶음
    const singles = rounds.filter((r) => !r.groupKey || r.solo);

    const title = el('input', { type: 'text', placeholder: '모집 이름', 'aria-label': '모집 이름' });
    const year = el('input', { type: 'number', inputmode: 'numeric', value: String(new Date().getFullYear()), 'aria-label': '학년도' });
    // 자유학기: 기 수와 기마다 영역별 시간대 수를 정하면 시간대마다 모집이 하나씩 만들어진다
    const target = gradeSelect(0, 'newGrade'); // 대상: 전교생 또는 학년 여러 개
    const free = el('input', { type: 'checkbox' });
    const count = (id, from, to, value) => el('select', { id }, Array.from({ length: to - from + 1 }, (_, i) => el('option', { value: String(from + i), selected: from + i === value }, String(from + i))));
    const terms = count('gTerms', 1, 4, 2), topics = count('gTopics', 0, 4, 2), careers = count('gCareers', 0, 4, 0);
    const formHint = el('p', { class: 'muted' }); // (모듈의 preview 와 이름이 겹치지 않게)
    const slotNames = () => {
      const out = [];
      const T = Number(terms.value);
      for (let t = 1; t <= T; t++) for (const [area, n] of [['주제선택', Number(topics.value)], ['진로탐색', Number(careers.value)]]) for (let i = 0; i < n; i++) out.push(`${T > 1 ? t + '기 ' : ''}${area}${n > 1 ? ' ' + 'ABCD'[i] : ''}`);
      return out;
    };
    const freeBox = el('div', { hidden: true },
      el('div', { class: 'three' },
        el('div', {}, el('label', { for: 'gTerms' }, '기 수'), terms)),
      formHint);
    const sync = () => {
      freeBox.hidden = !free.checked;
      const names = slotNames();
      formHint.textContent = '';
    };
    for (const n of [free, terms, topics, careers]) n.addEventListener('change', sync);
    sync();

    // 자유학기 묶음 안: 시간대와 한 번에 하는 일을 보여 준다
    if (openGroup && groups.has(openGroup)) {
      const list = groups.get(openGroup);
      where = 'group';
      location.hash = `group-${openGroup}`;
      mount(root, topBar(true), el('h1', {}, list[0].groupTitle), box, groupCard(list));
      if (list[0].groupMode === 'FCFS') await listPreview(openGroup);
      return;
    }
    openGroup = null;
    where = 'list';
    const sameStep = (list) => (list.every((r) => r.status === list[0].status) ? stepName(list[0]) : '시간대마다 단계 다름');
    mount(root, topBar(false), el('h1', {}, '모집'), box, guide,
      // 목록에서는 묶음 이름만 보이고, 열면 시간대가 나온다
      rounds.length || setups.length ? el('section', { class: 'card' },
        setups.map((g) => el('div', { class: 'prog row' },
          el('div', { class: 'grow' }, el('b', {}, g.title), el('span', {}, `${gradeName(g.grade)} · 자유학기 · ${g.slots ? `시간대 ${g.slots}개 · ${g.statuses.length === 1 ? STEPS.find((s) => s[0] === g.statuses[0])[1] : '시간대마다 단계 다름'}` : '준비'} · ${g.students}명`)),
          el('button', { onclick: () => { openGroup = g.key; renderRounds(); } }, '열기'),
          trash(g.title, `“${g.title}” 묶음을 삭제할까요?` + String.fromCharCode(10) + `명부 ${g.students}명과 시간대 ${g.slots}개의 프로그램·신청·배정 결과가 모두 지워지고, 학생 QR·주소도 열리지 않습니다.` + String.fromCharCode(10) + '되돌릴 수 없습니다.',
            () => api('POST', `/api/teacher/groups/${g.key}/delete`, {})))), [...groups.values()].map((list) => el('div', { class: 'prog row' },
        el('div', { class: 'grow' }, el('b', {}, list[0].groupTitle), el('span', {}, `자유학기 · 시간대 ${list.length}개 · ${sameStep(list)} · ${list[0].students}명`)),
        el('button', { onclick: () => { openGroup = list[0].groupKey; renderRounds(); } }, '열기'),
        trash(list[0].groupTitle, `“${list[0].groupTitle}” 묶음을 삭제할까요?\n시간대 ${list.length}개의 명부·프로그램·신청·배정 결과가 모두 지워지고, 학생 QR·주소도 열리지 않습니다.\n되돌릴 수 없습니다.`,
          async () => { for (const r of list) await api('POST', `/api/teacher/rounds/${r.id}/delete`, {}); }))),
        singles.map((r) => row(r, r.title))) : null,
      // 미리보기 자리(아래에서 채운다)
      null,

      el('section', { class: 'card' }, el('h2', {}, '새 모집'),
        el('div', { class: 'row new-round' }, el('div', { class: 'grow' }, title), el('div', { class: 'nr-target' }, el('span', { class: 'nr-label' }, '대상'), target), el('div', { class: 'nr-year' }, year),
          el('button', { class: guideBusy || rounds.length || setups.length ? '' : 'primary', onclick: action(box, async () => {
          if (free.checked) {
            openGroup = (await api('POST', '/api/teacher/groups', { title: title.value, year: Number(year.value), terms: Number(terms.value), grade: Number(target.value) })).key;
            return renderRounds();
          }
          const r = await api('POST', '/api/teacher/rounds', { title: title.value, year: Number(year.value), grade: Number(target.value) });
          justMade = r.id;
          openRound(r.id);
        }) }, '만들기')),
        teacher.freeSemester ? el('label', { class: 'inline' }, free, '자유학기') : null,
        teacher.freeSemester ? freeBox : null),
      assure, recoveryNote);
    if (focusNew) { focusNew = false; title.scrollIntoView({ block: 'center' }); title.focus(); }
    // 오른쪽 미리보기: 학생이 공통 주소로 들어왔을 때 보는 화면
    if (schoolUrl && (rounds.length || setups.length)) {
      preview.on = true;
      preview.portal = new URL(schoolUrl).pathname;
      showPreview('portal', null, null);
    }
  }

  // ───────── 자유학기 묶음: 한 화면에서 준비 ─────────
  // 반 나누기 · 명부 · 수업 표(주제선택, 진로탐색) · 설정을 한곳에서 넣는다. 시간대(모집)는 저장할 때 자동으로 만들어진다.
  let G = null; // 열어 둔 묶음의 설정과 상태
  let draft = null; // 저장 전 수업 표 { 주제선택: [...], 진로탐색: [...] }
  let previewCohort = null; // 미리보기에서 볼 반
  const AREAS = ['주제선택', '진로탐색'];

  /** "1~4, 6" → [1,2,3,4,6] */
  const parseClasses = (v) => {
    const out = [];
    for (const part of String(v).split(/[,\s]+/).filter(Boolean)) {
      const m = part.replace(/반/g, '').split(/[~-]/).map(Number);
      if (m.length === 2 && m.every(Number.isInteger)) for (let i = m[0]; i <= m[1]; i++) out.push(i);
      else if (Number.isInteger(m[0]) && m[0] > 0) out.push(m[0]);
    }
    return [...new Set(out)];
  };
  /** [1,2,3,4,6] → "1~4, 6" */
  const showClasses = (list) => {
    const s = [...list].sort((a, b) => a - b);
    const out = [];
    for (let i = 0; i < s.length; i++) {
      let j = i;
      while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
      out.push(j > i ? `${s[i]}~${s[j]}` : String(s[i]));
      i = j;
    }
    return out.join(', ');
  };
  const cohortSize = (c) => G.roster.classes.filter(([n]) => !c.classes.length || c.classes.includes(n)).reduce((a, [, n]) => a + n, 0);
  const saveSetup = (body) => api('PUT', `/api/teacher/groups/${G.group.key}/setup`, body);

  /** 저장 전 수업 표로 학생 화면 미리보기를 그린다(고른 반의 학생이 보는 모습) */
  function draftPreview() {
    if (!G || !draft) return;
    const cohorts = G.group.cohorts;
    const cohort = cohorts.find((c) => c.name === previewCohort) || cohorts[0];
    const many = G.group.terms > 1;
    const slots = [];
    let id = 0;
    const packs = clashPacks();
    for (let term = 1; term <= G.group.terms; term++) {
      for (const area of AREAS) {
        const rows = draft[area].filter((p) => String(p.name || '').trim() && String(p.time || '').trim() && (cohorts.length === 1 || p.cohort === cohort.name));
        for (const time of [...new Set(rows.map((p) => p.time.trim()))]) {
          slots.push({ slug: `${term}|${area}|${time}`, label: `${many ? term + '기 ' : ''}${area} ${time}`, area, deadlineAt: G.group.settings.deadlineAt,
            programs: rows.filter((p) => p.time.trim() === time && (!p.term || p.term === term)).map((p) => ({ id: ++id, dk: packs.keyOf(p.name) ? 'd:' + packs.keyOf(p.name) : undefined, name: p.name.trim(), description: p.description || '', place: p.place || '', capacity: p.capacity || 0, left: p.capacity || 0 })) });
        }
      }
    }
    preview.on = true;
    const info = { title: G.group.title, contact: G.group.settings.contact, mode: 'FCFS', auth: G.group.settings.authMode, notice: G.group.settings.notices && cohorts.length > 1 ? G.group.settings.notices[cohort.name] || '' : G.group.settings.notice }; // 반마다 따로면 미리보기에서 고른 반의 글
    showPreview('group', groupPayload(info, slots), draftPreview);
  }

  let groupPeek = null;
  let groupReuse = false, groupData = null; // 들여다보기를 켜고 끌 때만 방금 받은 묶음 자료를 다시 쓴다 // 접수를 시작한 묶음에서 준비 화면을 들여다보는 중이면 그 묶음의 key
  /** 묶음 흐름 띠: 준비 → 접수 중 → 마감 → 배정 검토 → 공개. 접수를 시작한 뒤에는 「준비」를 눌러 준비 화면을 보기 전용으로 연다 */
  function groupSteps(key, list, box) {
    const idx = Math.min(...list.map((r) => STEPS.findIndex((s) => s[0] === r.status)));
    const started = list.some((r) => r.status !== 'PREP'), peeking = started && groupPeek === key, sel = peeking ? 0 : idx;
    const fill = el('li', { class: 'steps-fill', 'aria-hidden': 'true' }), thumb = el('li', { class: 'steps-thumb' + (peeking ? ' peek' : ''), 'aria-hidden': 'true' });
    fill.style.setProperty('--n', idx + 1); thumb.style.setProperty('--i', sel); // style 속성은 보안 정책(CSP)에 막히므로 이렇게 넣는다
    // 들여다보기 ↔ 지금 단계: 서버를 다시 부르지 않고 방금 받은 자료로 바로 바꾼다(느린 연결에서 눌러도 반응이 없어 보이지 않게)
    const go = (v) => () => { groupPeek = v; groupReuse = true; thumb.style.setProperty('--i', v ? 0 : idx); row.classList.add('busy'); renderGroup(key, msgBox()).catch((e) => renderRounds(e)); };
    // 바로 앞 단계로 되돌리기(모든 시간대가 같은 단계일 때만). 누르면 확인을 묻는다
    const all = (st) => list.every((r) => r.status === st), each = async (path, body) => { for (const r of list) { try { await api('POST', `/api/teacher/rounds/${r.id}/${path}`, body || {}); } catch (e) { e.message = `${r.slotLabel} — ${e.message}`; throw e; } } };
    const back = all('PUBLISHED') ? ['공개 전(배정 검토)으로 되돌리기', async () => { await askRisky(`공개한 시간대 ${list.length}개를 모두 거둘까요?\n학생 화면에서 결과가 사라집니다. 이미 본 학생은 기억합니다.\n배정 결과는 그대로 남아 다시 공개할 수 있습니다.`, '공개 전으로'); await each('unpublish'); }]
      : all('REVIEW') && list[0].groupMode === 'FCFS' ? ['배정을 취소하고 마감으로 되돌리기', async () => { await ask('배정을 취소하고 접수 마감으로 돌아갈까요?\n무작위로 채운 자리만 지워집니다. 학생이 잡은 자리는 그대로 남습니다.', '배정 취소'); await api('POST', `/api/teacher/groups/${key}/unallocate`, {}); }]
      : all('OPEN') ? ['준비 단계로 되돌리기', async () => { await ask('모든 시간대를 준비 단계로 되돌릴까요?\n학생은 자기 신청을 볼 수 있지만 고칠 수는 없습니다. 이미 잡은 자리는 그대로 남습니다.', '준비 단계로'); await each('pause'); }]
      : all('CLOSED') ? ['접수를 다시 열기', async () => { await ask(`시간대 ${list.length}개의 접수를 다시 열까요?\n학생이 다시 고르고 바꿀 수 있습니다. 마감 시각은 지워지니, 끝낼 때 「모두 마감」을 눌러 주세요.`, '다시 열기'); await each('reopen'); }]
      : null;
    const s = G.group.settings, when = s.openAt || s.deadlineAt ? `접수 ${s.openAt ? fmtShort(s.openAt) : ''} ~ ${s.deadlineAt ? fmtShort(s.deadlineAt) : ''}` : '';
    const bar = el('ol', { class: 'steps no-print gsteps' }, fill, thumb, STEPS.map(([k, label], i) => el('li', { class: (i < idx ? 'done' : i === idx ? 'now' : 'todo') + (i === sel ? ' sel' : ''), 'aria-current': i === idx ? 'step' : null },
      started && i === 0 ? el('button', { type: 'button', title: '준비 화면 보기(고칠 수 없습니다)', onclick: go(key) }, label)
        : started && i === idx ? el('button', { type: 'button', title: '지금 단계', onclick: go(null) }, label) : label)));
    // 되돌리기: 늘 띠 오른쪽 끝 같은 자리의 작은 화살표. 한 번 누르면(확인 뒤) 한 단계 뒤로 간다
    const undo = el('button', { type: 'button', class: 'step-undo', id: 'stepUndo', disabled: !back, 'aria-label': back ? back[0] : '되돌릴 단계가 없습니다', title: back ? back[0] : started ? '시간대마다 단계가 달라 한 번에 되돌릴 수 없습니다' : '되돌릴 단계가 없습니다',
      onclick: back ? action(box, async () => { await back[1](); groupPeek = null; await renderRounds(); }) : null }, '↩');
    const row = el('div', { class: 'gsteps-row no-print' }, bar, undo);
    return [row, when || peeking ? el('div', { class: 'row gsteps-line no-print' }, when ? el('span', { class: 'gsteps-when' }, when) : null, el('span', { class: 'grow' }),
      peeking ? el('button', { class: 'mini', type: 'button', id: 'peekBack', onclick: go(null) }, '← 지금 단계로') : null) : null];
  }
  async function renderGroup(key, box) {
    const reuse = groupReuse && groupData && groupData.key === key;
    groupReuse = false;
    if (!reuse) {
      const g = await api('GET', `/api/teacher/groups/${key}`), all = await api('GET', '/api/teacher/rounds');
      try { preview.portal = new URL(all.schoolUrl).pathname; } catch (e) { /* 목록 주소를 못 읽어도 미리보기는 뜬다 */ }
      groupData = { key, G: g, rounds: all.rounds };
    }
    G = groupData.G;
    where = 'group';
    location.hash = `group-${key}`;
    const { rounds } = groupData;
    const list = rounds.filter((r) => r.groupKey === key);
    // 접수를 시작한 뒤에는 진행 화면(한 번에 마감·배정·공개)
    const peeking = list.some((r) => r.status !== 'PREP') && groupPeek === key;
    if (groupPeek && groupPeek !== key) groupPeek = null;
    if (list.some((r) => r.status !== 'PREP') && !peeking) {
      closePreview();
      const wantSeats = list.some((r) => r.status === 'OPEN' || r.status === 'CLOSED') && !list.some((r) => r.status === 'REVIEW' || r.status === 'PUBLISHED');
      const seatBox = el('div', {});
      if (wantSeats && !reuse) seatBox.append(await seatCard(key));
      mount(root, topBar(true), titleLine(G.group.title, G.group.year, G.group.grade, null, freesemKeyBtn()), groupSteps(key, list, box), box, groupCard(list, true), seatBox);
      if (wantSeats && reuse) seatCard(key).then((n) => { if (seatBox.isConnected && n) seatBox.append(n); }, () => {}); // 돌아올 때는 화면부터 바꾸고 자리 현황은 뒤따라 채운다
      return;
    }
    draft = Object.fromEntries(AREAS.map((a) => [a, G.group.programs[a].map((p) => ({ ...p, clash: [...(p.clash || [])] }))]));
    sessionDraws = []; sessionSums = []; memoSums = [];
    if (!G.group.cohorts.some((c) => c.name === previewCohort)) previewCohort = G.group.cohorts[0].name;
    const ready = G.checks.every((c) => c.ok || c.soft); // 정원이 모자란 것은 알려만 주고 막지 않는다
    const short = G.checks.some((c) => !c.ok && c.soft);
    /** 왼쪽 메모: 점검 표시와 유의할 것을 한곳에 모은다. 위아래에는 단추만 남긴다 */
    /** 어디에서 고치는지: 점검 글귀로 탭 이름을 찾는다 */
    const whereOf = (t) => (/명부/.test(t) ? '명부 탭' : /학급/.test(t) ? '구성 탭' : /입장|마감 시각|시작 시각/.test(t) ? '설정 탭' : /정원|요일|교시|프로그램|겹치지|시간대|자유학기 사이트/.test(t) ? '주제선택 · 진로탐색 탭' : '');
    const checkLi = (c) => el('li', { class: c.ok ? 'ok' : c.soft ? 'warn' : 'no' }, c.text, !c.ok && whereOf(c.text) ? el('small', { class: 'memo-where' }, whereOf(c.text)) : null);
    const { memo, todo, fine } = makeMemo(peeking ? null : el('ul', { class: 'checks plain' }, G.checks.filter((c) => !c.ok).map(checkLi)), peeking ? null : el('ul', { class: 'checks plain' }, G.checks.filter((c) => c.ok).map(checkLi)));
    const peekWrap = (arr) => { if (peeking) for (const x of arr.filter(Boolean)) readOnly([x.node]); return arr; }; // 들여다볼 때는 고치는 단추를 없애고 칸을 잠근다
    mount(root, topBar(true), titleLine(G.group.title, G.group.year, G.group.grade, peeking ? null : (title, year, grade) => saveSetup({ title, year, grade }), [freesemKeyBtn(), ...(peeking ? [] : lessonFileBtns(box))]), list.length ? groupSteps(key, list, box) : null, box,
      memo,
      peeking ? null : el('div', { class: 'start-row no-print' },
        el('button', { class: 'primary start-btn', disabled: !ready, onclick: action(box, async () => {
          await ask(`시간대 ${list.length}개의 접수를 모두 시작할까요?\n학생은 QR 하나로 들어와 한 화면에서 자기 반의 수업을 고릅니다.\n자리는 먼저 신청한 순서로 정해지고, 정원이 찬 수업은 고를 수 없습니다.${short ? '\n\n정원이 학생 수보다 적습니다. 못 고른 학생은 접수 뒤에 배정해 주세요.' : ''}`, '접수 시작');
          for (const r of list) {
            try { await api('POST', `/api/teacher/rounds/${r.id}/open`, {}); } catch (e) { e.message = `${r.slotLabel} — ${e.message}`; throw e; }
          }
          await renderRounds();
        }) }, '접수 시작')),
      ...tabs(peekWrap([
        { id: 'structure', label: '구성', done: G.roster.count > 0 || list.length > 0, node: plain(structureCard()) },
        { id: 'roster', label: '명부', done: G.roster.count > 0, node: plain(groupRosterCard()) },
        { id: 'topics', label: '주제선택', done: G.group.programs['주제선택'].length > 0, node: plain(sessionsCard('주제선택', '')) },
        { id: 'careers', label: '진로탐색', done: true, node: plain(sessionsCard('진로탐색', '')) },
        { id: 'settings', label: '설정', done: true, node: el('div', {}, plain(groupSettingsCard())) }, // 학생에게 보이는 글 · 시각은 이 탭 한 곳에서: 신청 화면 안내문 + 접수 전 안내 · 연습
        list.length ? { id: 'slots', label: '시간대', done: true, node: el('section', { class: 'card' }, el('h2', {}, `시간대 ${list.length}개`),
          list.sort((a, b) => a.groupSort - b.groupSort).map((r) => el('div', { class: 'prog row' },
            el('div', { class: 'grow' }, el('b', {}, r.slotLabel), el('span', {}, `${r.students}명`)),
            el('button', { onclick: () => openRound(r.id) }, '열기')))) } : null,
      ])));
    todo.append(...memoSums.map((x) => x.warn)); fine.append(...memoSums.map((x) => x.ok));
    if (peeking) closePreview(); else draftPreview();
  }

  /**
   * 자리 현황: 겹치지 않는 빈자리가 한 곳 이하로 남은 학생을 보여 주고,
   * 교사가 정원을 한 명 늘려 바로 넣는다. 중복 불가는 교사도 어길 수 없다(서버가 막는다).
   */
  async function seatCard(key) {
    const url = `/api/teacher/groups/${key}`;
    const card = el('section', { class: 'card seats' });
    const box = msgBox();
    let data = await api('GET', url + '/seats');
    let open = new Set(); // 펼쳐 둔 접이칸(다시 그려도 그대로)
    const who = (s) => `${s.grade}학년 ${s.class}반 ${s.number}번` + (schoolNames.get(sKey(s)) ? ' ' + schoolNames.get(sKey(s)) : '');
    const slotOf = (id) => data.slots.find((x) => x.id === id);
    const reload = async () => { data = await api('GET', url + '/seats'); draw(); };
    const fold = (id, title, ...kids) => { const n = el('details', { open: open.has(id) }, el('summary', {}, title), ...kids); n.addEventListener('toggle', () => (n.open ? open.add(id) : open.delete(id))); return n; };
    const place = (s, onlyStuck) => {
      const list = onlyStuck ? s.slots.filter((x) => x.stuck) : s.slots;
      const msg = msgBox(), ids = [newRequestId(), newRequestId()], slotSel = el('select', { 'aria-label': '시간', onchange: () => fill() }, list.map((x) => el('option', { value: String(x.roundId) }, slotOf(x.roundId).label)));
      const sel = el('select', { 'aria-label': '프로그램', onchange: () => label() });
      const close = () => { dlg.close(); dlg.remove(); };
      const pick = () => slotOf(Number(slotSel.value)).programs.find((p) => p.id === Number(sel.value));
      const go = el('button', { class: 'primary grow', onclick: action(msg, async () => {
        const p = pick(), need = p.taken >= p.capacity;
        const send = (raise) => api('POST', url + '/place', { roundId: Number(slotSel.value), grade: s.grade, class: s.class, number: s.number, programId: p.id, raise, requestId: ids[raise ? 1 : 0] });
        let r;
        try { r = await send(need); } catch (e) {
          if (e.code !== 'NEED_RAISE') { if (e.code === 'ALREADY_PICKED') await reload(); throw e; }
          await ask(`「${p.name}」의 남은 자리는 다른 학생의 배정에 필요합니다.\n정원을 ${p.capacity + 1}명으로 늘려 넣을까요?`, '늘려 넣기');
          r = await send(true);
        }
        close(); await reload();
        notice(`${who(s)} · 「${p.name}」에 넣었습니다${r.raised ? ` · 정원 ${r.capacity}명` : ''}`);
      }) }, '넣기');
      const label = () => { const p = pick(); go.disabled = !p; go.textContent = p && p.taken >= p.capacity ? `정원 ${p.capacity + 1}명으로 늘려 넣기` : '넣기'; };
      const fill = () => {
        const x = s.slots.find((y) => y.roundId === Number(slotSel.value));
        const ps = [...slotOf(x.roundId).programs].sort((a, b) => x.blocked.includes(a.id) - x.blocked.includes(b.id) || (b.capacity - b.taken) - (a.capacity - a.taken));
        sel.replaceChildren(...ps.map((p) => el('option', { value: String(p.id), disabled: x.blocked.includes(p.id) }, `${p.name} · ${p.taken}/${p.capacity}${x.blocked.includes(p.id) ? ' · 중복 불가' : p.taken >= p.capacity ? ' · 만석' : ''}`)));
        const first = ps.find((p) => !x.blocked.includes(p.id));
        sel.value = first ? String(first.id) : '';
        label();
      };
      const dlg = el('dialog', { class: 'edit-result seat-dlg' }, el('h2', {}, who(s)), el('label', {}, '시간'), slotSel, el('label', {}, '프로그램'), sel, msg,
        el('div', { class: 'row' }, el('button', { class: 'gray', onclick: close }, '취소'), go));
      dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); close(); });
      fill(); document.body.append(dlg); dlg.showModal();
    };
    const row = (s, slots, onlyStuck) => el('div', { class: 'prog row' }, el('div', { class: 'grow' }, el('b', {}, who(s)), el('span', {}, slots.length > 2 ? `${slots.length}칸 남음` : slots.map((x) => slotOf(x.roundId).label).join(', '))),
      el('button', { onclick: () => place(s, onlyStuck) }, '자리 넣기'));
    const cap = (p, n) => action(box, async () => { await api('PUT', url + '/capacity', { programId: p.id, capacity: p.capacity + n }); await reload(); });
    function draw() {
      const stuck = data.waiting.filter((s) => s.slots.some((x) => x.stuck));
      card.replaceChildren(...[
        el('div', { class: 'row' }, el('h2', { class: 'grow' }, stuck.length ? `막힌 학생 ${stuck.length}명` : '막힌 학생이 없습니다'), el('button', { class: 'gray', onclick: action(box, reload) }, '새로고침')),
        stuck.length ? el('p', { class: 'muted' }, '겹치지 않는 빈자리가 한 곳 이하입니다') : null, box,
        ...stuck.slice(0, 5).map((s) => row(s, s.slots.filter((x) => x.stuck), true)),
        stuck.length > 5 ? fold('stuck', `막힌 학생 나머지 ${stuck.length - 5}명`, ...stuck.slice(5).map((s) => row(s, s.slots.filter((x) => x.stuck), true))) : null,
        data.waiting.length ? fold('wait', `아직 다 고르지 않은 학생 ${data.waiting.length}명`, ...data.waiting.map((s) => row(s, s.slots, false))) : el('p', { class: 'muted' }, '모든 학생이 다 골랐습니다'),
        fold('cap', '수업별 정원', ...data.slots.map((x) => el('div', { class: 'cap-slot' }, el('h3', {}, x.label), ...x.programs.map((p) => el('div', { class: 'cap-row' },
          el('span', { class: 'grow' }, p.name), el('b', { class: p.taken >= p.capacity ? 'full' : '' }, `${p.taken} / ${p.capacity}`),
          el('button', { class: 'mini gray', 'aria-label': `${p.name} 정원 한 명 줄이기`, disabled: p.capacity <= Math.max(1, p.taken), onclick: cap(p, -1) }, '−'),
          el('button', { class: 'mini gray', 'aria-label': `${p.name} 정원 한 명 늘리기`, onclick: cap(p, 1) }, '+')))))),
      ].filter(Boolean));
    }
    draw();
    return card;
  }

  /** ① 구성: 기 수와 반 나누기(A·B). 반을 나누지 않으면 모든 학급이 한 반이다 */
  function structureCard() {
    const box = msgBox();
    const terms = el('select', { id: 'gTerms' }, [1, 2, 3, 4].map((n) => el('option', { value: String(n), selected: n === G.group.terms }, `${n}기`)));
    let rows = G.group.cohorts.map((c) => ({ name: c.name, classes: showClasses(c.classes), times: Object.fromEntries(AREAS.map((a) => [a, [...((c.times && c.times[a]) || [])]])) }));
    const noTimes = () => Object.fromEntries(AREAS.map((a) => [a, []]));
    const body = el('div', {});
    const draw = () => body.replaceChildren(...rows.map((c, i) => el('div', { class: 'row cohort' },
      el('input', { type: 'text', value: c.name, placeholder: '반 이름', 'aria-label': '반 이름', maxlength: '10', oninput: (ev) => { c.name = ev.target.value; } }),
      el('div', { class: 'grow' }, el('input', { type: 'text', value: c.classes, placeholder: rows.length > 1 ? '학급 · 예: 1~4' : '모든 학급', 'aria-label': '학급', oninput: (ev) => { c.classes = ev.target.value; } })),
      rows.length > 1 ? el('button', { class: 'mini danger', onclick: () => { rows.splice(i, 1); draw(); } }, '삭제') : null,
      el('div', { class: 'cohort-times' }, AREAS.map((a) => el('span', { class: 'ct-area', role: 'group', 'aria-label': `${c.name} ${a} 수업 시간` }, el('span', { class: 'ct-name' }, a),
        TIME_CHOICES.map((t) => { const on = c.times[a].includes(t); return el('button', { type: 'button', class: 'ct' + (on ? ' on' : ''), 'aria-pressed': on ? 'true' : 'false', onclick: () => { c.times[a] = on ? c.times[a].filter((x) => x !== t) : TIME_CHOICES.filter((x) => x === t || c.times[a].includes(x)); draw(); } }, t); })))))));
    draw();
    return el('section', { class: 'card' }, el('h2', {}, `① 구성 · ${G.group.terms}기 · ${G.group.cohorts.length > 1 ? G.group.cohorts.map((c) => `${c.name}반 ${showClasses(c.classes)}`).join(', ') : '반 나누지 않음'}`),
      el('label', { for: 'gTerms' }, '기 수'), terms,
      el('label', {}, '반 나누기 · 수업 시간'), body,
      el('div', { class: 'row' }, el('button', { class: 'gray', onclick: () => {
        if (rows.length === 1 && rows[0].name === '전체') rows = [{ name: 'A', classes: '', times: rows[0].times }, { name: 'B', classes: '', times: noTimes() }];
        else rows.push({ name: 'ABCDEF'[rows.length] || '', classes: '', times: noTimes() });
        draw();
      } }, rows.length === 1 ? '반 나누기 (A·B)' : '+ 반 추가')),
      box,
      el('p', {}, el('button', { onclick: action(box, async () => {
        await saveSetup({ terms: Number(terms.value), cohorts: rows.map((c) => ({ name: c.name.trim(), classes: parseClasses(c.classes), times: c.times })) });
        await renderRounds();
      }) }, '저장')));
  }

  /** ② 명부: 한 번만 넣으면 반 나누기대로 시간대마다 자동으로 들어간다 */
  function groupRosterCard() {
    if (G.group.settings.authMode === 'SCHOOL') {
      const many = G.group.cohorts.length > 1;
      const open = el('button', { class: 'mini gray', type: 'button', title: `학교 설정의 ${gradeName(G.group.grade)} 학번을 그대로 씁니다`, onclick: () => { location.hash = 'school'; renderSchool(); } }, '학교 설정');
      return el('section', { class: 'card' }, el('div', { class: 'lessons-head' }, el('h2', { class: 'lessons-title' }, '② 명부', el('small', {}, `${G.roster.count}명`)), open),
        G.roster.count
          ? el('p', { class: 'roster-line' }, many ? G.group.cohorts.map((c) => `${c.name}반 ${cohortSize(c)}명`).join(' · ') : G.roster.classes.map(([n, k]) => `${n}반 ${k}명`).join(' · '))
          : el('div', { class: 'banner warn' }, `학교 설정에 ${gradeName(G.group.grade)} 학번이 없습니다`));
    }
    const card = rosterCard({ count: G.roster.count, save: (csv) => saveSetup({ csv }) });
    if (G.roster.count) {
      const many = G.group.cohorts.length > 1;
      card.querySelector('h2').after(el('div', { class: 'banner ok' }, many
        ? G.group.cohorts.map((c) => `${c.name}반 ${cohortSize(c)}명`).join(' · ')
        : G.roster.classes.map(([n, k]) => `${n}반 ${k}명`).join(' · ')));
    }
    return card;
  }

  /** 이름 견주기(띄어쓰기·대소문자 무시) */
  const nameKey = (v) => String(v || '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  const allRows = () => AREAS.flatMap((a) => draft[a]);
  /** 이 프로그램과 중복 불가로 고른 프로그램 이름들(이름이 같은 줄은 함께 본다) */
  const clashOf = (p) => {
    const k = nameKey(p.name), seen = new Set(), out = [];
    if (!k) return out;
    const known = new Set(allRows().map((x) => nameKey(x.name)));
    for (const x of allRows()) if (nameKey(x.name) === k) for (const n of x.clash || []) if (nameKey(n) !== k && known.has(nameKey(n)) && !seen.has(nameKey(n))) { seen.add(nameKey(n)); out.push(n); }
    return out;
  };
  /** 중복 불가를 따라가며 모은 묶음들(가↔나, 나↔다 이면 가·나·다 가운데 하나만). 이름 값 → 묶음 값 */
  function clashPacks() {
    const parent = new Map();
    const find = (x) => { if (!parent.has(x)) parent.set(x, x); while (parent.get(x) !== x) x = parent.get(x); return x; };
    for (const p of allRows()) for (const n of clashOf(p)) { const x = find(nameKey(p.name)), y = find(nameKey(n)); if (x !== y) parent.set(x < y ? y : x, x < y ? x : y); }
    const packs = new Map();
    for (const p of allRows()) { const k = nameKey(p.name); if (!k || !parent.has(k)) continue; const r = find(k); if (!packs.has(r)) packs.set(r, new Map()); packs.get(r).set(k, p.name.trim()); }
    return { keyOf: (name) => { const k = nameKey(name); return parent.has(k) && packs.get(find(k)).size > 1 ? find(k) : ''; }, packs: [...packs.values()].filter((m) => m.size > 1).map((m) => [...m.values()]) };
  }
  let sessionDraws = []; // 수업 표(주제선택·진로탐색)를 다시 그리는 함수들: 한쪽에서 고른 중복 불가가 다른 쪽에도 바로 보인다
  const drawSessions = () => { for (const f of sessionDraws) f(); };
  let sessionSums = []; // 두 표의 경고 줄을 함께 고친다(장소 겹침은 주제선택과 진로탐색 사이에서도 생긴다)
  const lessonFilter = new Map(); // 묶음|영역 → { term, day }: 표를 다시 그려도 걸러 보기가 풀리지 않는다
  const DAYS = '월화수목금토일';
  /** 자유학기 수업 시간과 장소: 적는 대신 고른다(이름이 제각각으로 들어가지 않게) */
  const TIME_CHOICES = ['월2,3', '월5,6', '수2,3', '수5,6'];
  const ROOM_CHOICES = ['교과교실1', '교과교실2', '교과교실3', '교과교실4', '꿈닮은미래교실', '컴퓨터실', '음악실', '미술실', '잉글리쉬존', '진로활동실', '멀티미디어실', '체육관', '운동장'];
  /** 「월2,3」 → { day: '월', periods: Set(2,3) }. 읽지 못하면 글자 그대로 견준다 */
  const timeParts = (v) => {
    const s = String(v || '').replace(/\s+/g, ''), day = DAYS.includes(s[0]) ? s[0] : '';
    const periods = new Set();
    for (const part of s.slice(day ? 1 : 0).replace(/요일|교시/g, '').split(/[,·.]/)) {
      const m = /^(\d+)(?:[-~](\d+))?$/.exec(part);
      if (!m) continue;
      for (let n = Number(m[1]); n <= Number(m[2] || m[1]) && n <= 20; n++) periods.add(n);
    }
    return { day, periods, raw: s };
  };
  /** 같은 시간에 같은 장소를 쓰는 수업들: [{ place, term, time, rows }] (기가 「전체」인 수업은 모든 기와 겹친다) */
  function placeClashes() {
    const rows = allRows().filter((p) => String(p.name || '').trim() && nameKey(p.place) && String(p.time || '').trim()).map((p) => ({ p, t: timeParts(p.time) }));
    const hit = (a, b) => (a.t.day || b.t.day || a.t.periods.size || b.t.periods.size) ? a.t.day === b.t.day && (a.t.periods.size && b.t.periods.size ? [...a.t.periods].some((n) => b.t.periods.has(n)) : a.t.raw === b.t.raw) : a.t.raw === b.t.raw;
    const out = [], terms = G.group.terms > 1 ? Array.from({ length: G.group.terms }, (_, k) => k + 1) : [0];
    for (const term of terms) {
      const here = rows.filter((x) => !term || !x.p.term || x.p.term === term), seen = new Set();
      for (const a of here) {
        if (seen.has(a)) continue;
        const same = here.filter((b) => b !== a && nameKey(b.p.place) === nameKey(a.p.place) && hit(a, b));
        if (!same.length) continue;
        const pack = [a, ...same]; for (const x of pack) seen.add(x);
        out.push({ place: String(a.p.place).trim(), term, time: String(a.p.time).trim(), rows: pack.map((x) => x.p) });
      }
    }
    return out;
  }

  /** 주제선택 · 진로탐색을 엑셀 한 파일로: 양식(지금 표가 채워진 채)을 받고, 고친 파일을 올리면 두 표가 한꺼번에 바뀌어 저장된다 */
  const LESSON_HEAD = ['영역', '기', '프로그램', '반', '요일·교시', '정원', '장소', '중복 불가'];
  function lessonFormBook() {
    const multi = G.group.terms > 1, cohorts = G.group.cohorts;
    const rows = AREAS.flatMap((a) => draft[a].filter((p) => String(p.name || '').trim()).map((p) => [a, multi ? p.term || '' : '', p.name, cohorts.length > 1 ? p.cohort : '', p.time || '', Number.isInteger(p.capacity) ? p.capacity : '', p.place || '', (p.clash || []).join(' / ')]));
    const grades = gradesOf(G.group.grade), cls = [...new Set(cohorts.flatMap((c) => c.classes).concat(G.roster.classes.map(([n]) => n)))].filter((n) => Number.isInteger(n)).sort((x, y) => x - y);
    const places = [...grades.flatMap((g) => cls.map((c) => `${g}-${c}`)), ...ROOM_CHOICES];
    const pick = [['영역', '기', '반', '요일·교시', '장소']];
    const cols = [AREAS, multi ? Array.from({ length: G.group.terms }, (_, k) => k + 1) : [], cohorts.length > 1 ? cohorts.map((c) => c.name) : [], TIME_CHOICES, places];
    for (let i = 0; i < Math.max(...cols.map((c) => c.length)); i++) pick.push(cols.map((c) => (c[i] == null ? '' : c[i])));
    return xlsxBlob(WorkbookForm.buildXlsx([
      { name: '프로그램', widths: [11, 5, 26, 6, 11, 7, 16, 30], freeze: 1, rows: [LESSON_HEAD, ...rows] },
      { name: '고르는 값', widths: [11, 5, 6, 11, 16], freeze: 1, rows: pick }]));
  }
  async function lessonUpload(file, box) {
    const all = await RosterImport.bufferToRows(await file.arrayBuffer());
    // 양식(한 시트, 영역 열)도, 영역마다 시트를 나눈 파일(시트 이름 = 주제선택 · 진로탐색)도 받는다
    const areaOf = (v) => AREAS.find((x) => x === String(v == null ? '' : v).replace(/\s/g, ''));
    const multi = G.group.terms > 1, cohorts = G.group.cohorts;
    const next = Object.fromEntries(AREAS.map((x) => [x, []])), bad = [];
    let col = null, sheetArea, found = false;
    all.forEach((r, i) => {
      if (r[0] === RosterImport.SHEET_MARK) { col = null; sheetArea = areaOf(r[1]); return; }
      const cells = r.map((c) => String(c == null ? '' : c).trim());
      if (!col) {
        if (!cells.includes('프로그램') || !(cells.includes('영역') || sheetArea)) return;
        col = Object.fromEntries(LESSON_HEAD.map((h) => [h, cells.indexOf(h)])); found = true; return;
      }
      const at = (h) => (col[h] < 0 ? '' : cells[col[h]] || '');
      const name = at('프로그램'); if (!name) return;
      const area = col['영역'] >= 0 ? areaOf(at('영역')) : sheetArea;
      if (!area) { bad.push(`「${name}」: 영역은 ${AREAS.join(' 또는 ')}`); return; }
      const term = Number(at('기').replace(/\D/g, '')), co = at('반').replace(/반$/, '');
      if (multi && !(term >= 1 && term <= G.group.terms)) bad.push(`「${name}」: 기는 1~${G.group.terms}`);
      if (cohorts.length > 1 && !cohorts.some((c) => c.name === co)) bad.push(`「${name}」: 반은 ${cohorts.map((c) => c.name).join(' 또는 ')}`);
      next[area].push({ name, time: at('요일·교시'), cohort: (cohorts.find((c) => c.name === co) || cohorts[0]).name, term: multi ? term || 1 : 0, capacity: intOrNull(at('정원')), place: at('장소'), description: '', clash: at('중복 불가').split(/[\/;|]/).map((x) => x.trim()).filter(Boolean) });
    });
    if (!found) throw new Error('프로그램 표를 찾지 못했습니다. 아래 화살표로 양식을 받아 써 주세요.');
    if (bad.length) throw new Error(bad.slice(0, 5).join('\n') + (bad.length > 5 ? `\n… 외 ${bad.length - 5}줄` : ''));
    const n = AREAS.map((a) => `${a} ${next[a].length}개`).join(' · ');
    if (!AREAS.some((a) => next[a].length)) throw new Error('파일에 프로그램이 없습니다.');
    // 중복 불가는 양쪽에 똑같이 적는다
    const flat = AREAS.flatMap((a) => next[a]);
    for (const p of flat) for (const t of p.clash) for (const q of flat) if (nameKey(q.name) === nameKey(t) && !q.clash.some((x) => nameKey(x) === nameKey(p.name))) q.clash.push(p.name);
    await ask(`수업 표를 이 파일로 바꿀까요?\n${n}`, '바꾸기');
    await saveSetup({ programs: next });
    await renderRounds();
    notice(`${n} 올림`);
  }
  function lessonFileBtns(box) {
    const file = el('input', { type: 'file', accept: '.xlsx', hidden: true, 'aria-label': '프로그램 엑셀 파일', onchange: () => { const f = file.files[0]; file.value = ''; if (f) action(box, () => lessonUpload(f, box))({ currentTarget: up }); } });
    const up = el('button', { type: 'button', id: 'lessonUp', class: 'key-btn no-print', 'aria-label': '주제선택 · 진로탐색 엑셀 올리기', title: '주제선택 · 진로탐색 엑셀 올리기', onclick: () => file.click() }, el('span', { class: 'icon-up', 'aria-hidden': 'true' }));
    return [up,
      el('button', { type: 'button', id: 'lessonForm', class: 'key-btn no-print', 'aria-label': '올리기 양식 받기', title: '올리기 양식 받기', onclick: () => { downloadBlob(`${G.group.title}_프로그램_양식.xlsx`, lessonFormBook()); notice('양식 받음'); } }, el('span', { class: 'icon-down', 'aria-hidden': 'true' })),
      file];
  }

  const qHelp = (text) => el('button', { type: 'button', class: 'q', 'aria-label': '설명 보기', title: text, onclick: () => tell(text) }, '?');
  let memoSums = [];
  /** 왼쪽 메모 틀: 확인할 것(위) / 잘된 것(아래). 본문에는 넣지 않고, 옆자리가 없으면 작은 「확인」 단추로 줄어든다. 모든 모집 화면이 같이 쓴다 */
  function makeMemo(todoNodes, fineNodes) {
    const todo = el('div', { class: 'memo-part memo-todo' }, el('b', { class: 'memo-title' }, '확인할 것'), todoNodes);
    const fine = el('div', { class: 'memo-part memo-fine' }, el('b', { class: 'memo-title' }, '잘된 것'), fineNodes);
    const pill = el('button', { type: 'button', class: 'memo-pill', 'aria-expanded': 'false', onclick: () => { const on = memo.classList.toggle('open'); pill.setAttribute('aria-expanded', String(on)); } }, '확인');
    const memo = el('aside', { class: 'memo no-print', id: 'memo', 'aria-label': '확인할 것과 잘된 것' }, todo, fine, pill);
    return { memo, todo, fine };
  }
  /** ③④ 수업 표: 한 줄이 수업 하나. 프로그램 이름만 있어도 저장된다(요일·교시와 정원은 접수 전까지 채운다) */
  function sessionsCard(area, mark) {
    const box = msgBox();
    const rows = draft[area];
    const cohorts = G.group.cohorts;
    const many = cohorts.length > 1;
    const multi = G.group.terms > 1; // 기가 여럿이면 수업마다 몇 기인지 고른다
    /** 반 이름: 둘로 나눴으면 「앞반 · 1~4반」「뒷반 · 5~8반」 */
    const cohortLabel = (c, i) => `${cohorts.length === 2 ? (i ? '뒷반' : '앞반') : c.name}${c.classes.length ? ` · ${showClasses(c.classes)}반` : ''}`;
    /** 수업 표에서 바로 앞반·뒷반으로 나눈다: 등록한 학급을 반으로 갈라 저장하고, 적어 둔 수업은 앞반 것으로 둔다(학급은 ① 구성에서 고친다) */
    const split = async () => {
      const classes = G.roster.classes.map(([n]) => n);
      if (classes.length < 2) throw new Error('학급이 둘 이상 있어야 나눌 수 있습니다. 「구성」에서 직접 나눠 주세요.');
      const half = Math.ceil(classes.length / 2), front = classes.slice(0, half), back = classes.slice(half);
      await ask(`앞반 ${showClasses(front)}반 · 뒷반 ${showClasses(back)}반으로 나눌까요?\n지금 적어 둔 수업은 앞반 것으로 둡니다. 학급은 「구성」에서 고칠 수 있습니다.`, '나누기');
      await saveSetup({ cohorts: [{ name: 'A', classes: front }, { name: 'B', classes: back }], programs: Object.fromEntries(AREAS.map((x) => [x, send(draft[x]).map((p) => ({ ...p, cohort: 'A' }))])) });
      await renderRounds();
    };
    const body = el('tbody', {});
    const fkey = `${G.group.key}|${area}`;
    if (!lessonFilter.has(fkey)) lessonFilter.set(fkey, { term: 0, day: '', cohort: '' });
    const filt = lessonFilter.get(fkey), filters = el('div', { class: 'lesson-filter no-print', 'data-view': '' }), count = el('small', {});
    const placeBox = new Map(); // 수업 → 장소 칸
    const sums = el('div', { class: 'sums' }), sumsOk = el('div', { class: 'sums' }); memoSums.push({ warn: sums, ok: sumsOk }); // 왼쪽 메모에 들어간다: 확인할 것 / 잘된 것
    let sumsOpen = false;
    const ready = (p) => String(p.name || '').trim() && String(p.time || '').trim() && Number.isInteger(p.capacity);
    const drawSums = () => {
      // 반·시간·기마다 정원 합계가 그 반 학생 수 이상이어야 모두 들어간다
      const lines = [];
      const blank = rows.filter((p) => String(p.name || '').trim() && !ready(p)).length;
      if (blank) lines.push({ ok: false, text: `요일·교시나 정원이 빠진 수업 ${blank}개 · 접수를 시작하기 전에 채워 주세요` });
      for (const c of cohorts) {
        const mine = rows.filter((p) => ready(p) && (!many || p.cohort === c.name));
        for (const time of [...new Set(mine.map((p) => p.time.trim()))]) {
          for (let term = 1; term <= G.group.terms; term++) {
            const here = mine.filter((p) => p.time.trim() === time && (!p.term || p.term === term));
            const sum = here.reduce((n, p) => n + p.capacity, 0);
            lines.push({ ok: here.length > 0 && sum >= cohortSize(c), text: `${multi ? term + '기 ' : ''}${many ? c.name + '반 ' : ''}${time} · 수업 ${here.length}개 · 정원 ${sum} / 학생 ${cohortSize(c)}` });
          }
        }
      }
      // 같은 시간에 같은 장소: 이 표의 수업이 낀 것만 적는다(상대가 다른 표에 있어도 적는다)
      const bad = new Set();
      for (const k of placeClashes()) {
        if (!k.rows.some((p) => rows.includes(p))) continue;
        for (const p of k.rows) bad.add(p);
        lines.push({ ok: false, text: `장소 겹침 · ${k.term ? k.term + '기 ' : ''}${k.time} ${k.place} · ${k.rows.map((p) => p.name).join(' · ')}` });
      }
      for (const [p, box] of placeBox) { box.classList.toggle('dup-place', bad.has(p)); box.title = bad.has(p) ? '같은 시간에 이 장소를 쓰는 수업이 또 있습니다' : ''; }
      // 고칠 곳만 눈에 띄게 적고, 문제없는 줄은 한 줄로 접어 둔다(펼치면 보인다)
      const good = lines.filter((l) => l.ok).map((l) => l.text), packs = clashPacks().packs.map((names) => names.join(' · '));
      const more = good.length || packs.length ? el('div', { class: 'sum-ok', title: [...good, ...packs.map((x) => `중복 불가: ${x}`)].join('\n') }, [good.length ? `정원 충분 ${good.length}곳` : null, packs.length ? `중복 불가 묶음 ${packs.length}개` : null].filter(Boolean).join(' · ')) : null;
      const warn = lines.filter((l) => !l.ok); // 길게 늘어놓지 않는다: 셋까지만 적고 나머지는 몇 곳인지만
      sums.replaceChildren(...warn.slice(0, 3).map((l) => el('div', { class: 'sum-line warn', title: l.text }, el('span', {}, l.text))), ...(warn.length ? [el('small', { class: 'memo-where', title: warn.map((l) => l.text).join('\n') }, (warn.length > 3 ? `외 ${warn.length - 3}곳 · ` : '') + `${area} 탭`)] : []));
      sumsOk.replaceChildren(...(more ? [more] : []));
      if (more) more.prepend(el('small', { class: 'memo-where' }, area + ' '));
    };
    sessionSums.push(drawSums);
    const changed = () => { for (const f of sessionSums) f(); draftPreview(); };
    const dayOf = (p) => timeParts(p.time).day;
    const shown = (p) => !String(p.time || '').trim() && !String(p.name || '').trim() ? true : (!filt.term || !p.term || p.term === filt.term) && (!filt.cohort || !many || p.cohort === filt.cohort) && (!filt.day || !String(p.time || '').trim() || dayOf(p) === filt.day);
    /** 걸러 보기: 기와 요일. 고르면 그 수업만 보인다(빈 줄과 요일을 아직 안 적은 줄은 늘 보인다) */
    const drawFilters = () => {
      const days = [...DAYS].filter((d) => rows.some((p) => dayOf(p) === d));
      if (filt.day && !days.includes(filt.day)) filt.day = '';
      if (filt.cohort && !cohorts.some((x) => x.name === filt.cohort)) filt.cohort = '';
      const pick = (label, list, key) => list.length > 1 ? el('span', { class: 'lf-group', role: 'group', 'aria-label': `${label} 걸러 보기` }, el('span', { class: 'lf-label' }, label),
        [['', '전체'], ...list].map(([v, l]) => el('button', { type: 'button', class: 'lf' + ((filt[key] || '') === v ? ' on' : ''), 'aria-pressed': (filt[key] || '') === v ? 'true' : 'false', onclick: () => { filt[key] = v; draw(); } }, l))) : null;
      filters.replaceChildren(...[multi ? pick('기', Array.from({ length: G.group.terms }, (_, k) => [k + 1, String(k + 1)]), 'term') : null, many ? pick('반', cohorts.map((x) => [x.name, x.name]), 'cohort') : null, pick('요일', days.map((d) => [d, d]), 'day')].filter(Boolean));
      const n = rows.filter((p) => String(p.name || '').trim()).length, m = rows.filter((p) => String(p.name || '').trim() && shown(p)).length;
      count.textContent = filt.term || filt.day || filt.cohort ? `${m} / ${n}개` : `${n}개`;
    };
    /** 중복 불가 넣기·빼기: 이름이 같은 줄 모두에, 그리고 상대 프로그램 쪽에도 똑같이 적는다 */
    const link = (p, other, on) => {
      const set = (name, target) => { for (const x of allRows()) if (nameKey(x.name) === nameKey(name)) { x.clash = (x.clash || []).filter((n) => nameKey(n) !== nameKey(target)); if (on) x.clash.push(target); } };
      set(p.name, other); set(other, p.name.trim());
      drawSessions();
    };
    /** 프로그램 이름을 고치면, 그 이름을 가리키던 중복 불가도 따라 바꾼다 */
    const rename = (p, v) => {
      const from = p.was || p.name;
      p.name = v;
      if (!v.trim()) { p.was = from; return; }
      delete p.was;
      if (!nameKey(from) || nameKey(from) === nameKey(v) || allRows().some((x) => x !== p && nameKey(x.name) === nameKey(from))) return;
      for (const x of allRows()) if (x.clash) x.clash = x.clash.map((n) => (nameKey(n) === nameKey(from) ? v.trim() : n));
    };
    const clashCell = (p) => {
      const chosen = clashOf(p);
      const skip = new Set([nameKey(p.name), ...chosen.map(nameKey)]);
      const options = [];
      for (const x of allRows()) { const k = nameKey(x.name); if (k && !skip.has(k)) { skip.add(k); options.push(x.name.trim()); } }
      return el('td', { class: 'clash-cell' },
        chosen.map((n) => el('button', { class: 'chip', type: 'button', 'aria-label': `${n} 중복 불가에서 빼기`, title: '누르면 뺍니다', onclick: () => link(p, n, false) }, el('span', {}, n), el('span', { 'aria-hidden': 'true' }, '×'))),
        el('select', { 'aria-label': '중복 불가 프로그램 고르기', disabled: !nameKey(p.name) || !options.length, onchange: (ev) => { if (ev.target.value) link(p, ev.target.value, true); } },
          el('option', { value: '' }, '+'), options.map((n) => el('option', { value: n }, n))));
    };
    /** 장소 목록: 이 묶음 학년의 학급(1-1 …) 다음에 특별실. 이름이 한 가지로만 들어가게 한다 */
    /** 이 줄(반 · 영역)에 정해 둔 수업 시간. 정해 두지 않았으면 전체 목록 */
    const fixedTimes = (p, a = area) => { const c = cohorts.find((x) => x.name === p.cohort) || cohorts[0]; return (c && c.times && c.times[a]) || []; };
    /** 정해 둔 시간이 있으면 자동으로 넣는다. 둘이면 그 기 · 반에서 수업이 적은 쪽으로 */
    const autoTime = (p, a = area) => {
      const list = fixedTimes(p, a); if (!list.length || list.includes(String(p.time || '').trim())) return;
      const count = (t) => draft[a].filter((q) => q !== p && q.cohort === p.cohort && (q.term || 0) === (p.term || 0) && String(q.time || '').trim() === t).length;
      p.time = list.slice().sort((a, b) => count(a) - count(b))[0];
    };
    /** 같은 기 · 같은 시간에 이 장소를 이미 쓰는 수업 이름들(두 표를 함께 본다) */
    const takenBy = (p, place) => {
      const t = timeParts(p.time); if (!String(p.time || '').trim()) return [];
      const hit = (u) => (t.day || u.day || t.periods.size || u.periods.size) ? t.day === u.day && (t.periods.size && u.periods.size ? [...t.periods].some((n) => u.periods.has(n)) : t.raw === u.raw) : t.raw === u.raw;
      return allRows().filter((q) => q !== p && String(q.name || '').trim() && String(q.time || '').trim() && nameKey(q.place) === nameKey(place) && (!p.term || !q.term || p.term === q.term) && hit(timeParts(q.time))).map((q) => q.name);
    };
    const placeChoices = () => {
      const grades = gradesOf(G.group.grade); // 전교생 묶음은 학급 교실 없이 특별실만
      const cls = [...new Set(cohorts.flatMap((c) => c.classes).concat(G.roster.classes.map(([n]) => n)))].filter((n) => Number.isInteger(n)).sort((a, b) => a - b);
      return [...grades.flatMap((g) => cls.map((c) => `${g}-${c}`)), ...ROOM_CHOICES];
    };
    /** 고르는 칸(요일·교시, 장소): 정해 둔 목록에서 고른다. 목록에 없는 값(엑셀로 넣은 것)도 보이고, 맨 아래 「직접 입력」으로 새로 적을 수 있다 */
    const pickCell = (p, key, label, base) => {
      const cur = String(p[key] == null ? '' : p[key]).trim();
      const used = []; for (const x of key === 'time' && fixedTimes(p).length ? [p] : allRows()) { const v = String(x[key] == null ? '' : x[key]).trim(); if (v && !base.includes(v) && !used.includes(v)) used.push(v); } // 시간을 정해 둔 반은 그 시간만(이 줄에 이미 든 다른 값은 남긴다)
      const sel = el('select', { class: 'pick-cell' + (cur ? '' : ' empty'), 'aria-label': label, onchange: (ev) => {
        if (ev.target.value !== '__other') { p[key] = ev.target.value; sel.classList.toggle('empty', !ev.target.value); changed(); if (key === 'time') drawFilters(); return; }
        const box = el('input', { type: 'text', class: 'pick-cell', placeholder: label, 'aria-label': label + ' 직접 입력', maxlength: key === 'time' ? '12' : '30', value: cur,
          onchange: () => { p[key] = box.value.trim(); drawSessions(); }, onblur: () => { if (box.isConnected) { p[key] = box.value.trim(); drawSessions(); } },
          onkeydown: (e) => { if (e.key === 'Enter') box.blur(); } });
        sel.replaceWith(box); if (placeBox.get(p) === sel) placeBox.set(p, box); box.focus();
      } }, el('option', { value: '' }, label), [...base, ...used].map((v) => el('option', { value: v, selected: v === cur }, v)), el('option', { value: '__other' }, '직접 입력…'));
      if (key === 'place') {
        // 찬 장소는 고를 수 없게: 누가 쓰는지 옆에 적는다(펼칠 때마다 지금 표로 다시 본다)
        const mark = () => { for (const o of sel.options) { if (!o.value || o.value === '__other') continue; const who = o.value === String(p.place || '').trim() ? [] : takenBy(p, o.value); o.disabled = who.length > 0; o.textContent = who.length ? `${o.value} · ${who[0]}` : o.value; o.title = who.length ? `「${who.join('」 · 「')}」와 겹칩니다` : ''; } };
        mark(); sel.addEventListener('mousedown', mark); sel.addEventListener('focus', mark); sel.addEventListener('keydown', mark);
      }
      return sel;
    };
    const draw = () => {
      if (filt.term === '') filt.term = 0;
      placeBox.clear();
      drawFilters();
      body.replaceChildren(...rows.map((p, i) => {
        if (!shown(p)) return null;
        const inp = (key, ph, type = 'text') => el('input', { type, inputmode: type === 'number' ? 'numeric' : null, value: p[key] == null ? '' : String(p[key]), placeholder: ph, 'aria-label': ph,
          oninput: (ev) => { if (key === 'name') rename(p, ev.target.value); else p[key] = type === 'number' ? intOrNull(ev.target.value) : ev.target.value; changed(); },
          onfocus: key === 'name' ? (ev) => { ev.target.dataset.was = ev.target.value; } : null,
          onchange: key === 'name' ? (ev) => { const was = ev.target.dataset.was || ''; if (was && nameKey(was) !== nameKey(ev.target.value) && fsNames().includes(nameKey(was))) notice('자유학기 사이트 조사에서 이름을 고친 뒤 다시 불러와 주세요'); drawSessions(); } : null });
        return el('tr', {}, multi ? el('td', {}, el('select', { 'aria-label': '기', onchange: (ev) => { p.term = Number(ev.target.value); changed(); } }, [[0, '전체'], ...Array.from({ length: G.group.terms }, (_, k) => [k + 1, String(k + 1)])].map(([v, l]) => el('option', { value: String(v), selected: (p.term || 0) === v }, l)))) : null,
          el('td', {}, inp('name', '프로그램')),
          el('td', {}, many ? el('select', { 'aria-label': '반', onchange: (ev) => { p.cohort = ev.target.value; autoTime(p); drawSessions(); } }, cohorts.map((c, k) => el('option', { value: c.name, selected: p.cohort === c.name, title: cohortLabel(c, k) }, c.name))) : el('span', { class: 'muted cohort-all' }, '전체')),
          clashCell(p),
          el('td', {}, pickCell(p, 'time', '요일·교시', fixedTimes(p).length ? fixedTimes(p) : TIME_CHOICES)), el('td', {}, inp('capacity', '정원', 'number')), el('td', {}, (() => { const b = pickCell(p, 'place', '장소', placeChoices()); placeBox.set(p, b); return b; })()),
          el('td', {}, el('button', { class: 'row-del', type: 'button', 'aria-label': `${p.name || '이 줄'} 삭제`, title: '삭제', onclick: () => { rows.splice(i, 1); drawSessions(); } }, '×')));
      }).filter(Boolean));
      if (groupPeek === G.group.key) for (const x of body.querySelectorAll('button, input, select')) { if (x.tagName === 'BUTTON') x.remove(); else x.disabled = true; } // 들여다보는 중: 걸러 본 뒤에도 잠근 채로
      changed();
    };
    sessionDraws.push(draw);
    /** 자유학기 사이트에 선생님들이 낸 프로그램 이름을 두 표에 넣는다(이미 있는 이름은 건너뛴다). 1기·2기 이름은 서로 중복 불가로 묶는다. 저장은 선생님이 누른다 */
    /** 자유학기 사이트에서 불러온 이름들(이 브라우저에 적어 둔다). 이름이 달라지면 그쪽 프로그램과 이어지지 않으므로 고칠 때 알려 준다 */
    const fsNames = () => { try { const v = JSON.parse(localStorage.getItem('fsNames:' + G.group.key) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
    const pull = async () => {
      const r = await api('GET', `/api/teacher/groups/${G.group.key}/freesem/programs`);
      const have = new Set(allRows().map((p) => nameKey(p.name)).filter(Boolean));
      const haveIn = new Set(allRows().filter((p) => nameKey(p.name)).map((p) => nameKey(p.name) + '|' + p.cohort)); // 반까지 같은 줄
      /** 자유학기 사이트에 적은 맡는 반대로 넣을 반: 앞반은 첫째, 뒷반은 둘째, 둘 다면 두 반에 한 줄씩. 모르면 첫째 반 */
      const into = (h) => cohorts.length < 2 ? null : h === '앞반' ? [cohorts[0].name] : h === '뒷반' ? [cohorts[1].name] : h === '앞반 · 뒷반' ? [cohorts[0].name, cohorts[1].name] : null;
      const added = Object.fromEntries(AREAS.map((a) => [a, 0]));
      let placed = 0, unknown = 0; const differ = [];
      try { localStorage.setItem('fsNames:' + G.group.key, JSON.stringify([...new Set(r.programs.flatMap((s) => [s.title1, s.title2]).map(nameKey).filter(Boolean))].slice(0, 1000))); } catch { /* 적어 두지 못해도 불러오기는 된다 */ }
      for (const s of r.programs) {
        if (!draft[s.area]) continue;
        const pair = multi && s.title2 && nameKey(s.title2) !== nameKey(s.title1);
        const where = into(s.half);
        for (const [name, term] of pair ? [[s.title1, 1], [s.title2, 2]] : [[s.title1, multi ? 1 : 0]]) for (const cohort of where || [cohorts[0].name]) {
          if (where ? haveIn.has(nameKey(name) + '|' + cohort) : have.has(nameKey(name))) {
            if (s.room) for (const p of draft[s.area]) if (nameKey(p.name) === nameKey(name) && (!where || p.cohort === cohort) ) { if (!p.place) { p.place = s.room; placed++; } else if (p.place !== s.room) differ.push([p, s.room]); } // 이미 있는 줄: 비어 있던 장소만 채우고, 다른 곳은 알려 준다
            continue;
          }
          have.add(nameKey(name)); haveIn.add(nameKey(name) + '|' + cohort);
          const n = { name, time: '', cohort, term, capacity: null, place: s.room || '', description: '', clash: pair ? [term === 1 ? s.title2 : s.title1] : [] };
          draft[s.area].push(n);
          if (!where && cohorts.length > 1) unknown++;
          autoTime(n, s.area);
          added[s.area]++;
        }
      }
      for (const a of AREAS) draft[a].splice(0, draft[a].length, ...draft[a].filter((p) => String(p.name || '').trim() || p.time || p.capacity != null)); // 비어 있던 줄은 치운다
      drawSessions();
      const n = AREAS.reduce((x, a) => x + added[a], 0);
      const year = r.year && !r.sameYear ? ` 자유학기 사이트는 ${r.year}학년도입니다.` : '';
      box.replaceChildren(el('div', { class: 'banner ' + (n || placed || differ.length ? 'ok' : 'warn'), role: 'status' }, !r.programs.length ? '자유학기 사이트에 낸 프로그램이 아직 없습니다.' + year
        : n ? `${AREAS.filter((a) => added[a]).map((a) => `${a} ${added[a]}개`).join(' · ')}를 표에 넣었습니다. ${many ? '반, ' : ''}요일·교시, 정원을 채운 뒤 「저장」을 눌러 주세요.${unknown ? ` 반을 모르는 ${unknown}개는 ${cohorts[0].name}에 넣었습니다.` : ''}` + year : placed ? `장소 ${placed}곳을 채웠습니다. 「저장」을 눌러 주세요.` + year : '새로 넣을 프로그램이 없습니다. 모두 이미 표에 있습니다.' + year,
        differ.length ? el('span', { class: 'differ' }, ` 장소가 다른 수업 ${differ.length}개 `, el('button', { type: 'button', class: 'link', id: 'fsPlaces', title: differ.slice(0, 8).map(([p, room]) => `${p.name}: ${p.place} → ${room}`).join('\n'), onclick: (ev) => { for (const [p, room] of differ) p.place = room; drawSessions(); changed(); ev.currentTarget.parentNode.replaceChildren(` 장소 ${differ.length}곳을 자유학기 사이트 값으로 바꿨습니다. 「저장」을 눌러 주세요.`); } }, '자유학기 장소로 바꾸기')) : null));
    };
    const blank = () => ({ name: '', time: '', cohort: cohorts[0].name, term: multi ? 1 : 0, capacity: null, place: '', description: '', clash: [] });
    const termOf = (v) => { const n = Number(String(v || '').replace(/\D/g, '')); return Number.isInteger(n) && n >= 1 && n <= G.group.terms ? n : 0; };
    let pasteDlg = null;
    const paste = el('textarea', { rows: '9', 'aria-label': `${area} 붙여넣기`, placeholder: many ? '생태세밀화 탐구 1기\t월2,3\tA\t20\t과학실1\t1\n생태세밀화 탐구 2기\t월2,3\tA\t20\t과학실1\t2' : '로봇 코딩\t월2,3\t20\t컴퓨터실' });
    draw();
    const send = (list) => list.filter((p) => String(p.name || '').trim()).map((p) => ({ name: p.name, time: p.time || '', cohort: p.cohort, term: p.term || 0, capacity: Number.isInteger(p.capacity) ? p.capacity : null, place: p.place || '', description: p.description || '', clash: clashOf(p) }));
    return el('section', { class: 'card' }, el('div', { class: 'lessons-head' }, el('h2', { class: 'lessons-title' }, area, count), filters),
      many ? null : el('div', { class: 'row cohort-split' }, el('span', { class: 'grow' }, '앞반·뒷반 프로그램이 다른가요?'), el('button', { class: 'gray', onclick: action(box, split) }, '앞반·뒷반 나누기')),
      el('div', { class: 'table-wrap' }, el('table', { class: 'edit lessons' },
        el('thead', {}, el('tr', {}, [multi ? ['기', 'c-term'] : null, ['프로그램', 'c-name'], [[many ? el('span', { class: 'th-key' }, cohorts.map((x) => `${x.name} ${x.classes.length ? showClasses(x.classes) + '반' : '학급 없음'}`).join(' · ')) : null, '반'], 'c-cohort'], ['중복 불가', 'c-dup', '함께 들을 수 없는 프로그램. 고르면 상대 프로그램에도 똑같이 적힙니다(이름이 같은 프로그램은 고르지 않아도 한 번만 듣습니다)'], ['요일·교시', 'c-time'], ['정원', 'c-cap'], ['장소', 'c-place'], ['', 'c-del']].filter((h) => h !== null).map(([h, c, tip]) => el('th', { class: c, title: tip || null }, h)))), body)),
      el('div', { class: 'lesson-tools no-print' },
        el('button', { class: 'tool', type: 'button', onclick: () => { const n = blank(); rows.push(n); autoTime(n); drawSessions(); } }, el('span', { class: 'ti ti-plus', 'aria-hidden': 'true' }), '수업 추가'),
        el('button', { class: 'tool', type: 'button', disabled: !rows.length, onclick: () => { const last = rows[rows.length - 1]; rows.push({ ...last, clash: [...(last.clash || [])], time: '', cohort: cohorts[Math.min(cohorts.length - 1, cohorts.findIndex((c) => c.name === last.cohort) + 1)].name }); drawSessions(); } }, el('span', { class: 'ti ti-copy', 'aria-hidden': 'true' }), '같은 프로그램 한 번 더'),
        teacher.freeSemester && !teacher.demo ? el('button', { class: 'tool', type: 'button', title: '선생님들이 자유학기 사이트에 낸 프로그램 이름을 표에 넣습니다', onclick: action(box, pull) }, el('span', { class: 'ti ti-pull', 'aria-hidden': 'true' }), '자유학기 사이트에서 불러오기') : null,
        el('button', { class: 'tool', type: 'button', onclick: () => pasteDlg.showModal() }, el('span', { class: 'ti ti-paste', 'aria-hidden': 'true' }), '엑셀 붙여넣기')),
      pasteDlg = el('dialog', { class: 'confirm paste-dlg', 'aria-label': `${area} 엑셀 붙여넣기` }, el('h2', {}, '엑셀 붙여넣기'),
        el('p', { class: 'muted' }, `프로그램, 요일·교시, ${many ? '반, ' : ''}정원, 장소${multi ? ', 기(1·2)' : ''}, 중복 불가 순서`),
        paste,
        el('div', { class: 'row' }, el('button', { class: 'gray', type: 'button', onclick: () => pasteDlg.close() }, '취소'), el('span', { class: 'grow' }), el('button', { class: 'primary', type: 'button', onclick: () => {
          const read = paste.value.split('\n').map((line) => line.split(/\t|,(?![0-9])/).map((v) => v.trim())).filter((c) => c[0]);
          if (!read.length) return box.replaceChildren(fail({ message: '붙여넣은 내용이 없습니다.' }));
          const keep = new Map(rows.map((p) => [nameKey(p.name), clashOf(p)])); // 이름이 그대로인 프로그램은 골라 둔 중복 불가를 지킨다
          const ci = (many ? 4 : 3) + (multi ? 1 : 0) + 1; // 마지막 칸: 중복 불가(이름을 / 로 나눠 여러 개)
          const clashIn = (x) => (x[ci] ? x[ci].split(/[\/;|]/).map((v) => v.trim()).filter(Boolean) : null);
          rows.splice(0, rows.length, ...read.map((c) => (many
            ? { name: c[0], time: c[1] || '', cohort: (cohorts.find((x) => x.name === (c[2] || '').replace(/반$/, '')) || cohorts[0]).name, capacity: intOrNull(c[3] || ''), place: c[4] || '', term: multi ? termOf(c[5]) : 0, description: '', clash: clashIn(c) || keep.get(nameKey(c[0])) || [] }
            : { name: c[0], time: c[1] || '', cohort: cohorts[0].name, capacity: intOrNull(c[2] || ''), place: c[3] || '', term: multi ? termOf(c[4]) : 0, description: '', clash: clashIn(c) || keep.get(nameKey(c[0])) || [] })));
          box.replaceChildren();
          pasteDlg.close();
          drawSessions();
        } }, '표에 넣기'))),
      box,
      el('p', {}, el('button', { onclick: action(box, async () => {
        // 중복 불가는 두 표에 걸쳐 있으므로 주제선택·진로탐색을 함께 저장한다
        await saveSetup({ programs: Object.fromEntries(AREAS.map((x) => [x, send(draft[x])])) });
        await renderRounds();
      }) }, '저장')));
  }

  function groupSettingsCard() {
    const box = msgBox();
    const s = G.group.settings;
    const mode = el('select', { id: 'gAuth', disabled: !!teacher.codeOnly }, (teacher.codeOnly ? [['SCHOOL', '학교 신청코드']] : [['SCHOOL', '학교 신청코드'], ['NAME', '학번 + 이름'], ['PIN', '학번 + 이름 + 입장 번호']]).map(([v, l]) => el('option', { value: v, selected: s.authMode === v }, l)));
    const lock = el('input', { type: 'checkbox', checked: !!s.deviceLock });
    const openAt = el('input', { type: 'datetime-local', id: 'gOpen', value: toLocalInput(s.openAt) });
    const deadline = el('input', { type: 'datetime-local', id: 'gDeadline', value: toLocalInput(s.deadlineAt) });
    const contact = el('input', { type: 'text', id: 'gContact', value: s.contact || '', maxlength: '100' });
    const notice = el('textarea', { id: 'gNotice', rows: '3', maxlength: '600' });
    notice.value = s.notice || '';
    // 안내문: 두 반에 같은 글 또는 반마다 다른 글(한 반만 안내하려면 다른 반 칸을 비워 둔다)
    const cs = G.group.cohorts, split = { on: cs.length > 1 && !!s.notices };
    const each = new Map(cs.map((x) => { const a = el('textarea', { rows: '3', maxlength: '600', 'aria-label': `${x.name}반 안내문`, placeholder: '비워 두면 이 반에는 안내문이 없습니다' }); a.value = (s.notices && s.notices[x.name]) || ''; return [x.name, a]; }));
    const noticeBox = el('div', { class: 'notice-box' });
    const drawNotice = () => noticeBox.replaceChildren(...[
      cs.length > 1 ? el('div', { class: 'lf-group notice-pick', 'data-view': '', role: 'group', 'aria-label': '안내문 나누기' }, [[false, '두 반 같이'], [true, '반마다 따로']].map(([v, l]) => el('button', { type: 'button', class: 'lf' + (split.on === v ? ' on' : ''), 'aria-pressed': split.on === v ? 'true' : 'false', onclick: () => {
        if (v && !split.on) for (const a of each.values()) if (!a.value) a.value = notice.value; // 처음 나눌 때는 같이 쓰던 글을 두 칸에 옮겨 둔다
        split.on = v; drawNotice(); } }, l))) : null,
      split.on ? el('div', { class: 'notice-each' }, cs.map((x) => el('div', {}, el('span', { class: 'notice-who' }, `${x.name}반`), each.get(x.name)))) : notice].filter(Boolean));
    drawNotice();
    // 들여다보는 중(접수 시작 뒤): 「두 반 같이 / 반마다 따로」는 눌러 볼 수 있고 글 칸은 잠긴 채로 둔다
    noticeBox.addEventListener('click', () => { if (groupPeek === G.group.key) for (const x of noticeBox.querySelectorAll('textarea')) x.disabled = true; });
    const gx = G.group.guide || {};
    const guideAt = el('input', { type: 'datetime-local', id: 'gdGuide', value: toLocalInput(gx.guideAt) });
    const trialAt = el('input', { type: 'datetime-local', id: 'gdTrial', value: toLocalInput(gx.trialAt) });
    const note = el('input', { type: 'text', id: 'gdNote', maxlength: '60', value: gx.note || '', placeholder: '입학식 날 · 신청코드는 그날 받습니다' });
    const cell = (id, label, input) => el('div', { class: 'set-cell' }, el('label', { for: id }, label), input);
    const cohortPick = G.group.cohorts.length > 1 ? el('select', { id: 'gPreview', onchange: (ev) => { previewCohort = ev.target.value; draftPreview(); } },
      G.group.cohorts.map((c) => el('option', { value: c.name, selected: c.name === previewCohort }, `${c.name}반 학생 화면`))) : null;
    return el('section', { class: 'card' }, el('h2', {}, `⑤ 설정 · ${s.authMode === 'PIN' ? '입장 번호' : s.authMode === 'SCHOOL' ? '학교 신청코드' : '학번+이름'}${s.deadlineAt ? ` · 마감 ${fmtShort(s.deadlineAt)}` : ''}`),
      teacher.codeOnly ? null : [el('label', { for: 'gAuth' }, '입장 방법'), mode],
      s.authMode === 'PIN' && s.entryPin ? el('div', { class: 'pin' }, el('span', { class: 'muted' }, '입장 번호'), el('b', {}, s.entryPin)) : null,
      !teacher.codeOnly || s.deviceLock ? el('label', { class: 'inline' }, lock, '처음 접속한 기기에서만 신청') : null,
      el('div', { class: 'set-grid four' }, cell('gOpen', '시작', openAt), cell('gDeadline', '마감', deadline), cell('gdGuide', '프로그램 안내 여는 때', guideAt), cell('gdTrial', '연습 여는 때', trialAt)),
      el('div', { class: 'set-grid three' }, cell('gContact', '문의처', contact), cell('gdNote', '접수 전 한 줄 안내', note), cohortPick ? cell('gPreview', '미리보기에서 볼 반', cohortPick) : null),
      el('label', { for: 'gNotice' }, '신청 화면 안내문'), noticeBox,
      box,
      el('div', { class: 'set-foot' }, el('button', { id: 'gSave', onclick: action(box, async () => {
        await saveSetup({ settings: { authMode: mode.value, deviceLock: lock.checked, openAt: fromLocalInput(openAt.value), deadlineAt: fromLocalInput(deadline.value), contact: contact.value, notice: notice.value, notices: split.on ? Object.fromEntries([...each].map(([k, a]) => [k, a.value])) : null } });
        await api('PUT', `/api/teacher/groups/${G.group.key}/guide`, { guideAt: fromLocalInput(guideAt.value), trialAt: fromLocalInput(trialAt.value), note: note.value });
        await renderRounds();
      }) }, '저장'),
        (gx.guideAt || gx.trialAt) && preview.portal ? el('div', { class: 'gd-see small-see' }, el('span', { class: 'see-label' }, '학생 화면 미리 보기'), [['여는 날 전', ''], [gx.guideAt ? `${fmtShort(gx.guideAt)}부터` : '안내가 열린 뒤', ''], gx.trialAt ? [`${fmtShort(gx.trialAt)}부터`, ''] : null]
          .map((v, i) => v && el('button', { type: 'button', class: 'link', id: `gdSee${i}`, title: '그날 학생 화면 미리 해 보기', onclick: () => window.open(`${preview.portal}?as=${i}`, '_blank', 'noopener') }, v[0]))) : null));
  }

  /**
   * 자유학기 묶음 카드: 시간대(모집)들을 한데 모으고, 여러 시간대에 한 번에 할 일을 버튼으로 둔다.
   * 같은 영역의 시간대끼리는 겹치지 않게 미리 걸려 있어, 배정은 앞 시간대부터 차례로 한다.
   */
  function groupCard(list, hasBar) { // hasBar: 위에 흐름 띠가 있어 되돌리기를 띠에서 한다
    list.sort((a, b) => a.groupSort - b.groupSort);
    const key = list[0].groupKey;
    const has = (...st) => list.some((r) => st.includes(r.status));
    const only = (st) => list.filter((r) => r.status === st);
    const url = (r, tail) => `/api/teacher/rounds/${r.id}/${tail}`;
    /** 시간대마다 차례로 한다. 어디서 멈췄는지 알 수 있게 시간대 이름을 붙인다 */
    const each = async (rounds, fn) => {
      for (const r of rounds) {
        try { await fn(r); } catch (e) { e.message = `${r.slotLabel} — ${e.message}`; throw e; }
      }
    };
    const run = (fn) => async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      try { await fn(); await renderRounds(); } catch (e) { if (e.status === 401) return boot(); await renderRounds(e); }
      finally { btn.disabled = false; } // 열려 있는 창(배정 결과)의 내려받기 단추는 다시 누를 수 있어야 한다
    };
    const n = list.length;
    const fcfs = list[0].groupMode === 'FCFS'; // 선착순: 학생이 한 화면에서 자리를 잡고, 못 잡은 시간대만 무작위로 채운다
    const buttons = [];
    if (has('PREP') && !has('REVIEW', 'PUBLISHED')) buttons.push(el('button', { class: 'primary', onclick: run(async () => {
      await ask(fcfs ? `시간대 ${n}개의 접수를 모두 시작할까요?\n학생은 QR 하나로 들어와 한 화면에서 모든 시간대를 고릅니다.\n자리는 먼저 신청한 순서로 정해지고, 정원이 찬 곳은 고를 수 없습니다.` : `시간대 ${n}개의 접수를 모두 시작할까요?\n학생은 QR 하나로 들어와 시간대마다 희망을 냅니다.`, '모두 시작');
      await each(only('PREP'), (r) => api('POST', url(r, 'open'), {}));
    }) }, '모두 접수 시작'));
    if (has('OPEN')) buttons.push(el('button', { class: 'primary', onclick: run(async () => {
      await ask('접수 중인 시간대를 모두 마감할까요?\n미제출 학생이 있어도 마감됩니다. 마감 뒤에도 다시 열 수 있습니다.', '모두 마감');
      await each(only('OPEN'), (r) => api('POST', url(r, 'close'), {}));
    }) }, '모두 마감'));
    if (has('OPEN') && !has('PREP', 'REVIEW', 'PUBLISHED')) buttons.push(el('button', { onclick: run(async () => {
      await ask(`모든 시간대를 마감하고 바로 배정할까요?\n${fcfs ? '학생이 잡은 자리는 그대로 확정하고, 자리를 못 잡은 시간대는 남은 자리에 무작위로 채웁니다.' : '신청한 학생은 지망 순서대로 먼저 배정하고, 고르지 않은 학생은 남은 자리에 무작위로 배정합니다.'}\n‘공개’ 전에는 학생에게 보이지 않고, ‘배정 취소’로 되돌릴 수 있습니다.`, '마감하고 배정');
      await each(only('OPEN'), (r) => api('POST', url(r, 'close'), {}));
      if (fcfs) {
        const res = await api('POST', `/api/teacher/groups/${key}/allocate`, {});
        if (res.forced) await tell(`정원을 넘겨 넣은 자리가 ${res.forced}개 있습니다\n겹치지 않는 자리가 없던 학생입니다. 각 시간대의 검토 화면에서 확인해 주세요.`);
      } else await each(list.filter((r) => r.status === 'OPEN' || r.status === 'CLOSED'), (r) => api('POST', url(r, 'allocate'), { includeUnsubmitted: true }));
    }) }, '미선택 학생 무작위 배정'));
    if (fcfs && !has('PREP', 'OPEN') && has('CLOSED')) buttons.push(el('button', { class: 'primary', onclick: run(async () => {
      await ask('배정할까요?\n학생이 잡은 자리는 그대로 확정합니다.\n자리를 못 잡은 시간대는 남은 자리에 무작위로 채웁니다(같은 영역에서 같은 프로그램은 겹치지 않게).\n‘공개’ 전에는 학생에게 보이지 않습니다.', '배정하기');
      const res = await api('POST', `/api/teacher/groups/${key}/allocate`, {});
      if (res.forced) await tell(`정원을 넘겨 넣은 자리가 ${res.forced}개 있습니다\n겹치지 않는 자리가 없던 학생입니다. 각 시간대의 검토 화면에서 확인해 주세요.`);
    }) }, '배정하기'));
    if (!fcfs && !has('PREP', 'OPEN') && has('CLOSED')) buttons.push(el('button', { class: 'primary', onclick: run(async () => {
      await ask('앞 시간대부터 차례로 배정할까요?\n같은 영역에서 이름이 같은 프로그램은 한 학생에게 두 번 배정되지 않습니다.\n미제출 학생은 남은 자리에 무작위로 배정됩니다. ‘공개’ 전에는 학생에게 보이지 않습니다.', '배정하기');
      await each(only('CLOSED'), (r) => api('POST', url(r, 'allocate'), { includeUnsubmitted: true }));
    }) }, '순서대로 배정'));
    if (!has('PREP', 'OPEN', 'CLOSED') && has('REVIEW')) buttons.push(el('button', { class: 'primary', onclick: run(async () => {
      await ask('검토 중인 시간대의 결과를 모두 공개할까요?\n학생 화면에 바로 보입니다. 잘못 공개했다면 ‘모두 공개 전으로 돌아가기’로 거둘 수 있습니다.', '모두 공개');
      await each(only('REVIEW'), async (r) => { const x = await api('GET', `/api/teacher/rounds/${r.id}`); await api('POST', url(r, 'publish'), { runId: x.run.id }); });
    }) }, '모두 공개'));
    if (fcfs && has('REVIEW', 'PUBLISHED')) buttons.push(el('button', { id: 'seeResult', onclick: () => resultDialog(key, files) }, '배정 결과 보기')); // 공개하기 전에 화면에서 먼저 확인한다
    const files = []; // 내려받기: 단추 줄에 두지 않고 「배정 결과 보기」 창 위쪽에 둔다(펼쳐야 하는 곳을 늘리지 않는다)
    if (has('REVIEW', 'PUBLISHED')) files.push(el('button', { class: 'mini gray', onclick: run(async () => {
      // 학생마다 시간대별 배정 프로그램을 한 줄로
      const names = await pickNames(); // 이름을 저장하지 않는 서버: 대조표(엑셀)를 골라 이 컴퓨터에서만 이름을 넣는다
      if (names === false) return;
      const t = await api('GET', `/api/teacher/groups/${key}/table`);
      if (!t.lessons.length) throw new Error('아직 배정된 시간대가 없습니다.');
      downloadBlob(`${t.title}_전체_배정표.xlsx`, xlsxBlob(WorkbookForm.buildXlsx(allocSheets(t, names))));
    }) }, '전체 배정표'));
    if (list[0].configured && has('REVIEW', 'PUBLISHED')) files.push(el('button', { class: 'mini gray', id: 'ttPrint', onclick: run(() => timetablePrint(key)) }, '학생 시간표 인쇄')); // 학교에서는 휴대전화를 걷는다: 종이로 나눠 준다
    if (list[0].configured && has('REVIEW', 'PUBLISHED')) files.push(el('button', { class: 'mini gray', id: 'fsXlsx', onclick: run(async () => {
      // 자유학기 운영 사이트에 그대로 올리는 파일(연결된 학교는 공개할 때 저절로 나가므로 결과 창에서 숨긴다): 한 줄 = 학생 한 명의 수업 하나
      const names = await pickNames();
      if (names === false) return;
      const t = await api('GET', `/api/teacher/groups/${key}/table`);
      if (!t.lessons.length) throw new Error('아직 배정된 시간대가 없습니다.');
      const head = ['기', '영역', '요일·교시', '반 묶음', '프로그램', '장소', '정원', '학년', '반', '번호', '이름'];
      downloadBlob(`${t.year} ${t.title}_자유학기_수강배정.xlsx`, xlsxBlob(WorkbookForm.buildXlsx([{ name: '수강 배정', widths: [5, 10, 10, 8, 22, 16, 6, 6, 5, 6, 12], freeze: 1,
        rows: [head, ...t.lessons.map((x) => [x.term, x.area, x.time, x.cohort, x.program, x.place, x.capacity, x.grade, x.class, x.number, x.name || (names ? names.get(sKey(x)) || '' : '')])] }])));
      if (t.pending.length) await tell(`아직 배정하지 않은 시간대 ${t.pending.length}개는 빠져 있습니다`);
    }) }, '자유학기 사이트용 엑셀'));
    const sample = teacher.demo && fcfs && !has('PREP'); // 체험: 배정하기 전에도 예시를 받아 본다
    if (list[0].configured && (has('REVIEW', 'PUBLISHED') || sample)) files.push(el('button', { class: 'mini gray', onclick: () => rollDialog(key, list[0].year) }, has('REVIEW', 'PUBLISHED') ? '출석부' : '출석부 예시'));
    const linkable = list[0].configured && has('REVIEW', 'PUBLISHED') && !teacher.demo; // 배정한 묶음: 공개 전에는 미리 확인, 공개한 뒤에는 자유학기 운영 사이트로 보낸다
    const fsOpen = () => freesemDialog(key, { year: list[0].year, published: has('PUBLISHED') });
    if (linkable) buttons.push(el('button', { id: 'fsOpen', onclick: fsOpen }, has('PUBLISHED') ? '자유학기로 보내기' : '자유학기 연동'));
    const groupUrl = list[0].groupUrl;
    return el('section', { class: 'card' },
      (() => {
        const rows = list.map((r) => el('div', { class: 'prog row' },
          el('div', { class: 'grow' }, el('b', {}, r.slotLabel), el('span', {}, `${STEPS.find((s) => s[0] === r.status)[1]} · ${r.students}명`)),
          el('button', { onclick: () => openRound(r.id) }, '열기')));
        if (!list[0].configured) return rows;
        const steps = [...new Set(list.map((r) => STEPS.find((s) => s[0] === r.status)[1]))];
        return el('div', { class: 'row slots-line' }, el('span', { class: 'slots-state' }, `시간대 ${n}개 · ${steps.join(' · ')}`), popBtn('시간대 보기', `시간대 ${n}개`, () => list.map((r) => el('div', { class: 'prog row' },
          el('div', { class: 'grow' }, el('b', {}, r.slotLabel), el('span', {}, `${STEPS.find((s) => s[0] === r.status)[1]} · ${r.students}명`)),
          el('button', { onclick: (ev) => { ev.target.closest('dialog').close(); openRound(r.id); } }, '열기'))), 'slots-dlg'));
      })(),
      el('div', { class: 'row group-actions' }, buttons, !(fcfs && has('REVIEW', 'PUBLISHED')) ? files : null),

      linkable ? freesemNote(key, fsOpen, has('PUBLISHED')) : null,
      fcfs && has('PREP') && !list[0].configured ? groupPrograms(list, run) : null,
      fcfs && has('OPEN', 'CLOSED') && !has('REVIEW', 'PUBLISHED') && !(hasBar && (list.every((r) => r.status === 'OPEN') || list.every((r) => r.status === 'CLOSED'))) ? el('div', { class: 'row' }, el('button', { class: 'link', onclick: run(async () => {
        await ask('모든 시간대를 준비 단계로 되돌릴까요?' + String.fromCharCode(10) + '학생은 자기 신청을 볼 수 있지만 고칠 수는 없습니다. 이미 잡은 자리는 그대로 남습니다.' + String.fromCharCode(10) + '명부·수업 표를 고친 뒤 다시 ‘접수 시작’을 누르면 이어서 받습니다.', '되돌리기');
        await each(list.filter((r) => r.status === 'OPEN' || r.status === 'CLOSED'), (r) => api('POST', url(r, 'pause'), {}));
      }) }, '← 모두 준비 단계로')) : null,
      has('PUBLISHED') && !(hasBar && list.every((r) => r.status === 'PUBLISHED')) ? el('div', { class: 'row' }, el('button', { class: 'link', onclick: run(async () => { // 모두 공개했으면 위 흐름 띠의 「← 배정 검토」가 같은 일을 한다
        const pub = only('PUBLISHED');
        await askRisky(`공개한 시간대 ${pub.length}개를 모두 거둘까요?\n학생 화면에서 결과가 사라집니다. 이미 본 학생은 기억합니다.\n배정 결과는 그대로 남아 다시 공개할 수 있습니다.`, '공개 취소');
        await each(pub, (r) => api('POST', url(r, 'unpublish'), {}));
      }) }, '← 모두 공개 전으로 돌아가기')) : null,
      fcfs && !has('PREP', 'OPEN', 'CLOSED', 'PUBLISHED') && !hasBar ? el('div', { class: 'row' }, el('button', { class: 'link', onclick: run(async () => { // 자유학기 묶음은 위 흐름 띠의 「← 마감」이 같은 일을 한다
        await ask('배정을 취소하고 접수 마감으로 돌아갈까요?\n무작위로 채운 자리만 지워집니다. 학생이 잡은 자리는 그대로 남습니다.', '배정 취소');
        await api('POST', `/api/teacher/groups/${key}/unallocate`, {});
      }) }, '← 배정 취소')) : null,
      el('details', { class: 'danger-zone' }, el('summary', {}, '위험한 작업'), el('button', { class: 'link', onclick: run(async () => {
        await askRisky(`“${list[0].groupTitle}” 묶음을 삭제할까요?\n시간대 ${n}개의 명부·프로그램·신청·배정 결과가 모두 지워집니다. 되돌릴 수 없습니다.`, '삭제');
        await each([...list].reverse(), (r) => api('POST', url(r, 'delete'), {}));
      }) }, '묶음 삭제')));
  }

  /**
   * 묶음 한 번에 준비: 프로그램을 한 줄에 하나씩(이름, 정원, 장소) 적어 고른 시간대들에 함께 넣는다.
   * 명부·시각·입장 방법·안내문은 아무 시간대나 열어 넣으면 묶음 전체에 들어간다.
   */
  function groupPrograms(list, run) {
    const prep = list.filter((r) => r.status === 'PREP');
    const text = el('textarea', { rows: '6', 'aria-label': '프로그램 목록', placeholder: '로봇 코딩, 20, 컴퓨터실\n영화로 보는 역사, 20, 1-1 교실\n생활 속 과학, 20, 과학실' });
    const boxes = prep.map((r) => [r, el('input', { type: 'checkbox', checked: true })]);
    const parse = () => text.value.split('\n').map((line) => line.split(/[,\t]/).map((v) => v.trim())).filter((c) => c[0]).map(([name, target, place]) => ({ name, target: Number(target), place: place || '' }));
    const draw = () => {
      if (!preview.on || !preview.base || preview.base.key !== list[0].groupKey) return;
      const typed = previewPrograms(parse().map((p) => ({ ...p, target: Number.isInteger(p.target) ? p.target : 0 })));
      const picked = new Set(boxes.filter(([, c]) => c.checked).map(([r]) => r.id));
      // 아무것도 적지 않았으면 저장된 프로그램을 그대로 보여 준다
      const slots = preview.base.slots.map((s) => (typed.length && picked.has(s.id) ? { ...s, programs: typed } : s));
      showPreview('group', groupPayload(preview.base.info, slots), draw);
    };
    text.addEventListener('input', draw);
    for (const [, c] of boxes) c.addEventListener('change', draw);
    return el('details', {}, el('summary', {}, '프로그램 한 번에 넣기'),
      el('p', { class: 'muted' }, '한 줄에 하나씩 · 이름, 정원, 장소(선택). 고른 시간대의 프로그램이 이 목록으로 바뀝니다.'),
      text,
      boxes.map(([r, c]) => el('label', { class: 'inline' }, c, r.slotLabel)),
      el('div', { class: 'row' }, el('button', { class: 'gray', onclick: async () => { preview.on = true; await loadPreviewBase(list[0].groupKey); draw(); } }, '학생 화면 미리보기')),
      el('p', {}, el('button', { onclick: run(async () => {
        const programs = parse();
        if (!programs.length) throw new Error('프로그램을 한 줄에 하나씩 적어 주세요.');
        const bad = programs.find((p) => !Number.isInteger(p.target) || p.target < 1);
        if (bad) throw new Error(`"${bad.name}"의 정원을 숫자로 적어 주세요. 예: ${bad.name}, 20`);
        await api('PUT', `/api/teacher/groups/${list[0].groupKey}/programs`, { roundIds: boxes.filter(([, c]) => c.checked).map(([r]) => r.id), programs });
      }) }, '고른 시간대에 넣기')));
  }

  async function openRound(id) {
    try {
      if (!d || d.round.id !== id) peek = null;
      d = await api('GET', `/api/teacher/rounds/${id}`);
      const listed = await api('GET', '/api/teacher/rounds');
      others = listed.rounds.filter((r) => r.id !== id);
      if (listed.schoolUrl) preview.portal = new URL(listed.schoolUrl).pathname;
      schoolLink = listed.schoolUrl || null; guiding = false;
      preview.rows = null;
      preview.tab = d.round.status === 'PUBLISHED' ? 'result' : 'form';
      // 모집을 열면 학생 화면 미리보기를 항상 오른쪽에 둔다(접어 둘 수 있다). 준비 단계에서는 고치는 대로, 그 뒤에는 저장된 프로그램으로 보여 준다
      preview.on = true;
      if (d.round.fcfs) await loadPreviewBase(d.round.groupKey);
      location.hash = `round-${id}`;
      where = 'round';
      renderRound();
    } catch (e) {
      if (e.status === 401) return boot();
      location.hash = '';
      mount(root, topBar(true), fail(e));
    }
  }
  let schoolLink = null; // 학생 공통 주소(학교 전체 신청 목록)
  const base = () => `/api/teacher/rounds/${d.round.id}`;
  const refresh = () => (where === 'group' ? renderRounds() : openRound(d.round.id));

  function renderRound() {
    applyAnonNames();
    const st = d.round.status;
    const idx = STEPS.findIndex((s) => s[0] === st);
    if (STEPS.findIndex((s) => s[0] === peek) >= idx) peek = null; // 지난 단계만 들여다볼 수 있다
    if (st !== 'PREP' || d.round.configured) pushPreview(d.programs);
    // 지난 단계는 눌러서 들여다볼 수 있다(보기 전용). 지금 단계를 누르면 돌아온다.
    const parts = [topBar(true),
      titleLine(d.round.title, d.round.year, d.round.grade, st === 'PREP' && !d.round.configured && !peek ? (title, year, grade) => api('PUT', `${base()}/settings`, { title, year, grade, contact: d.round.contact, deadlineAt: d.round.deadlineAt, openAt: d.round.openAt, allowNoPref: d.round.allowNoPref }) : null),
      stepsBar(idx)];
    if (d.round.groupKey && !d.round.configured && !d.round.solo && d.round.status === 'PREP' && !peek) parts.push(el('div', { class: 'banner info' }, `자유학기 묶음 · 다른 시간대 ${d.siblings}개에도 함께 들어갑니다${d.round.fcfs ? ' · 인원 칸은 정원입니다' : ''}`));
    if (peek) {
      const name = STEPS.find((s) => s[0] === peek)[1];
      parts.push(el('div', { class: 'banner info peekbar no-print' }, el('span', {}, `${name} · 보기 전용`),
        el('button', { class: 'mini', onclick: () => { peek = null; renderRound(); } }, '지금 단계로')));
      if (peek === 'PREP') parts.push(...readOnly([rosterViewCard(), programsCard(), authCard(), settingsCard(), qrCard(), noticeCard(), restrictionsCard(), avoidCard()]));
      if (peek === 'OPEN') parts.push(...readOnly([statsCard(), pendingCard(), qrCard(), noticeCard()]));
      if (peek === 'CLOSED') parts.push(...readOnly([statsCard(), pendingCard()]));
      if (peek === 'REVIEW') parts.push(...readOnly(resultCards()));
      return mount(root, parts);
    }
    if (issued) parts.push(codesCard());
    if (st === 'PREP' && d.round.configured) parts.push(el('div', { class: 'banner info' }, '명부·프로그램·설정은 묶음 화면에서 고칩니다'), rosterViewCard(), restrictionsCard());
    if (st === 'PREP' && justMade === d.round.id) parts.push(el('div', { class: 'banner info made-next no-print' }, el('span', { class: 'grow' }, el('b', {}, '모집을 만들었습니다. '), '다음: 프로그램과 정원을 넣고, 신청 기간을 정해 주세요.'),
      el('div', { class: 'row' }, el('button', { class: 'mini', onclick: () => { justMade = null; tabAt.set('r' + d.round.id, 'roster'); renderRound(); requestAnimationFrame(() => { const t = document.querySelector('.prog-edit, [aria-label="프로그램 이름"]'); if (t) t.scrollIntoView({ block: 'center' }); }); } }, '프로그램 넣기'),
        el('button', { class: 'mini gray', onclick: () => { justMade = null; tabAt.set('r' + d.round.id, 'time'); renderRound(); } }, '신청 기간 정하기'))));
    else if (justMade && justMade !== (d && d.round.id)) justMade = null;
    if (st === 'PREP' && !d.round.configured) parts.push(prepNext(), modeCard(), ...tabs([
      // 명부와 프로그램은 한 화면에서 각각 접고 편다(필요한 쪽만 펼쳐 놓고 일한다)
      { id: 'roster', label: '명부 · 프로그램', done: d.students.length > 0 && d.programs.length > 0, node: el('div', {},
        fold(plain(schoolWay() ? schoolTargetCard() : (d.round.authMode === 'ANON' || teacher.codeOnly ? anonRosterCard() : rosterCard())), 'roster', !d.students.length), // 명부가 들어 있으면 접어 두고 프로그램 칸을 바로 보인다
        bundleCard(),
        fold(plain(programsCard()), 'programs', true)) },
      schoolWay() ? null : { id: 'auth', label: '입장', done: true, node: el('div', {}, plain(authCard()), ['CODE', 'ANON'].includes(d.round.authMode) ? plain(codesIssueCard()) : null) },
      { id: 'time', label: '일정·보관', done: true, node: el('div', {}, plain(settingsCard()), plain(autoDeleteCard())) },
      schoolWay() ? null : { id: 'qr', label: 'QR', done: true, node: plain(qrCard()) },
      { id: 'more', label: '배정 조건·안내', done: true, node: el('section', { class: 'card' }, el('div', { class: 'more-body' }, [noticeCard(), preassignCard(), restrictionsCard(), d.round.fcfs ? null : avoidCard()].filter(Boolean))) },
    ]));
    if (st === 'OPEN') parts.push(openNext(), statsCard(), ...tabs([
      { id: 'pending', label: pendShow === 'done' ? `제출 ${d.students.length - unresolved().length}` : `미제출 ${unresolved().length}`, done: true, node: pendingCard() },
      { id: 'qr', label: 'QR', done: true, node: qrCard() },
      { id: 'more', label: '안내 · 미리 배정', done: true, node: el('div', {}, [noticeCard(), preassignCard()].filter(Boolean)) },
    ], { plain: true, key: 'open' + d.round.id }));
    if (st === 'CLOSED') parts.push(closedNext(), statsCard(), pendingCard());
    if (st === 'REVIEW' || st === 'PUBLISHED') {
      const [stats, anon, school, list] = resultCards();
      parts.push(reviewNext(), stats, ...tabs([
        { id: 'list', label: '명단', done: true, node: list },
        { id: 'files', label: '내려받기 · 출석부', done: true, node: el('div', {}, [teacher.codeOnly ? tip('받을 때마다 대조표(엑셀)를 고르면 학번으로 이름을 넣습니다 · 이름은 이 컴퓨터에서만 쓰고 서버로 보내지 않습니다') : null, school, rosterFileCard(), attendanceCard(), anon].filter(Boolean)) },
      ], { plain: true, key: 'result' + d.round.id }));
    }
    // 자동 삭제 설정은 한 화면에 한 번만: 준비 단계는 「일정·보관」 탭 안, 배정 뒤에는 결과 아래(예정일과 함께)
    parts.push(st === 'REVIEW' || st === 'PUBLISHED' ? autoDeleteCard() : null, deleteLink());
    mount(root, parts);
  }

  /** 자동 삭제: 결과를 발표하고 정한 날수가 지나면 이 모집을 서버에서 지운다. 모집마다 켜고 끈다. */
  function autoDeleteCard() {
    const box = msgBox();
    const r = d.round, days = r.autoDeleteDays;
    const cb = el('input', { type: 'checkbox', checked: r.autoDelete });
    cb.onchange = action(box, async () => {
      const on = cb.checked;
      try { await api('PUT', `${base()}/auto-delete`, { on }); } catch (e) { cb.checked = !on; throw e; }
      await refresh();
    });
    // 며칠 뒤 지울지 고른다
    const daySel = el('select', { 'aria-label': '자동 삭제 날수', disabled: !r.autoDelete }, (r.deleteDayChoices || [days]).map((n) => el('option', { value: String(n), selected: n === days }, `${n}일`)));
    daySel.onchange = action(box, async () => { await api('PUT', `${base()}/auto-delete`, { on: true, days: Number(daySel.value) }); await refresh(); });
    const published = r.status === 'PUBLISHED' && d.run && d.run.publishedAt;
    let note;
    if (!r.autoDelete) note = el('p', { class: 'muted' }, '꺼져 있습니다. 이 모집은 직접 지울 때까지 서버에 남습니다.');
    else if (published) {
      const gone = new Date(new Date(d.run.publishedAt).getTime() + days * 86400000);
      const ymd = `${gone.getFullYear()}-${String(gone.getMonth() + 1).padStart(2, '0')}-${String(gone.getDate()).padStart(2, '0')}`;
      note = el('div', { class: 'banner warn' }, el('b', {}, `${ymd} 자동 삭제 예정`), ` · 이 모집의 대상 명부·프로그램·신청·배정 결과가 서버에서 지워집니다. 그 전에 명단을 내려받아 두세요. 학교 설정의 전교생 학번·코드는 남습니다.`);
    } else note = el('p', { class: 'muted' }, `켜져 있습니다 · 결과 공개 ${days}일 뒤 이 모집 자료가 서버에서 지워집니다(전교생 학번·코드는 남습니다)`);
    return el('section', { class: 'card no-print' },
      el('div', { class: 'row auto-del' }, el('label', { class: 'inline' }, cb, '결과 공개 후 자료 자동 삭제'), daySel, el('span', {}, '뒤')), note, box);
  }

  /** 모집 삭제: 맨 아래에 작게 둔다. 지우면 명부·신청·배정 결과가 모두 없어진다. */
  function deleteLink() {
    const box = msgBox();
    const submitted = d.students.filter((s) => s.app).length;
    const canReset = d.round.status === 'PREP' && !d.round.configured && (d.students.length || d.programs.length);
    return el('details', { class: 'danger-zone no-print' }, el('summary', {}, '위험한 작업'), box,
      canReset ? el('button', { class: 'link reset-link', onclick: action(box, async () => {
        await askRisky(`이 모집을 초기화할까요?\n명부 ${d.students.length}명, 프로그램 ${d.programs.length}개${submitted ? `, 받은 신청 ${submitted}건` : ''}을 모두 지웁니다. 되돌릴 수 없습니다.\n모집 이름과 설정(입장 방법·안내문·시각)은 남습니다.`, '초기화');
        await api('POST', `${base()}/reset`, {}); await refresh();
      }) }, '초기화하기') : null,
      el('button', { class: 'link', onclick: action(box, async () => {
        await askRisky(`‘${d.round.title}’ 모집을 삭제할까요?\n명부·프로그램·신청·배정 결과가 모두 지워지고 되돌릴 수 없습니다.\n(명부 ${d.students.length}명, 프로그램 ${d.programs.length}개, 받은 신청 ${submitted}건${d.run ? ', 배정 결과' : ''})\n학생 QR·주소도 더는 열리지 않습니다.${d.run ? ' 필요한 명단은 먼저 내려받아 두세요.' : ''}`, '삭제');
        await api('POST', `${base()}/delete`, {});
        d = null; issued = null; location.hash = ''; await renderRounds();
      }) }, '모집 삭제'));
  }

  // ───────── 지난 단계 보기(보기 전용) ─────────
  let justMade = null; // 방금 만든 모집(다음 단계 안내를 한 번 보여 준다)
  let peek = null; // 들여다보는 지난 단계. null 이면 지금 단계
  let others = []; // 같은 학교의 다른 모집(겹치지 않게 고를 때 쓴다)
  let stepsFrom = null; // 단계 줄이 직전에 있던 자리(여기서부터 미끄러진다)

  /**
   * 단계 줄: 한 줄짜리 홈 위에서 알약이 고른 단계로 미끄러지고, 지나온 단계까지 옅은 색이 채워진다.
   * 지난 단계를 누르면 알약이 그쪽으로 옮겨 가며 보기 전용으로 열린다.
   */
  function stepsBar(idx) {
    const sel = peek ? STEPS.findIndex((s) => s[0] === peek) : idx;
    const from = stepsFrom && stepsFrom.id === d.round.id ? stepsFrom : { pos: sel, fill: idx };
    const fill = el('li', { class: 'steps-fill', 'aria-hidden': 'true' });
    const thumb = el('li', { class: 'steps-thumb' + (peek ? ' peek' : ''), 'aria-hidden': 'true' });
    fill.style.setProperty('--n', from.fill + 1); // style 속성은 보안 정책(CSP)에 막히므로 이렇게 넣는다
    thumb.style.setProperty('--i', from.pos);
    if (from.pos !== sel || from.fill !== idx) {
      // 화면에 붙은 다음 프레임에 옮겨야 움직임이 보인다
      requestAnimationFrame(() => requestAnimationFrame(() => { thumb.style.setProperty('--i', sel); fill.style.setProperty('--n', idx + 1); }));
    }
    stepsFrom = { id: d.round.id, pos: sel, fill: idx };
    return el('ol', { class: 'steps no-print' }, fill, thumb, STEPS.map(([k, label], i) => el('li', { class: (i < idx ? 'done' : i === idx ? 'now' : 'todo') + (i === sel ? ' sel' : ''), 'aria-current': i === idx ? 'step' : null },
      idx > 0 && i <= idx ? el('button', { type: 'button', title: i < idx ? `${label} 단계 보기` : '지금 단계', onclick: () => { peek = i < idx ? k : null; renderRound(); } }, i < idx || (k === 'PUBLISHED' && i === idx) ? el('span', { class: 'step-check', 'aria-hidden': 'true' }, '✓') : null, label) : label)));
  }
  /** 카드를 보기 전용으로 바꾼다: 누르는 버튼은 없애고 입력 칸은 잠근다. data-view 로 표시한 보기용 조작(묶어 보기 등)만 남긴다. */
  function readOnly(nodes) {
    const list = nodes.flat().filter(Boolean);
    for (const n of list) {
      n.classList.add('peek');
      for (const x of n.querySelectorAll('button, input, select, textarea')) {
        if (x.closest('[data-view]')) continue;
        if (x.tagName === 'BUTTON' || x.type === 'file') x.remove(); else x.disabled = true;
      }
    }
    return list;
  }
  /** 명부를 반별로 접어 보여 준다(준비 단계의 명부 카드는 올리는 칸뿐이라 따로 둔다) */
  /** 등록된 명부를 반별로 접어 보여 준다(누가 들어 있는지 확인용) */
  function rosterList() {
    const groups = new Map();
    for (const s of [...d.students].sort((a, b) => a.grade - b.grade || a.class - b.class || a.number - b.number)) {
      const key = `${s.grade}학년 ${s.class}반`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(s);
    }
    return [...groups].map(([name, list]) => el('details', {}, el('summary', {}, `${name} · ${list.length}명`),
      el('div', { class: 'table-wrap' }, el('table', {}, el('thead', {}, el('tr', {}, ['번호', '이름'].map((h) => el('th', {}, h)))),
        el('tbody', {}, list.map((s) => el('tr', {}, el('td', {}, String(s.number)), el('td', {}, s.name))))))));
  }
  function rosterViewCard() {
    if (d.students.some((x) => x.name)) return el('section', { class: 'card' }, el('h2', {}, `① 명부 · ${d.students.length}명`), rosterList());
    const byClass = new Map();
    for (const x of [...d.students].sort((a, b) => a.grade - b.grade || a.class - b.class || a.number - b.number)) {
      const k = `${x.grade}학년 ${x.class}반`;
      if (!byClass.has(k)) byClass.set(k, []);
      byClass.get(k).push(x.number);
    }
    const ranges = (nums) => { // [1,2,3,5,7,8] → 1~3, 5, 7~8
      const out = [];
      for (let i = 0; i < nums.length; i++) { let j = i; while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++; out.push(j > i ? `${nums[i]}~${nums[j]}` : String(nums[i])); i = j; }
      return out.join(', ');
    };
    // 학년마다 한 줄 요약. 반은 작은 칸으로 모아 「반별 보기」로 펼친다(번호가 비는 반이 있으면 처음부터 펼치고 노랗게)
    const grades = new Map();
    for (const [name, nums] of byClass) { const [g, c] = name.match(/\d+/g).map(Number); if (!grades.has(g)) grades.set(g, []); grades.get(g).push({ c, nums, r: ranges(nums) }); }
    // 결번·제적으로 중간 번호가 빈 반: 1번부터 마지막 번호 사이에 없는 번호를 그대로 보여 준다
    const gaps = (x) => { const have = new Set(x.nums), out = []; for (let n = 1; n <= x.nums[x.nums.length - 1]; n++) if (!have.has(n)) out.push(n); return out; };
    const odd = (x) => gaps(x).length > 0;
    const gapText = (x) => { const g = gaps(x); return '빈 번호 ' + (g.length > 3 ? g.slice(0, 3).join(', ') + ' 외 ' + (g.length - 3) : g.join(', ')); };
    const anyOdd = [...grades.values()].some((l) => l.some(odd));
    const lines = [...grades].map(([g, list]) => {
      const same = list.every((x) => x.r === list[0].r);
      const total = list.reduce((a, x) => a + x.nums.length, 0);
      if (g === 0) return el('li', {}, el('b', {}, '번호만'), ` · ${total}명(${list[0].r}번)`); // 학년·반 없이 번호만 쓰는 명부
      return el('li', {}, el('b', {}, `${g}학년`), ` · ${list.length}개 반 · `, same ? `반마다 ${list[0].nums.length}명(${list[0].r}번)` : `${total}명`, list.some(odd) ? el('span', { class: 'gap-note' }, ` · 번호 빈 반 ${list.filter(odd).length}개`) : null);
    });
    const tiles = el('div', { class: 'class-tiles' }, [...grades].filter(([g]) => g > 0).flatMap(([g, list]) => list.map((x) =>
      el('div', { class: 'class-tile' + (odd(x) ? ' odd' : ''), title: `${g}학년 ${x.c}반 · ${x.r}번${odd(x) ? ' · ' + gapText(x) : ''}` }, el('b', {}, grades.size > 1 ? `${g}-${x.c}` : `${x.c}반`), el('span', {}, `${x.nums.length}명`), odd(x) ? el('small', {}, gapText(x)) : null))));
    const fold = el('div', { class: 'grow-fold' + (anyOdd ? ' open' : '') }, el('div', {}, tiles));
    const toggle = el('button', { type: 'button', class: 'link fold-btn', 'data-view': '', 'aria-expanded': String(anyOdd), onclick: () => { const on = fold.classList.toggle('open'); toggle.setAttribute('aria-expanded', String(on)); toggle.textContent = on ? '반별 접기' : '반별 보기'; } }, anyOdd ? '반별 접기' : '반별 보기');
    return el('section', { class: 'card roster-sum' }, el('div', { class: 'row' }, el('h2', { class: 'grow' }, `① 명부 · ${d.students.length}명`), toggle),
      el('ul', { class: 'grade-lines' }, lines), fold);
  }

  // ───────── 준비 ─────────
  /** 필수 지망: 지망마다 밀어서 켜고 끄는 스위치(초록 = 필수, 빨강 = 선택). 1지망은 늘 필수. 3지망을 켜면 2지망도 켜지고, 2지망을 끄면 3지망도 꺼진다 */
  function needSwitches(box) {
    const need = d.round.minPrefs || 1;
    const locked = d.round.status !== 'PREP';
    const sw = (rank) => {
      const on = need >= rank;
      return el('div', { class: 'need-item' }, el('span', { class: 'need-rank' }, `${rank}지망`),
        el('button', { type: 'button', class: 'switch' + (on ? ' on' : ''), role: 'switch', 'aria-checked': on ? 'true' : 'false', 'aria-label': `${rank}지망 필수`, disabled: rank === 1 || locked,
          onclick: action(box, async () => { await api('PUT', `${base()}/min-prefs`, { count: on ? rank - 1 : rank }); await refresh(); }) }, el('span', { class: 'knob' })),
        el('span', { class: 'need-state' + (on ? ' on' : '') }, on ? '필수' : '선택'));
    };
    return el('div', { class: 'need-prefs' }, el('div', { class: 'need-title' }, '꼭 골라야 하는 지망'), el('div', { class: 'need-row' }, sw(1), sw(2), sw(3)),
      el('span', { class: 'q-wrap' }, qHelp(need === 1 ? '1지망만 꼭 고르고, 2·3지망은 골라도 되고 안 골라도 됩니다' : `${need}지망까지 모두 골라야 제출됩니다` + (locked ? ' · 준비 단계에서만 바꿉니다' : ''))));
  }

  /**
   * 신청 방식: 희망 조사·추첨(1~3지망을 받아 추첨)과 선착순(먼저 신청한 순서로 자리를 잡는다) 가운데 고른다.
   * 선착순은 학생 화면이 예매처럼 바뀐다: 신청 가능 / 마감, 누르면 바로 신청.
   */
  function modeCard() {
    const box = msgBox();
    const now = d.round.ranked ? 'RANKED' : d.round.fcfs ? 'FCFS' : 'LOTTERY';
    const submitted = d.students.filter((s) => s.app).length;
    const pick = (mode) => action(box, async () => {
      if (mode === now) return;
      if (submitted && (mode === 'LOTTERY') !== (now === 'LOTTERY')) await askRisky(`신청 방식을 바꿀까요?\n받아 둔 신청 ${submitted}건은 방식이 달라 지워집니다.`, '바꾸기');
      await api('PUT', `${base()}/mode`, { mode });
      await refresh();
    });
    return el('section', { class: 'card mode no-print' },
      el('div', { class: 'seg three', role: 'group', 'aria-label': '신청 방식' },
        el('button', { type: 'button', class: now === 'LOTTERY' ? 'on' : '', onclick: pick('LOTTERY') }, '희망 조사 · 추첨'),
        el('button', { type: 'button', class: now === 'FCFS' ? 'on' : '', onclick: pick('FCFS') }, '선착순'),
        el('button', { type: 'button', class: now === 'RANKED' ? 'on' : '', onclick: pick('RANKED') }, '선착순 · 1~3지망')),
      el('span', { class: 'q-wrap mode-q' }, qHelp(now === 'RANKED' ? '1~3지망을 내는 순간, 자리가 있는 지망으로 바로 신청됩니다' : now === 'FCFS' ? '프로그램 하나를 누르면 바로 신청됩니다 · 정원이 차면 마감' : d.round.maxPrefs === 1 ? '배정 기준 · 1지망만 신청 · 정원을 넘으면 무작위 추첨' : '배정 기준 · 1지망이 정원을 넘으면 무작위 추첨 · 떨어지면 2·3지망 순 배정 · 접수 시각은 영향 없음')),
      now === 'LOTTERY' ? el('label', { class: 'inline one-pref' }, el('input', { type: 'checkbox', checked: d.round.maxPrefs === 1, disabled: d.round.status !== 'PREP', onchange: action(box, async (ev) => {
        await api('PUT', `${base()}/max-prefs`, { count: d.round.maxPrefs === 1 ? 3 : 1 }); await refresh();
      }) }), '1지망만 받기 (단일 추첨)') : null,
      (now === 'LOTTERY' && d.round.maxPrefs !== 1) || now === 'RANKED' ? needSwitches(box) : null,
      box);
  }
  function prepNext() {
    const box = msgBox();
    const submitted = d.students.filter((s) => s.app).length;
    const booked = !!d.round.openAt && new Date(d.round.openAt) > new Date(); // 시작 시각을 앞날로 정해 둠
    const goTab = (tab, sel) => () => {
      tabAt.set('r' + d.round.id, tab); renderRound();
      requestAnimationFrame(() => { const t = document.querySelector(sel); if (t) t.scrollIntoView({ block: 'center' }); });
    };
    const toProg = ['프로그램 넣기', goTab('roster', '.prog-edit')], toRoster = ['명부 넣기', goTab('roster', '.roster-sum, .xl-card')], toMore = ['배정 조건 보기', goTab('more', '.more-body')], toTime = ['일정 고치기', goTab('time', '#sDeadline')];
    const modeName = () => (d.round.ranked ? '선착순 · 1~3지망' : d.round.fcfs ? '선착순' : d.round.maxPrefs === 1 ? '희망 조사 · 추첨(1지망만)' : '희망 조사 · 추첨');
    const sumOf = () => d.programs.reduce((a, p) => a + p.target, 0);
    // 선착순은 정원이 곧 자리 수, 추첨은 「최대 정원」까지 늘려 맞출 수 있다
    const seatsOf = () => (d.round.fcfs ? sumOf() : d.programs.reduce((a, p) => a + (p.maxCapacity == null ? p.target : Math.max(p.target, p.maxCapacity)), 0));
    /** 시작을 막는 조건: 서버가 신청 방식에 맞춰 검사한 것(openChecks)을, 고칠 곳과 함께 */
    const blocks = () => d.openChecks.filter((c) => !c.ok && !/마감 시각|시작 시각/.test(c.text)).map((c) => {
      const n = d.students.length, short = n - seatsOf();
      if (/^명부/.test(c.text)) return { text: '명부가 비어 있습니다. 대상 학생을 먼저 넣어 주세요', fix: toRoster };
      if (/^프로그램 \d+개/.test(c.text)) return { text: '프로그램이 없습니다. 프로그램과 정원을 넣어 주세요', fix: toProg };
      if (short > 0 && /정원 합계|자리가 모자랍니다|인원 합계/.test(c.text)) return { text: `정원 합계가 학생 수보다 ${short}명 모자랍니다. 프로그램을 추가하거나 정원을 늘려 주세요`, fix: toProg };
      if (/전원 배정 가능|겹치지 않게/.test(c.text)) return { text: d.round.fcfs ? '모든 학생이 겹치지 않게 들어갈 자리가 없습니다. 정원과 참여 제한을 확인해 주세요' : '참여 제한이나 미리 배정 때문에 갈 곳이 없는 학생이 있습니다. 배정 조건을 확인해 주세요', fix: toMore };
      return { text: c.text, fix: toProg };
    });
    /** 누르면: 저장하지 않은 프로그램을 먼저 저장 → 막는 조건이면 이유를 창으로 → 주의할 것은 물어보고 → 요약 확인 → 시작 */
    const start = async () => {
      if (draftOf()) { const res = await saveProgDraft(); await tellReset(res); await refresh(); }
      const bl = blocks();
      if (bl.length) {
        await ask(`지금은 접수를 시작할 수 없습니다\n${bl.map((x) => '· ' + x.text).join('\n')}\n이대로는 모든 학생을 배정할 수 없어 시작하지 않았습니다.`, bl[0].fix[0], '닫기');
        return bl[0].fix[1]();
      }
      const r = d.round, now = new Date(), n = d.students.length, sum = sumOf();
      const willBook = !!r.openAt && new Date(r.openAt) > now;
      const pastDeadline = !!r.deadlineAt && new Date(r.deadlineAt) <= now;
      const wrongOrder = !!r.openAt && !!r.deadlineAt && new Date(r.openAt) >= new Date(r.deadlineAt);
      // 주의 창: 기본 포커스는 「돌아가서 고치기」(엔터 한 번으로 그냥 시작되지 않게)
      const back = async (text, go, backLabel = '돌아가서 수정') => { try { await askRisky(text, '무시하고 계속 진행', backLabel); return true; } catch (e) { if (e instanceof Cancel) { go[1](); } throw e; } };
      if (!r.fcfs && sum !== n) await back(ReviewText.fitWarning(sum, n, ReviewText.fitChanges(d.programs, d.fit)), toProg, '돌아가서 정원 고치기');
      if (pastDeadline || wrongOrder) {
        await back(`적어 둔 마감 시각(${fmtShort(r.deadlineAt)})이 ${pastDeadline ? '이미 지났습니다' : '시작 시각보다 앞입니다'}\n계속하면 마감 시각을 지우고 시작합니다. 선생님이 직접 마감해야 합니다.`, toTime, '돌아가서 시각 고치기');
        await api('PUT', `${base()}/settings`, { title: r.title, year: r.year, contact: r.contact, deadlineAt: null, openAt: r.openAt, allowNoPref: r.allowNoPref });
      }
      const lines = [
        `대상 학생 ${n}명 · 프로그램 ${d.programs.length}개 · 정원 합계 ${sum}명`,
        `신청 방식: ${modeName()}`,
        `시작: ${willBook ? `${fmtShort(r.openAt)}에 자동으로` : '지금 바로'}`,
        `마감: ${pastDeadline || wrongOrder || !r.deadlineAt ? '정하지 않음 (선생님이 직접 마감)' : fmtShort(r.deadlineAt)}`,
      ];
      await ask(`${d.paused ? '접수를 다시' : '접수를'} ${willBook ? '예약' : '시작'}할까요?\n${lines.join('\n')}${d.paused ? '\n이미 낸 신청은 그대로 이어집니다.' : ''}`, willBook ? '예약' : '시작');
      await api('POST', `${base()}/open`, {}); await refresh();
    };
    const warn = blocks();
    const fit = d.programs.length && d.students.length ? ReviewText.readyFitLine(sumOf(), d.students.length, d.round.fcfs) : null;
    const li = (cls, text, more, attrs = {}) => el('li', { class: cls, ...attrs }, text, more || null);
    const fitLi = (x) => li(x.level, x.text, x.level === 'ok' ? null : el('small', { class: 'memo-where' }, '프로그램 · 정원'), { 'data-check': 'fit' });
    const head = d.openChecks.slice(0, 2);
    const { memo } = makeMemo(
      el('ul', { class: 'checks plain' }, warn.map((x) => li('no', x.text, el('button', { type: 'button', class: 'link memo-fix', onclick: x.fix[1] }, x.fix[0]))),
        head.filter((x) => !x.ok && !warn.length).map((x) => li('no', x.text)), fit && fit.level !== 'ok' ? fitLi(fit) : null),
      el('ul', { class: 'checks plain' }, head.filter((x) => x.ok).map((x) => li('ok', x.text)), fit && fit.level === 'ok' ? fitLi(fit) : null));
    return el('div', { class: 'round-start no-print' }, memo,
      d.paused ? el('div', { class: 'banner warn' }, `접수 멈춤 · 제출 ${submitted}건 보관 중 · 학생은 볼 수만 있습니다`) : null,
      booked ? el('div', { class: 'banner info' }, `시작 예약 ${fmtShort(d.round.openAt)} · 그 시각에 자동으로 열립니다`) : null,
      box,
      el('div', { class: 'start-row' }, el('button', { class: 'primary start-btn', onclick: async (ev) => {
        // 저장 뒤 화면을 다시 그리면 이 카드가 바뀌므로, 오류는 창으로 알린다(아무 반응 없이 끝나는 일이 없게)
        const b = ev.currentTarget; b.disabled = true;
        try { await start(); } catch (e) {
          if (e.status === 401) return boot();
          if (!(e instanceof Cancel)) await tell(`접수를 시작하지 못했습니다\n${e.message || '잠시 뒤 다시 눌러 주세요.'}`);
        } finally { if (b.isConnected) b.disabled = false; }
      } }, booked ? '접수 예약' : '접수 시작')));
  }

  /** 엑셀 양식으로 한 번에: 양식을 내려받아 명단·프로그램을 적고 올리면 한꺼번에 적용한다 */
  function bundleCard() {
    const box = msgBox();
    const out = el('div', {});
    const pad = (n) => String(n).padStart(2, '0');
    const template = () => {
      const t = d.round.deadlineAt ? new Date(d.round.deadlineAt) : null;
      const o = d.round.openAt ? new Date(d.round.openAt) : null;
      const sOf = new Map(d.students.map((s) => [s.id, s]));
      const pOf = new Map(d.programs.map((p) => [p.id, p.name]));
      const bytes = WorkbookForm.buildTemplate({
        anon: ['ANON', 'SCHOOL'].includes(d.round.authMode) || teacher.codeOnly,
        title: d.round.title, students: d.students, programs: d.programs, contact: d.round.contact,
        deadlineText: t ? `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}` : '',
        openText: o ? `${o.getFullYear()}-${pad(o.getMonth() + 1)}-${pad(o.getDate())} ${pad(o.getHours())}:${pad(o.getMinutes())}` : '',
        limits: d.restrictions.filter((r) => sOf.has(r.studentId) && pOf.has(r.programId)).map((r) => { const s = sOf.get(r.studentId); return { grade: s.grade, class: s.class, number: s.number, name: s.name, program: pOf.get(r.programId) }; }),
      });
      downloadBlob(`${d.round.title}_양식.xlsx`, new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    };
    const preview = (f) => {
      const line = (label, value) => el('tr', {}, el('td', { class: 'muted' }, label), el('td', {}, value));
      const body = { };
      if (f.roster) body.csv = RosterImport.toCsv(f.roster.students);
      if (f.programs) body.programs = f.programs;
      if (f.settings.contact !== undefined) body.contact = f.settings.contact;
      if (f.settings.deadlineAt !== undefined) body.deadlineAt = f.settings.deadlineAt;
      if (f.settings.openAt !== undefined) body.openAt = f.settings.openAt;
      if (f.limits && (f.limits.length || f.roster || f.programs)) body.restrictions = f.limits;
      const replacing = (f.roster && d.students.length) || (f.programs && d.programs.length);
      out.replaceChildren(...[
        f.errors.length ? el('div', { class: 'banner bad', role: 'alert' }, `고칠 곳 ${f.errors.length}개`, el('ul', {}, f.errors.slice(0, 8).map((x) => el('li', {}, x)), f.errors.length > 8 ? el('li', {}, `… 외 ${f.errors.length - 8}개`) : null)) : null,
        ...f.notes.map((n) => el('div', { class: 'banner warn' }, n)),
        f.roster && f.roster.flagged ? el('div', { class: 'banner warn' }, `전출·휴학 표시가 있는 학생 ${f.roster.flagged}명이 포함되어 있습니다.`) : null,
        el('div', { class: 'table-wrap' }, el('table', {}, el('tbody', {},
          line('학생', f.roster ? `${f.roster.students.length}명` : '바꾸지 않음'),
          line('프로그램', f.programs ? f.programs.map((p) => `${p.name} ${p.target == null ? '?' : p.target}`).join(' · ') : '바꾸지 않음'),
          f.settings.contact !== undefined ? line('문의처', f.settings.contact) : null,
          f.settings.openAt !== undefined ? line('시작 예약', fmtShort(f.settings.openAt)) : null,
          f.settings.deadlineAt !== undefined ? line('마감', fmtShort(f.settings.deadlineAt)) : null,
          body.restrictions ? line('참여 제한', `${body.restrictions.length}건`) : null))),
        el('p', {}, el('button', { class: 'primary', disabled: f.errors.length > 0, onclick: action(box, async () => {
          if (replacing) await ask('명단·프로그램을 양식 내용으로 바꿀까요?\n학년·반·번호가 같은 학생과 이름이 같은 프로그램은 그대로 둡니다(신청·학생코드 유지).\n양식에서 빠진 학생은 신청도 함께 지워집니다.', '바꾸기');
          await tellReset(await api('PUT', `${base()}/bundle`, body));
          issued = null; await refresh();
        }) }, '한 번에 적용')),
      ].filter(Boolean));
    };
    const readFile = async (f) => {
      box.replaceChildren(); out.replaceChildren();
      try { preview(WorkbookForm.readForm(await RosterImport.bufferToRows(await f.arrayBuffer()), d.students.length)); } catch (e) { box.replaceChildren(fail(e)); }
    };
    const file = el('input', { type: 'file', accept: '.xlsx', hidden: true, 'aria-label': '작성한 양식 파일', onchange: () => { if (file.files[0]) readFile(file.files[0]); file.value = ''; } });
    // 제목과 단추를 한 줄에: 위·아래 접는 칸(명부·프로그램)과 높이를 맞춘다
    const card = el('section', { class: 'card xl-card' },
      el('div', { class: 'row xl-head' }, el('h2', { class: 'grow' }, '엑셀 양식으로 한 번에 넣기'),
        el('button', { class: 'mini gray', onclick: template }, '양식 받기'),
        el('button', { class: 'mini', onclick: () => file.click() }, '작성한 양식 올리기')),
      file, box, out);
    card.addEventListener('dragover', (ev) => ev.preventDefault());
    card.addEventListener('drop', (ev) => { ev.preventDefault(); const f = ev.dataTransfer && ev.dataTransfer.files[0]; if (f) readFile(f); });
    return card;
  }

  function settingsCard() {
    const box = msgBox();
    const r = d.round;
    const contact = el('input', { type: 'text', value: r.contact, id: 'sContact', placeholder: '예: 체육부 ○○○ 선생님' });
    const deadline = el('input', { type: 'datetime-local', value: toLocalInput(r.deadlineAt), id: 'sDeadline' });
    const openAt = el('input', { type: 'datetime-local', value: toLocalInput(r.openAt), id: 'sOpen' });
    const noPref = el('input', { type: 'checkbox', checked: r.allowNoPref });
    const put = async () => {
      const next = { contact: contact.value, deadlineAt: fromLocalInput(deadline.value), openAt: fromLocalInput(openAt.value), allowNoPref: noPref.checked };
      await api('PUT', `${base()}/settings`, { title: r.title, year: r.year, ...next });
      Object.assign(d.round, next); // 「접수 시작」 창이 방금 정한 시각을 보게 한다
    };
    // 칸을 고치면 바로 저장하고, 칸에서 나오면 화면을 다시 그린다(예약 단추·머리글)
    let dirty = false;
    const auto = async () => { try { await put(); dirty = true; box.replaceChildren(el('p', { class: 'muted small' }, '저장했습니다')); } catch (e) { box.replaceChildren(fail(e)); } }; // 칸을 잠그지 않는다(고치는 중에 초점을 잃지 않게)
    for (const i of [deadline, openAt, noPref, contact]) { i.addEventListener('change', auto); i.addEventListener('blur', () => { if (dirty) { dirty = false; setTimeout(() => { if (!document.activeElement || !['sDeadline', 'sOpen', 'sContact'].includes(document.activeElement.id)) refresh(); }, 150); } }); }
    return el('details', { class: 'card flat', open: true }, el('summary', {}, `시작·마감 시각 · 문의처${r.deadlineAt ? ` · 마감 ${fmtShort(r.deadlineAt)}` : ''}`),
      el('label', { for: 'sContact' }, '문의처'), contact,
      // 시작을 예약해 두면 퇴근 뒤에도 그 시각에 자동으로 열리고, 마감 시각에 자동으로 닫힌다
      el('div', { class: 'row' },
        el('div', { class: 'grow' }, el('label', { for: 'sOpen' }, '시작 예약 · 선택'), openAt),
        el('div', { class: 'grow' }, el('label', { for: 'sDeadline' }, '마감 시각 · 선택'), deadline)),
      el('label', { class: 'inline' }, noPref, '미제출자 ‘희망 없음’ 처리 허용'),
      box,
      el('p', {}, el('button', { onclick: action(box, async () => { await put(); await refresh(); }) }, '저장')));
  }

  /** 이름 없이 학번 만들기: 반마다 끝 번호와 결번(전출 등으로 빈 번호)만 적는다. 지금 등록된 학번이 있으면 그대로 채워 보여 준다 */
  /** 학번별 코드 보기(학교 관리자): 반을 골라 번호 · 코드를 표로 본다. 이름은 이 창에 있을 때만 함께 보인다 */
  function codesDialog(students) {
    const list = students.filter((x) => x.hasCode);
    const classes = [...new Map(list.map((x) => [`${x.grade}-${x.class}`, x])).values()];
    let at = `${classes[0].grade}-${classes[0].class}`;
    const pick = el('div', { class: 'lf-group cd-pick', role: 'group', 'aria-label': '반' }), body = el('tbody', {}), head = el('tr', {});
    const draw = () => {
      pick.replaceChildren(...classes.map((x) => { const k = `${x.grade}-${x.class}`; return el('button', { type: 'button', class: 'lf' + (k === at ? ' on' : ''), onclick: () => { at = k; draw(); } }, `${x.grade}-${x.class}`); }));
      const rows = list.filter((x) => `${x.grade}-${x.class}` === at), named = rows.some((x) => schoolNames.has(sKey(x)));
      head.replaceChildren(...['번호', named ? '이름' : null, '코드'].filter(Boolean).map((h) => el('th', {}, h)));
      body.replaceChildren(...rows.map((x) => el('tr', {}, el('td', {}, String(x.number)), named ? el('td', {}, schoolNames.get(sKey(x)) || '') : null,
        el('td', { class: 'code' }, schoolCodes.get(sKey(x)) || el('span', { class: 'muted' }, '열람 안 됨')))));
    };
    const dlg = el('dialog', { class: 'confirm cd-dlg', 'aria-label': '학번별 코드' }, el('h2', {}, '학번별 코드'), pick,
      el('div', { class: 'table-wrap' }, el('table', { class: 'cd' }, el('thead', {}, head), body)),
      el('div', { class: 'row' }, el('span', { class: 'grow' }), el('button', { type: 'button', onclick: () => dlg.close() }, '닫기')));
    draw();
    dlg.addEventListener('close', () => dlg.remove()); document.body.append(dlg); dlg.showModal();
  }
  function numbersDialog(current, done) {
    const rows = [];
    const by = new Map();
    for (const k of current) { const [g, cl, n] = k.split('-').map(Number); const id = `${g}-${cl}`; if (!by.has(id)) by.set(id, { g, cl, ns: new Set() }); by.get(id).ns.add(n); }
    for (const x of [...by.values()].sort((a, b) => a.g - b.g || a.cl - b.cl)) { const last = Math.max(...x.ns); rows.push({ g: x.g, cl: x.cl, last, gaps: Array.from({ length: last }, (_, i) => i + 1).filter((n) => !x.ns.has(n)).join(', ') }); }
    const num = (v, label, w) => { const i = el('input', { type: 'number', inputmode: 'numeric', min: '1', 'aria-label': label, value: v == null ? '' : String(v) }); i.classList.add(w); return i; };
    const body = el('tbody', {}), sum = el('span', { class: 'nd-sum' }), err = el('div', {});
    const read = () => {
      const out = [], bad = [];
      for (const tr of body.querySelectorAll('tr')) {
        const [g, cl, last] = [...tr.querySelectorAll('input[type=number]')].map((i) => Number(i.value)), gapText = tr.querySelector('input[type=text]').value;
        if (!g && !cl && !last) continue;
        if (!(g >= 1 && g <= 6) || !(cl >= 1 && cl <= 99) || !(last >= 1 && last <= 99)) { bad.push(`${g || '?'}학년 ${cl || '?'}반: 학년 · 반 · 끝 번호를 확인해 주세요`); continue; }
        const gaps = new Set(gapText.split(/[^0-9]+/).filter(Boolean).map(Number));
        if ([...gaps].some((n) => n < 1 || n > last)) bad.push(`${g}학년 ${cl}반: 결번은 1~${last} 안의 번호여야 합니다`);
        if (out.some((s) => s.grade === g && s.class === cl)) { bad.push(`${g}학년 ${cl}반이 두 번 적혀 있습니다`); continue; }
        for (let n = 1; n <= last; n++) if (!gaps.has(n)) out.push({ grade: g, class: cl, number: n, name: '' });
      }
      return { out, bad };
    };
    const tally = () => { const { out, bad } = read(); const cls = new Set(out.map((s) => `${s.grade}-${s.class}`)).size; sum.textContent = out.length ? `${cls}개 반 · ${out.length}명` : ''; err.replaceChildren(...(bad.length ? [el('div', { class: 'banner bad', role: 'alert' }, bad.slice(0, 4).join(' / '))] : [])); return { out, bad }; };
    const add = (r = {}) => { const tr = el('tr', {}, el('td', {}, num(r.g, '학년', 'nd-s')), el('td', {}, num(r.cl, '반', 'nd-s')), el('td', {}, num(r.last, '끝 번호', 'nd-s')),
      el('td', {}, el('input', { type: 'text', inputmode: 'numeric', 'aria-label': '결번', placeholder: '없으면 비움', value: r.gaps || '' })),
      el('td', {}, el('button', { type: 'button', class: 'row-del', 'aria-label': '이 반 빼기', onclick: () => { tr.remove(); tally(); } }, '×'))); body.append(tr); };
    const fg = num(rows.length ? null : 1, '학년', 'nd-s'), fc = num(null, '반 수', 'nd-s'), fl = num(null, '끝 번호', 'nd-s');
    const fill = el('button', { type: 'button', class: 'mini gray', id: 'ndFill', onclick: () => { const g = Number(fg.value), n = Number(fc.value), last = Number(fl.value); if (!(g >= 1) || !(n >= 1 && n <= 30) || !(last >= 1)) return; for (const tr of [...body.querySelectorAll('tr')]) if (Number(tr.querySelector('input').value) === g || !tr.querySelector('input').value) tr.remove(); for (let i = 1; i <= n; i++) add({ g, cl: i, last }); tally(); } }, '채우기');
    const ok = el('button', { type: 'button', class: 'primary', id: 'ndOk', onclick: () => { const { out, bad } = tally(); if (bad.length || !out.length) return; dlg.close(); done(out); } }, '다음');
    const dlg = el('dialog', { class: 'confirm nd-dlg', 'aria-label': '반별 번호로 만들기' }, el('h2', {}, '반별 번호로 학번 만들기'),
      el('div', { class: 'row nd-fill' }, fg, el('span', {}, '학년'), fc, el('span', {}, '개 반 · 끝 번호'), fl, fill),
      el('div', { class: 'table-wrap' }, el('table', { class: 'nd' }, el('thead', {}, el('tr', {}, ['학년', '반', '끝 번호', '결번', ''].map((h) => el('th', {}, h)))), body)),
      el('div', { class: 'row' }, el('button', { type: 'button', class: 'mini gray', id: 'ndAdd', 'aria-label': '반 추가', onclick: () => { add(); } }, '+'), sum, el('span', { class: 'grow' })),
      err,
      el('div', { class: 'row' }, el('span', { class: 'grow' }), el('button', { type: 'button', class: 'link', onclick: () => dlg.close() }, '취소'), ok));
    if (rows.length) for (const r of rows) add(r); else add({ g: 1, cl: 1 });
    body.addEventListener('input', tally); tally();
    dlg.addEventListener('close', () => dlg.remove()); document.body.append(dlg); dlg.showModal();
  }
  function rosterCard(custom) {
    const box = msgBox();
    const count = custom ? custom.count : d.students.length;
    const saveRoster = custom ? custom.save : (csv) => api('PUT', `${base()}/roster`, { csv });
    const out = el('div', {}); // 읽은 결과 미리보기
    const area = el('textarea', { placeholder: '엑셀에서 복사한 명부 붙여넣기', 'aria-label': '명부 붙여넣기', hidden: true });
    // 어떤 표기든 읽어 "학년, 반, 번호, 이름"으로 맞춘 뒤, 등록 전에 먼저 보여 준다(짐작이 틀릴 수 있으므로).
    const show = (rows, opts = {}) => {
      const r = opts.ready || RosterImport.normalizeRoster(rows, opts);
      // 파일에 학년(반)이 아예 없으면 한 번 물어 채운다
      const askGrade = el('input', { type: 'number', inputmode: 'numeric', placeholder: '학년', 'aria-label': '학년', value: opts.defaultGrade || '' });
      const askClass = el('input', { type: 'number', inputmode: 'numeric', placeholder: '반', 'aria-label': '반', value: opts.defaultClass || '' });
      const needAsk = r.need.grade > 0 || r.need.class > 0 || opts.defaultGrade || opts.defaultClass;
      const askRow = needAsk ? el('div', { class: 'banner warn' },
        r.need.grade > 0 || r.need.class > 0 ? `파일에 ${[r.need.grade > 0 && '학년', r.need.class > 0 && '반'].filter(Boolean).join('·')}이 없습니다. 입력해 주세요.` : '입력한 학년·반을 적용했습니다.',
        el('div', { class: 'row' }, r.need.grade > 0 || opts.defaultGrade ? el('div', { class: 'grow' }, askGrade) : null, r.need.class > 0 || opts.defaultClass ? el('div', { class: 'grow' }, askClass) : null,
          el('button', { class: 'gray', onclick: () => show(rows, { defaultGrade: Number(askGrade.value) || null, defaultClass: Number(askClass.value) || null }) }, '적용'))) : null;
      const onlyNeed = needAsk && (r.need.grade > 0 || r.need.class > 0);
      const byClass = new Map();
      for (const s of r.students) byClass.set(`${s.grade}-${s.class}`, (byClass.get(`${s.grade}-${s.class}`) || 0) + 1);
      const head = r.students.slice(0, 5);
      upBtn.classList.remove('primary'); // 읽은 뒤에는 아래 「등록」 하나만 주 단추
      out.replaceChildren(...[
        askRow,
        r.flagged ? el('div', { class: 'banner warn' }, `전출·휴학 표시가 있는 학생 ${r.flagged}명이 포함되어 있습니다.`) : null,
        r.sequential ? el('div', { class: 'banner warn' }, `번호 칸이 없어 ${r.sequential}명은 위에서부터 순서대로 번호를 매겼습니다.`) : null,
        r.errors.length && !onlyNeed ? el('div', { class: 'banner bad', role: 'alert' }, `읽지 못한 줄 ${r.errors.length}개`, el('ul', {}, r.errors.slice(0, 8).map((x) => el('li', {}, x)), r.errors.length > 8 ? el('li', {}, `… 외 ${r.errors.length - 8}개`) : null)) : null,
        r.students.length ? el('div', { class: 'banner ok roster-read' }, el('b', {}, (() => {
          const g = new Map();
          for (const k of byClass.keys()) { const gr = k.split('-')[0]; g.set(gr, (g.get(gr) || 0) + 1); }
          return [...g].map(([gr, n]) => `${gr}학년 ${n}개 반`).join(' · ') + ` · 총 ${r.students.length}명 — 맞나요?`;
        })()), el('span', { class: 'small' }, [...byClass].map(([k, n]) => `${k}반 ${n}명`).join(', '))) : null,
        r.students.length ? el('div', { class: 'table-wrap' }, el('table', {}, el('thead', {}, el('tr', {}, ['학년', '반', '번호', '이름'].map((h) => el('th', {}, h)))),
          el('tbody', {}, head.map((s) => el('tr', {}, el('td', {}, s.grade), el('td', {}, s.class), el('td', {}, s.number), el('td', {}, s.name))),
            r.students.length > head.length ? el('tr', {}, el('td', { colspan: '4', class: 'muted' }, `… 외 ${r.students.length - head.length}명`)) : null))) : null,
        ...(() => {
          if (!r.students.length) return [];
          const cancel = el('button', { class: 'gray', onclick: () => { out.replaceChildren(); box.replaceChildren(); } }, '취소');
          const save = (label, cls) => el('button', { class: cls, disabled: r.errors.length > 0, onclick: action(box, async () => {
            const auto = custom && custom.afterSave;
            if (count) await ask(custom && custom.school
              ? `명단을 새 파일에 맞출까요?\n이미 있는 학생의 신청코드·제출한 지망·배정 결과는 그대로 둡니다.${auto ? '\n새로 들어온 학생만 코드를 발급합니다.' : ''}\n파일에서 빠진 학생은 학교 명단에서 빠지고, 그 학생의 코드는 더 쓸 수 없습니다(이미 만든 모집의 명부와 결과는 그대로).`
              : '명부를 새 명부로 바꿀까요?\n학년·반·번호가 같은 학생은 그대로 둡니다(신청·학생코드 유지).\n새 명부에서 빠진 학생은 신청도 함께 지워집니다.', '바꾸기');
            const res = await saveRoster(RosterImport.toCsv(r.students));
            if (!auto) await tellReset(res);
            const made = auto ? await auto() : 0;
            issued = null;
            if (custom && custom.done) await custom.done(); else await refresh();
            if (made && custom && custom.afterIssued) await custom.afterIssued(made);
            if (custom && custom.school) notice(auto ? `학번 ${r.students.length}명 · 새 코드 ${made}명 발급 · 아래에서 쪽지를 인쇄하고 대조표를 받아 두세요` : count ? `명단을 바꿨습니다 · ${r.students.length}명` : `${teacher.codeOnly ? '학번' : '명단'} ${r.students.length}명을 등록했습니다 · 다음은 코드 발급입니다`);
          }) }, label);
          // 학교 명단: 지금 등록된 명단과 견준다(같으면 바꿀 것이 없고, 이름만 이 창에 잇는다)
          const cur = custom && custom.current;
          if (!cur || !count) return [tip(custom && custom.school && teacher.codeOnly ? custom.afterSave ? '누르면 학번만 서버에 등록하고 학생마다 신청코드를 바로 발급합니다. 이름은 이 컴퓨터에만 남습니다.' : '「등록」을 누르면 학번만 서버에 저장됩니다. 이름은 이 컴퓨터에만 남습니다.' : null), el('div', { class: 'row' }, save(count ? '명부 바꾸기' : custom && custom.afterSave ? `이 ${r.students.length}명 등록 · 코드 발급` : `이 ${r.students.length}명 등록`, 'primary grow'), cancel)];
          const keys = new Set(r.students.map(sKey));
          const added = [...keys].filter((k) => !cur.has(k)).length, removed = [...cur].filter((k) => !keys.has(k)).length;
          const named = r.students.filter((x) => x.name).length;
          if (!added && !removed) return [
            el('div', { class: 'banner info' }, `이미 등록된 ${teacher.codeOnly ? '학번' : '명단'} ${count}명과 같습니다 · 서버에서 바꿀 것이 없습니다`),
            el('div', { class: 'row' }, custom.keepNames && named ? el('button', { class: 'primary grow', onclick: action(box, async () => { custom.keepNames(r.students); out.replaceChildren(); const slips = custom.afterSame ? await custom.afterSame() : 0; await custom.done(); if (slips && bookSaved === false && custom.afterIssued && schoolIssued && schoolIssued.some((c) => c.fresh)) await custom.afterIssued(slips); notice(`이름 ${named}명을 이 창에 연결했습니다(서버로 보내지 않습니다)${slips ? ` · 아래에서 쪽지 ${slips}명을 바로 인쇄할 수 있습니다` : ''}`); }) }, `이름 ${named}명을 이 창에 연결`) : null, cancel)];
          return [el('div', { class: 'banner warn' }, `지금 명단과 다릅니다 · 새로 들어오는 학생 ${added}명 · 빠지는 학생 ${removed}명${removed ? '(학교 명단에서 빠지고 그 학생의 코드는 더 쓸 수 없습니다 · 이미 만든 모집의 결과는 그대로)' : ''}`),
            el('div', { class: 'row' }, save(custom.afterSave && added ? `명단 맞추기 · 새 학생 ${added}명 코드 발급` : '명단 맞추기', 'primary grow'), cancel)];
        })(),
      ].filter(Boolean));
    };
    const readFile = async (f) => {
      box.replaceChildren(); out.replaceChildren();
      try {
        const rows = await RosterImport.bufferToRows(await f.arrayBuffer());
        const m = custom && custom.school ? WorkbookForm.readSchoolCodeSheet(rows) : { match: false };
        if (!m.match) return show(rows);
        if (!m.students.length) throw new Error('[코드 대조표] 시트에 학년·반·번호가 없습니다. 학생을 적은 뒤 다시 올려 주세요.');
        if (custom.onMatch) custom.onMatch(m);
        show(rows, { ready: { students: m.students, errors: [], need: { grade: 0, class: 0 }, flagged: 0, sequential: 0 } });
      } catch (e) { box.replaceChildren(fail(e)); }
    };
    const file = el('input', { type: 'file', accept: '.xlsx,.csv,.tsv,.txt', hidden: true, 'aria-label': '명부 파일', onchange: () => { if (file.files[0]) readFile(file.files[0]); file.value = ''; } });
    let wait = null;
    area.addEventListener('input', () => {
      clearTimeout(wait);
      wait = setTimeout(() => { box.replaceChildren(); if (area.value.trim()) show(RosterImport.textToRows(area.value)); else out.replaceChildren(); }, 300);
    });
    const upBtn = el('button', { class: custom && custom.school ? (count ? 'grow' : 'primary grow') : 'gray', onclick: () => file.click() }, count ? '파일 다시 올리기' : '파일 올리기');
    const card = el('section', { class: 'card' }, el('h2', {}, custom && custom.title ? custom.title : `${custom ? '②' : '①'} 명부 · ${count}명`),
      el('div', { class: 'row' },
        custom && custom.school ? null : el('button', { class: 'primary grow', onclick: () => pickFromSchool((rows) => { box.replaceChildren(); show(rows); }).catch((e) => box.replaceChildren(fail(e))) }, '학교 명단에서 고르기'),
        upBtn,
        el('button', { class: 'gray', onclick: () => { area.hidden = !area.hidden; if (!area.hidden) area.focus(); } }, '붙여넣기'),
        custom && custom.school && teacher.codeOnly ? el('button', { class: 'gray', id: 'byClassBtn', type: 'button', title: '이름 없이 반마다 끝 번호와 결번만 적어 학번을 만듭니다', onclick: () => numbersDialog(custom.current || new Set(), (students) => { box.replaceChildren(); show(null, { ready: { students, errors: [], need: { grade: 0, class: 0 }, flagged: 0, sequential: 0 } }); out.scrollIntoView({ block: 'center' }); }) }, '반별 번호로 만들기') : null,
        custom && custom.school ? el('button', { class: 'gray', onclick: () => downloadBlob('찜콩_학생_대조표.xlsx', new Blob([WorkbookForm.buildSchoolCodeSheet({ title: teacher.schoolName })], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })) }, '대조표 양식 받기') : null,
        custom && custom.school ? null : el('button', { class: 'link', onclick: () => download('명부_예시.csv', String.fromCharCode(0xfeff) + SAMPLE) }, '예시')),
      file, area,
      box, out,
      // 올린 명부 보기: 반마다 눌러 펼친다
      !custom && d.students.length ? el('div', { class: 'roster-now' }, tip('등록된 명부 · 반을 누르면 펼쳐집니다'), rosterList()) : null);
    // 파일을 카드 위로 끌어다 놓아도 된다
    card.addEventListener('dragover', (ev) => ev.preventDefault());
    card.addEventListener('drop', (ev) => { ev.preventDefault(); const f = ev.dataTransfer && ev.dataTransfer.files[0]; if (f) readFile(f); });
    return card;
  }

  /** 프로그램 표에서 고치고 아직 저장하지 않은 내용(모집마다). 탭을 옮겨 다시 그려도 남고, 「접수 시작」이 먼저 저장한다 */
  let progDraft = null; // { roundId, rows, failed }
  const draftOf = () => (progDraft && d && progDraft.roundId === d.round.id && d.round.status === 'PREP' ? progDraft : null);
  const saveProgDraft = async () => {
    const dr = draftOf();
    if (!dr) return null;
    try {
      const res = await api('PUT', `${base()}/programs`, { programs: dr.rows.map((p) => ({ id: p.id, name: p.name, description: p.description, place: p.place, target: p.target, maxCapacity: p.maxCapacity })) });
      progDraft = null;
      return res;
    } catch (e) { dr.failed = true; throw e; }
  };
  window.addEventListener('beforeunload', (ev) => { if (progDraft) ev.preventDefault(); });

  /** 「균등 분배」를 누르기 직전의 숫자(모집마다). 잘못 눌렀을 때 「되돌리기」로 돌려놓는다. 저장한 뒤에도 남는다 */
  let balanceUndo = null; // { roundId, items: [{ name, target }] }

  function programsCard() {
    const box = msgBox();
    const editable = d.round.status === 'PREP';
    let rows = draftOf() ? draftOf().rows : d.programs.map((p) => ({ ...p }));
    const state = el('span', { class: 'save-state', role: 'status' });
    const showState = (k) => { state.className = 'save-state ' + k; state.textContent = { saved: '저장됨', dirty: '저장하지 않은 변경 있음', saving: '저장 중…', failed: '저장 실패 · 다시 눌러 주세요' }[k]; };
    const touch = () => { if (!editable) return; progDraft = { roundId: d.round.id, rows, failed: false }; showState('dirty'); };
    showState(draftOf() ? (draftOf().failed ? 'failed' : 'dirty') : 'saved');
    const body = el('tbody', {});
    const sumLine = el('div', {});
    const capName = d.round.fcfs ? '정원' : '배정 인원'; // 선착순: 받을 수 있는 자리 수 · 추첨: 이 프로그램에 배정할 학생 수
    const draw = () => {
      body.replaceChildren(...rows.map((p, i) => {
        const inp = (key, type, ph, label) => el('input', { type, inputmode: type === 'number' ? 'numeric' : null, value: p[key] == null ? '' : String(p[key]), placeholder: ph, 'aria-label': label || ph,
          oninput: (ev) => { p[key] = type === 'number' ? intOrNull(ev.target.value) : ev.target.value; touch(); drawSum(); pushPreview(rows); } });
        return el('tr', {}, el('td', {}, inp('name', 'text', '이름')), el('td', {}, inp('description', 'text', '설명')), el('td', {}, inp('place', 'text', '장소·준비물')),
          el('td', { 'data-label': capName }, inp('target', 'number', d.round.fcfs ? '정원' : '인원', capName)), el('td', { 'data-label': '최대 정원', hidden: d.round.fcfs }, inp('maxCapacity', 'number', '없음', '최대 정원')),
          el('td', {}, el('button', { class: 'del-x', 'aria-label': '삭제', onclick: () => { rows.splice(i, 1); touch(); draw(); } }, '삭제')));
      }));
      drawSum();
      pushPreview(rows);
    };
    const drawSum = () => {
      const sum = rows.reduce((a, p) => a + (Number.isInteger(p.target) ? p.target : 0), 0);
      sumLine.className = 'prog-sum ' + ((d.round.fcfs ? sum >= d.students.length : sum === d.students.length) && rows.length ? 'ok' : 'warn');
      sumLine.textContent = d.round.fcfs ? `정원 합계 ${sum} / 학생 ${d.students.length}` : `배정 인원 합계 ${sum} / 학생 ${d.students.length}`;
    };
    const balance = () => {
      // 명부 수 기준 균등 초안: 한 명씩 가장 적은 프로그램에 더한다(최대 인원 이하).
      const t = rows.map(() => 0);
      for (let left = d.students.length; left > 0; left--) {
        let best = -1;
        rows.forEach((p, i) => { if ((p.maxCapacity == null || t[i] < p.maxCapacity) && (best === -1 || t[i] < t[best])) best = i; });
        if (best === -1) return box.replaceChildren(fail({ message: '최대 인원의 합이 학생 수보다 적습니다.' }));
        t[best]++;
      }
      if (t.some((v) => v < 1)) return box.replaceChildren(fail({ message: '학생 수가 프로그램 수보다 적습니다.' }));
      if (rows.every((p, i) => p.target === t[i])) return box.replaceChildren(); // 이미 고르게 나뉘어 있으면 그대로
      balanceUndo = { roundId: d.round.id, items: rows.map((p) => ({ name: p.name, target: p.target })) };
      rows.forEach((p, i) => { p.target = t[i]; });
      box.replaceChildren();
      touch();
      draw();
      showUndo();
    };
    // 되돌리기: 줄 순서와 이름이 그대로인 프로그램만 예전 숫자로(그 사이 지우거나 이름을 바꾼 줄은 건드리지 않는다)
    const undoBtn = el('button', { class: 'mini gray undo-balance', onclick: () => {
      const u = balanceUndo;
      if (!u || u.roundId !== d.round.id) return;
      rows.forEach((p, i) => { if (u.items[i] && u.items[i].name === p.name) p.target = u.items[i].target; });
      balanceUndo = null;
      box.replaceChildren();
      touch();
      draw();
      showUndo();
    } }, '되돌리기');
    const showUndo = () => {
      const u = editable && balanceUndo && balanceUndo.roundId === d.round.id ? balanceUndo : null;
      undoBtn.hidden = !u;
      undoBtn.title = u ? '균등 분배 전: ' + u.items.map((x) => (x.name || '이름 없음') + ' ' + (x.target == null ? '-' : x.target)).join(' · ') : '';
    };
    showUndo();
    draw();
    return el('section', { class: 'card' }, el('h2', {}, `② 프로그램 · ${d.programs.length}개`),
      tip(d.round.fcfs ? '정원은 먼저 신청한 순서로 받을 자리 수입니다. 차면 그 프로그램은 마감됩니다.' : '배정 인원은 이 프로그램에 배정할 학생 수이고, 최대 정원은 합계가 학생 수보다 적을 때 늘려 받을 수 있는 상한입니다(비우면 늘리지 않음).'),
      el('div', { class: 'table-wrap' }, el('table', { class: 'edit prog-edit' }, el('thead', {}, el('tr', {}, ['이름', '설명', '장소·준비물', capName, '최대 정원', ''].map((h) => el('th', { hidden: h === '최대 정원' && d.round.fcfs }, h)))), body)),
      el('div', { class: 'row prog-tools' },
        el('button', { class: 'mini gray', onclick: () => { rows.push({ name: '', description: '', place: '', target: null, maxCapacity: null }); touch(); draw(); } }, '+ 추가'),
        el('button', { class: 'mini gray', onclick: balance, disabled: !d.students.length }, '균등 분배'), undoBtn, sumLine),
      box,
      el('p', { class: 'row save-row' }, el('button', { onclick: action(box, async () => {
        if (!draftOf()) touch(); // 고친 것이 없어도 누르면 지금 표 그대로 저장한다
        showState('saving');
        let res;
        try { res = await saveProgDraft(); } catch (e) { showState('failed'); throw e; }
        await tellReset(res);
        await refresh();
      }) }, '저장'), state));
  }

  function restrictionsCard() {
    const box = msgBox();
    let pairs = d.restrictions.map((p) => ({ ...p }));
    const sSel = el('select', { 'aria-label': '학생' }, el('option', { value: '' }, '학생'), d.students.map((s) => el('option', { value: String(s.id) }, sName(s))));
    const pSel = el('select', { 'aria-label': '참여 불가 프로그램' }, el('option', { value: '' }, '참여 불가 프로그램'), d.programs.map((p) => el('option', { value: String(p.id) }, p.name)));
    const list = el('div', {});
    const draw = () => list.replaceChildren(...pairs.map((p, i) => {
      const s = d.students.find((x) => x.id === p.studentId), g = d.programs.find((x) => x.id === p.programId);
      return el('div', { class: 'row prog' }, el('span', { class: 'grow' }, `${s ? sName(s) : '?'} ✕ ${g ? g.name : '?'}`), el('button', { class: 'mini gray', onclick: () => { pairs.splice(i, 1); draw(); } }, '빼기'));
    }));
    draw();
    return el('details', { class: 'card flat', open: true }, el('summary', {}, `참여 제한 · ${pairs.length}건`),
      el('div', { class: 'row' }, el('div', { class: 'grow' }, sSel), el('div', { class: 'grow' }, pSel),
        el('button', { class: 'gray', onclick: () => { const a = Number(sSel.value), b = Number(pSel.value); if (a && b && !pairs.some((x) => x.studentId === a && x.programId === b)) { pairs.push({ studentId: a, programId: b }); draw(); } } }, '추가')),
      list, box,
      el('p', {}, el('button', { onclick: action(box, async () => { await tellReset(await api('PUT', `${base()}/restrictions`, { pairs })); await refresh(); }) }, '저장')));
  }

  /** 학생 안내문: 학생이 입장하기 전에 팝업으로 본다. 마감 시각·입장 방법은 자동으로 함께 나온다. */
  function noticeCard() {
    const box = msgBox();
    const area = el('textarea', { class: 'prose', maxlength: '600', 'aria-label': '학생 안내문', placeholder: '예) 신청 기간: 11월 20일(목) 3교시 ~ 21일(금) 16시\n1지망은 꼭 고르고, 친구와 상의해도 됩니다.' });
    area.value = d.round.notice;
    return el('details', { class: 'card flat', open: true }, el('summary', {}, '학생 안내 팝업'),
      area, box,
      el('p', {}, el('button', { onclick: action(box, async () => { await api('PUT', `${base()}/notice`, { notice: area.value }); await refresh(); }) }, '저장')));
  }

  // ───────── 입장 방법 ─────────
  /** 학생이 어떻게 들어올지 모집마다 고른다. 편한 방법일수록 대리 신청을 막는 힘은 약하다. */
  function authCard() {
    const box = msgBox();
    const r = d.round;
    const MODES = [
      ['PIN', '학번 + 이름 + 입장 번호', '칠판에 4자리 번호 하나만 적어 주면 됩니다'],
      ['NAME', '학번 + 이름', '안내할 것이 없습니다. 대리 신청을 막기 어렵습니다'],
      ['CODE', '개인 신청코드', '학생마다 쪽지를 나눠 줍니다. 가장 엄격합니다'],
      ...(d.round.groupKey ? [] : [['ANON', '코드만 · 이름 없는 명단', '서버에 이름·학번을 두지 않습니다. 번호와 코드만 만들고, 누구의 번호인지는 선생님만 따로 적어 둡니다']]),
      ...(r.solo ? [['OPEN', '누구나 체험', '명단 없이, 들어오는 사람이 학번·이름을 정해 들어옵니다. 자리 수만큼 차면 마감. 연수·시연용']] : []),
    ];
    if (teacher.codeOnly) MODES.splice(0, MODES.length, ...MODES.filter((m) => m[0] === 'ANON')); // 이름 저장 잠금: 코드만
    if (r.authMode === 'SCHOOL') MODES.unshift(['SCHOOL', '학교 코드 · 학번 + 코드', '학교 설정에서 한 번 발급한 코드를 모집마다 그대로 씁니다. 대상 학생은 「명부」에서 고릅니다']);
    const save = (extra) => action(box, async () => {
      const mode = (card.querySelector('input[name=authMode]:checked') || {}).value;
      if (mode === 'ANON') {
        const n = Number(count.value);
        const named = d.students.filter((s) => !(s.grade === 0 && s.class === 0)).length;
        if (named) await askRisky(`지금 명단의 ${named}명(이름·학번)은 서버에서 지워지고, 번호 1~${n}번만 남습니다.\n계속할까요?`);
        else if (r.authMode === 'ANON' && n < d.students.length) await askRisky(`${n + 1}번부터 ${d.students.length}번까지는 지워집니다(나눠 준 코드도 쓸 수 없게 됩니다).\n계속할까요?`);
        anonNames = null;
      } else if (r.authMode === 'ANON' && d.students.length) await askRisky('번호만 있는 명단은 지워집니다. 바꾼 뒤 명부를 새로 올려 주세요.\n계속할까요?');
      await api('PUT', `${base()}/auth`, { authMode: mode, deviceLock: lock.checked, ...(mode === 'ANON' ? { count: Number(count.value) } : {}), ...extra });
      await refresh();
    });
    const lock = el('input', { type: 'checkbox', checked: r.deviceLock });
    const count = el('input', { type: 'number', id: 'anonCount', min: '1', max: '1000', inputmode: 'numeric', value: r.authMode === 'ANON' && d.students.length ? d.students.length : '' });
    const countRow = el('div', { class: 'anon-count', hidden: r.authMode !== 'ANON' }, el('label', { for: 'anonCount' }, '인원 (번호를 몇 번까지 만들까요? 전입에 대비해 몇 명 넉넉히)'), count);
    const card = el('section', { class: 'card', onchange: () => { countRow.hidden = (card.querySelector('input[name=authMode]:checked') || {}).value !== 'ANON'; } }, el('h2', {}, `③ 입장 방법 · ${{ CODE: '개인 신청코드', NAME: '학번+이름', PIN: '학번+이름+입장 번호', OPEN: '누구나 체험', ANON: '코드만', SCHOOL: '학교 코드' }[d.round.authMode]}`),
      MODES.map(([value, label, hint]) => el('label', { class: 'choice' },
        el('input', { type: 'radio', name: 'authMode', value, checked: r.authMode === value }),
        el('span', {}, el('b', {}, label), el('span', { class: 'muted' }, hint)))),
      countRow,
      r.authMode === 'OPEN' ? (() => {
        const cm = el('input', { type: 'checkbox', checked: r.classroom });
        cm.onchange = action(box, async () => { const on = cm.checked; try { await api('PUT', `${base()}/classroom`, { on }); } catch (e) { cm.checked = !on; throw e; } notice(on ? '교실 모드: 같은 와이파이에서 500명까지 들어올 수 있습니다' : '교실 모드를 껐습니다 · 같은 와이파이에서 15명까지'); await refresh(); });
        return el('label', { class: 'choice' }, cm, el('span', {}, el('b', {}, '교실 모드 (연수·강당 시연)'),
          el('span', { class: 'muted' }, r.classroom ? '켜짐 · 같은 와이파이(공유기)에서 500명까지 스스로 들어옵니다. 시연이 끝나면 꺼 주세요.' : '꺼짐 · 같은 와이파이에서 15명까지 들어옵니다. 강당처럼 한 공유기에 많이 모이면 켜세요.')));
      })() : null,
      el('label', { class: 'choice' }, lock, el('span', {}, el('b', {}, '첫 접속 기기 고정'), el('span', { class: 'muted' }, '처음 들어온 기기만 계속 쓸 수 있습니다. 다른 기기는 막고 알려 줍니다'))),
      r.authMode === 'PIN' && r.entryPin ? el('div', { class: 'pin' }, el('span', { class: 'muted' }, '입장 번호'), el('b', {}, r.entryPin), el('button', { class: 'mini gray', onclick: save({ newPin: true }) }, '번호 바꾸기')) : null,
      box,
      el('p', {}, el('button', { onclick: save({}) }, '저장')));
    return card;
  }

  // ───────── 코드만 쓰는 모집: 이름은 이 컴퓨터 안에서만 ─────────
  let anonNames = null; // { roundId, map: 번호 → 이름 }. 서버로 보내지 않고, 창을 닫으면 사라진다
  function applyAnonNames() {
    if (d && d.round.authMode !== 'ANON' && (teacher.codeOnly || d.round.authMode === 'SCHOOL')) { for (const x of d.students) x.name = ''; return; } // 이름은 화면에 띄우지 않는다(엑셀 대조표에서만 맞춘다)
    if (!d || d.round.authMode !== 'ANON') return;
    const map = anonNames && anonNames.roundId === d.round.id ? anonNames.map : null;
    for (const s of d.students) s.name = (map && map.get(s.number)) || '';
  }
  function anonRosterCard() {
    return el('section', { class: 'card' }, el('h2', {}, `① 명부 · 번호 ${d.students.length}개`),
      el('p', {}, '이 모집은 서버에 이름·학년·반을 두지 않습니다. 인원은 「입장」에서 정합니다.'),
      el('ol', { class: 'plain-steps' },
        el('li', {}, '「입장」에서 코드를 발급하고 「코드 대조표(엑셀)」를 내려받습니다.'),
        el('li', {}, '대조표의 학번·이름 칸에 번호마다 학생을 적어 선생님 컴퓨터에만 둡니다. 찜콩에는 올리지 않습니다.'),
        el('li', {}, '학생에게는 코드 쪽지만 나눠 줍니다.'),
        el('li', {}, '배정 뒤 결과 화면의 「결과 엑셀」을 내려받아 대조표의 [결과 붙여넣기] 시트에 붙이면, 이름 옆에 배정 프로그램이 채워집니다.')));
  }
  /** 결과 화면: 교사가 가진 "번호, 이름"을 붙여 넣으면 이 브라우저 안에서만 이름을 맞춰 보여 준다(서버로 보내지 않는다) */
  function anonMatchCard() {
    const box = msgBox();
    const have = anonNames && anonNames.roundId === d.round.id ? anonNames.map.size : 0;
    const area = el('textarea', { rows: '5', placeholder: '코드 대조표에서 번호·신청코드·학번·이름 칸을 복사해 붙여넣기\n예)\n1\tVJVD-KPWM\t10101\t김하늘\n2\t3U3H-R3YX\t10102\t이바다', 'aria-label': '번호와 이름 붙여넣기', autocomplete: 'off', spellcheck: 'false' });
    const pName = (id) => (d.programs.find((p) => p.id === id) || {}).name || '';
    const read = () => {
      const map = new Map(); let bad = 0;
      for (const line of area.value.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const cells = line.split(/\t|,/).map((c) => c.trim().replace(/^"|"$/g, ''));
        const n = Number(String(cells[0]).replace(/번$/, ''));
        const name = cells.slice(1, 4).filter((c) => c && !/^[A-Z0-9]{4}-?[A-Z0-9]{4}$/i.test(c)).join(' '); // 신청코드 칸은 건너뛰고 학번·이름을 잇는다
        if (!Number.isInteger(n) || n < 1 || !name) { if (Number.isNaN(n)) continue; bad++; continue; }
        map.set(n, name.slice(0, 40));
      }
      return { map, bad };
    };
    const resultXlsx = () => downloadBlob(`${d.round.title}_결과(대조표에_붙이기).xlsx`, new Blob([WorkbookForm.buildResultSheet({ rows: d.students.map((s) => ({ number: s.number, program: s.result ? pName(s.result.programId) : '' })) })], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    return el('section', { class: 'card no-print' }, el('h2', {}, `이름과 합치기 · ${have ? `${have}명 맞춤` : '이 컴퓨터에서만'}`),
      el('ol', { class: 'plain-steps' },
        el('li', {}, '「결과 엑셀」을 내려받습니다(번호, 배정 프로그램).'),
        el('li', {}, '그 표 전체를 복사해, 가지고 있는 코드 대조표의 [결과 붙여넣기] 시트 A1 칸에 붙입니다.'),
        el('li', {}, '[코드 대조표] 시트의 이름 옆 「배정 프로그램」 칸이 채워집니다.')),
      el('p', {}, el('button', { class: 'primary', onclick: resultXlsx }, '결과 엑셀')),
      el('p', { class: 'muted' }, '이 화면에서 이름을 보고 싶으면 아래에 대조표 내용을 붙여 넣으세요. 서버로 보내지 않고, 이 창을 닫거나 새로 고치면 사라집니다.'),
      area, box,
      el('div', { class: 'row' },
        el('button', { onclick: action(box, async () => {
          const { map, bad } = read();
          if (!map.size) throw new Error('번호와 이름을 찾지 못했습니다. 첫 칸에 번호, 다음 칸에 이름이 오도록 붙여 넣어 주세요.');
          const unknown = [...map.keys()].filter((n) => !d.students.some((s) => s.number === n)).length;
          anonNames = { roundId: d.round.id, map };
          applyAnonNames(); renderRound();
          if (bad || unknown) tell(`${map.size}명을 맞췄습니다.${bad ? `\n읽지 못한 줄 ${bad}개` : ''}${unknown ? `\n이 모집에 없는 번호 ${unknown}개` : ''}`);
        }) }, '이름 맞추기'),
        have ? el('button', { onclick: () => download(`${d.round.title}_이름_맞춘_명단.csv`, toCsvText([['번호', '이름', '배정 프로그램'], ...d.students.slice().sort((a, b) => a.number - b.number).map((s) => [s.number, s.name, s.result ? pName(s.result.programId) : ''])])) }, '맞춘 명단 CSV') : null,
        have ? el('button', { class: 'link', onclick: () => { anonNames = null; applyAnonNames(); renderRound(); } }, '이름 지우기') : null));
  }

  // ───────── 학교 공통 코드: 학번과 코드를 학교 단위로 한 번 ─────────
  const xlsxBlob = (bytes) => new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const sKey = (x) => `${x.grade}-${x.class}-${x.number}`;
  let schoolIssued = null; // 지금 쪽지로 띄울 학생과 코드(이 화면을 벗어나면 사라진다)
  // 이름과 코드는 이 창의 메모리에만 둔다. 서버로 보내지 않고, 창을 닫거나 새로 고치면 사라진다(저장소에도 적지 않는다)
  let schoolNames = new Map(); // '학년-반-번호' → 이름
  let schoolCodes = new Map(); // '학년-반-번호' → 코드(대조표에서 읽었거나 방금 발급한 것)
  let freshCodes = new Map(); // 이 창에서 새로 발급한 코드: 나중에 옛 대조표를 열어도 이 코드가 앞선다(파일의 옛 코드로 덮이지 않게)
  const codesKey = () => 'codes:' + (teacher ? teacher.loginId : '');
  let codesLoaded = false;
  /** 서버에 보관된 코드를 학번별로 읽어 온다(같은 학교 선생님, 열람은 기록에 남는다). 부를 때마다 서버 것으로 맞춘다: 학교 설정과 QR 창이 늘 같은 코드를 본다.
   *  이 창만 아는 코드(보관 전에 발급해 대조표에서 읽은 것)는 서버에 맞는지 확인하고, 맞으면 서버가 그때 보관한다 */
  const pullCodes = async () => {
    if (!teacher) return;
    try {
      const r = await api('GET', '/api/teacher/school/codes');
      const live = new Set(r.codes.map(sKey));
      for (const x of r.codes) schoolCodes.set(sKey(x), x.code);
      const mine = [...schoolCodes.keys()].filter((k) => !live.has(k) && !freshCodes.has(k)).slice(0, 5000);
      if (mine.length) for (const k of (await api('POST', '/api/teacher/school/codes/check', { items: mine.map((k) => ({ ...keyParts(k), code: schoolCodes.get(k) })) })).wrong) schoolCodes.delete(sKey(k));
      keepCodes();
    } catch (e) { /* 못 읽으면 이 창이 아는 것으로 */ }
  };
  const loadCodes = () => { if (codesLoaded || !teacher) return; codesLoaded = true; try { const v = JSON.parse(sessionStorage.getItem(codesKey()) || 'null'); if (v && !schoolCodes.size) { schoolCodes = new Map(v.c); freshCodes = new Map(v.f || []); } } catch (e) { /* 저장소를 못 쓰는 환경: 기억하지 않을 뿐 */ } };
  const keepCodes = () => { if (!teacher) return; try { if (schoolCodes.size) sessionStorage.setItem(codesKey(), JSON.stringify({ c: [...schoolCodes], f: [...freshCodes] })); else sessionStorage.removeItem(codesKey()); } catch (e) { /* 위와 같음 */ } };
  const keyParts = (k) => { const [g, c, n] = k.split('-').map(Number); return { grade: g, class: c, number: n }; };
  /** 선생님 컴퓨터의 대조표(또는 명렬표)를 이 창에서만 읽는다 */
  function openMatchFile(after) {
    const file = el('input', { type: 'file', accept: '.xlsx,.csv,.tsv,.txt', hidden: true, 'aria-label': '대조표 파일' });
    file.addEventListener('change', async () => {
      const f = file.files[0]; file.remove();
      if (!f) return;
      try {
        const rows = await RosterImport.bufferToRows(await f.arrayBuffer());
        const m = WorkbookForm.readSchoolCodeSheet(rows);
        const list = m.match ? m.students : RosterImport.normalizeRoster(rows).students;
        const names = list.filter((x) => x.name);
        if (!names.length && !m.codes.size) throw new Error('이 파일에서 이름이나 코드를 찾지 못했습니다. 찜콩에서 받은 「학생 대조표」 파일인지 확인해 주세요.');
        schoolNames = new Map(names.map((x) => [sKey(x), x.name]));
        schoolCodes = new Map(m.codes);
        for (const c of schoolIssued || []) if (c.fresh) schoolCodes.set(sKey(c), c.code); // 방금 새로 발급한 코드는 파일의 옛 코드보다 앞선다
        for (const [k, c] of freshCodes) schoolCodes.set(k, c);
        keepCodes();
        await after();
        tell(`대조표를 읽었습니다 · 이름 ${schoolNames.size}명 · 코드 ${schoolCodes.size}명\n이름은 이 컴퓨터 안에서만 씁니다. 서버로 보내지 않습니다.`);
      } catch (e) { if (e && e.message) tell(e.message); }
    });
    file.addEventListener('cancel', () => file.remove());
    document.body.append(file); file.click();
  }
  /** 내려받을 때마다 대조표(엑셀)를 받아 이름을 잠깐 맞춘다. 이름은 이 파일을 만드는 동안만 쓰고, 저장하거나 서버로 보내지 않는다.
      이름 저장 잠금이 꺼진 학교(서버에 이름이 있는 학교)는 묻지 않는다(null). 고르지 않으면 false */
  /** 이름을 저장하지 않는 서버에서 파일을 받을 때: 먼저 「학번만」으로 받을지, 이름을 넣을지 묻는다(파일 고르는 창이 갑자기 뜨지 않게).
   *  null = 학번만 · Map = 이름 넣기 · false = 취소 */
  let namesKept = null; // 이 창에서 한 번 고른 대조표의 이름(메모리에만, 새로 고치면 사라진다)
  const pickNames = () => (!teacher.codeOnly ? Promise.resolve(null) : new Promise((resolve, reject) => {
    let settled = false;
    const end = (v, e) => { if (settled) return; settled = true; if (dlg.open) dlg.close(); dlg.remove(); if (e) reject(e); else resolve(v); };
    const dlg = el('dialog', { class: 'confirm names-ask', 'aria-label': '이름 넣기' }, el('h2', {}, '이름을 넣을까요?'),
      el('div', { class: 'names-ask-btns' },
        el('button', { type: 'button', class: 'primary', id: 'namesNone', autofocus: true, onclick: () => end(null) }, '학번만으로 받기'),
        namesKept ? el('button', { type: 'button', id: 'namesKept', onclick: () => end(namesKept) }, `방금 넣은 이름 ${namesKept.size}명 그대로`) : null,
        el('div', { class: 'names-file-row' },
  el('button', { type: 'button', class: 'gray grow', id: 'namesFile', title: '학번과 이름이 든 엑셀(코드 대조표 · 명렬표)을 고릅니다. 이름은 이 컴퓨터에서만 넣고 서버로 보내지 않습니다', onclick: () => pickNamesFile().then((v) => { if (v !== false) { if (v) namesKept = v; end(v); } }, (e) => end(null, e)) }, '이름 넣기 · 명렬표 고르기'),
          el('button', { type: 'button', class: 'gray names-form', id: 'namesForm', 'aria-label': '이름 양식 받기', title: '양식 받기 · 학번과 코드가 채워져 있습니다. 이름 칸만 적어 저장한 뒤 왼쪽 단추로 여세요', onclick: async (ev) => {
            const b = ev.currentTarget; b.disabled = true;
            try {
              await pullCodes();
              const list = (await api('GET', '/api/teacher/school/roster')).students.filter((x) => !x.trial);
              if (!list.length) throw new Error('학교 설정에 학번이 아직 없습니다.');
              downloadBlob('찜콩_학생_대조표.xlsx', matchBook(list));
              notice(`양식을 받았습니다 · ${list.length}명 · 이름 칸만 적어 저장한 뒤 여세요`);
            } catch (e) { tell(e.message); } finally { b.disabled = false; }
          } }, el('span', { class: 'icon-down', 'aria-hidden': 'true' })))),
      el('div', { class: 'row' }, el('span', { class: 'grow' }), el('button', { type: 'button', class: 'link', onclick: () => end(false) }, '취소')));
    dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); end(false); });
    document.body.append(dlg); dlg.showModal();
  }));
  const pickNamesFile = () => (new Promise((resolve, reject) => {
    const file = el('input', { type: 'file', accept: '.xlsx,.csv,.tsv,.txt', hidden: true, 'aria-label': '대조표 파일' });
    let done = false;
    const finish = (v, e) => { if (done) return; done = true; file.remove(); if (e) reject(e); else resolve(v); };
    file.addEventListener('change', async () => {
      const f = file.files[0];
      if (!f) return finish(false);
      try {
        const rows = await RosterImport.bufferToRows(await f.arrayBuffer());
        const m = WorkbookForm.readSchoolCodeSheet(rows);
        const names = (m.match ? m.students : RosterImport.normalizeRoster(rows).students).filter((x) => x.name);
        if (!names.length) throw new Error('이 파일에서 이름을 찾지 못했습니다. 학번과 이름이 든 대조표(엑셀)를 골라 주세요.');
        finish(new Map(names.map((x) => [sKey(x), x.name])));
      } catch (e) { finish(null, e); }
    });
    file.addEventListener('cancel', () => finish(false));
    document.body.append(file); file.click();
  }));
  /** 대조표로 이름을 맞춘 결과 알림(몇 명 맞췄는지) */
  const namedNote = (names, list) => {
    if (!names) return;
    const hit = list.filter((x) => names.has(sKey(x))).length;
    notice(`대조표 이름 ${hit}/${list.length}명 맞춤${hit < list.length ? ` · 못 맞춘 ${list.length - hit}명은 이름 칸이 빕니다` : ''} · 이름은 서버로 보내지 않았습니다`);
  };
  /** 대조표 상태 줄: 열려 있는지, 열기·비우기 */
  function matchBar(after, short) {
    const on = schoolNames.size > 0; // 이름을 알고 있다 = 대조표(명단)를 이 창에서 읽었다
    const only = !on && schoolCodes.size; // 방금 발급한 코드만 아는 상태
    return el('div', { class: 'match-bar no-print' },
      el('span', { class: on ? 'match-on' : 'muted' }, on ? `✓ 대조표 열림 · 쪽지에 코드를 넣습니다 · 명단·출석부는 받을 때마다 대조표를 고릅니다` : only ? `방금 발급한 코드 ${schoolCodes.size}명만 알고 있습니다 · 가지고 있는 대조표를 열면 한 파일로 합칩니다` : short ? '화면에는 학번만 나옵니다 · 대조표를 열면 쪽지에 기존 코드를 넣습니다(서버로 보내지 않습니다)' : '이름은 화면에 나오지 않습니다 · 대조표는 쪽지와 결과 엑셀을 만들 때만 엽니다'),
      el('span', { class: 'grow' }),
      el('button', { class: on ? 'gray mini' : 'mini', onclick: () => openMatchFile(after) }, on ? '다른 대조표 열기' : '대조표 열기'),
      on || only ? el('button', { class: 'link', onclick: () => { schoolNames = new Map(); schoolCodes = new Map(); after(); } }, '비우기') : null);
  }
  /** 대조표 파일 만들기: 아는 이름·코드를 모두 넣고, 결과가 있으면 같이 넣는다 */
  function matchBook(students, extra = {}) {
    const keys = new Set([...students.map(sKey), ...schoolNames.keys(), ...schoolCodes.keys()]);
    return xlsxBlob(WorkbookForm.buildSchoolCodeSheet({ title: teacher.schoolName, ...extra,
      codes: [...keys].map((k) => ({ ...keyParts(k), name: schoolNames.get(k) || '', code: schoolCodes.get(k) || '' })) }));
  }
  /** 쪽지 인쇄: 인쇄 창에서 PDF로 저장할 수 있음을 먼저 알린다 */
  const printSlips = async () => {
    try { await ask('인쇄 창이 열립니다\n종이로 뽑거나, 인쇄 창에서 「PDF로 저장」을 고르면 파일로 남습니다.', '계속'); } catch (e) { return; }
    printArea();
  };
  /** 대조표 파일 받기(이 창이 아는 이름·코드를 모두 담는다) */
  const saveBook = (students) => { downloadBlob('찜콩_학생_대조표.xlsx', matchBook(students)); bookSaved = true; };
  /** 코드를 새로 발급한 직후: ① 대조표 받기(필수) ② 쪽지 인쇄. 대조표를 받지 않고 닫으려 하면 한 번 더 묻는다 */
  function issuedDialog(students, count) {
    return new Promise((resolve) => {
      const state = el('p', { class: 'issued-state', role: 'status' });
      const closeBtn = el('button', { class: 'gray', 'data-role': 'cancel' });
      const bookBtn = el('button', { class: 'primary grow', 'data-role': 'book' }, '대조표 받기 (엑셀)');
      const printBtn = el('button', { class: 'grow', 'data-role': 'print' }, '쪽지 인쇄 · PDF로 저장');
      const named = schoolNames.size;
      const draw = () => {
        state.textContent = bookSaved ? '✓ 대조표를 받았습니다 · 내려받기 폴더의 「찜콩_학생_대조표.xlsx」를 잘 보관하세요' : named ? `이름 ${named}명은 서버에 저장하지 않고 이 창에만 있습니다 · 이름이 든 대조표는 지금만 받을 수 있습니다` : teacher.admin ? '코드는 서버에도 보관됩니다 · 학교 설정에서 언제든 다시 볼 수 있습니다' : '이 파일이 없으면 코드를 다시 볼 수 없습니다(보관 전에 발급한 코드)';
        state.classList.toggle('ok', bookSaved);
        closeBtn.textContent = bookSaved ? '닫기' : '대조표 없이 닫기';
        bookBtn.className = bookSaved ? 'grow' : 'primary grow';
        printBtn.className = bookSaved ? 'primary grow' : 'grow';
      };
      const done = (print) => { dlg.close(); dlg.remove(); resolve(print); };
      const leave = async () => {
        if (!bookSaved && !teacher) { try { await askRisky('대조표를 받지 않고 닫을까요?\n이 창을 닫거나 새로 고치면 방금 만든 코드를 다시 볼 수 없습니다. 그러면 코드를 전부 새로 만들어야 합니다.', '받지 않고 닫기', '돌아가서 받기'); } catch (e) { return; } }
        done(false);
      };
      bookBtn.onclick = () => { saveBook(students); draw(); };
      printBtn.onclick = () => done(true);
      closeBtn.onclick = leave;
      const dlg = el('dialog', { class: 'confirm issued' }, el('h2', {}, `${count}명 코드 발급 완료`),
        el('ol', { class: 'issued-steps' },
          el('li', {}, el('b', {}, '① 대조표 받기'), el('span', {}, schoolNames.size ? '이름과 코드가 담긴 엑셀 파일을 내 컴퓨터에 저장합니다 (필수 · 지금만)' : '코드가 담긴 엑셀 파일을 내 컴퓨터에 저장합니다 (필수)'), bookBtn),
          el('li', {}, el('b', {}, '② 쪽지 나눠 주기'), el('span', {}, '반별 쪽지를 인쇄하거나 PDF로 저장합니다'), printBtn)),
        state, el('div', { class: 'row' }, closeBtn));
      dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); leave(); }); // Esc
      draw();
      document.body.append(dlg);
      dlg.showModal();
    });
  }
  let slipsAt = null; // 쪽지를 띄울 화면: 'school' 또는 모집 번호
  /** 고른 학생의 쪽지: 대조표에서 코드를 아는 학생은 그대로, 모르는 학생만 확인을 받고 새로 발급한다 */
  async function makeSlips(chosen, at) {
    await pullCodes();
    let known = chosen.filter((x) => schoolCodes.has(sKey(x)));
    if (known.length) {
      const bad = new Set((await api('POST', '/api/teacher/school/codes/check', { items: known.map((x) => ({ grade: x.grade, class: x.class, number: x.number, code: schoolCodes.get(sKey(x)) })) })).wrong.map(sKey));
      for (const k of bad) schoolCodes.delete(k); // 대조표의 코드가 지금 코드와 다르다(다시 발급한 적이 있다)
      known = known.filter((x) => !bad.has(sKey(x)));
    }
    const need = chosen.filter((x) => !known.includes(x));
    const old = need.filter((x) => x.hasCode).length;
    let fresh = [];
    if (need.length) {
      if (old) await askRisky(`${old}명은 이미 코드가 있지만 이 컴퓨터에서는 알 수 없습니다(코드 열람은 학교 관리자만 됩니다).\n새 코드를 만들면 그 학생의 예전 쪽지는 쓸 수 없게 됩니다.\n\n대조표 파일이 있으면 「취소」 뒤 「대조표 열기」를 먼저 눌러 주세요. 그러면 새로 만들지 않고 쪽지만 뽑습니다.`, `${need.length}명 새로 발급`);
      fresh = (await api('POST', '/api/teacher/school/codes', { mode: 'some', students: need.map((x) => ({ grade: x.grade, class: x.class, number: x.number })) })).codes;
    }
    for (const c of fresh) { schoolCodes.set(sKey(c), c.code); freshCodes.set(sKey(c), c.code); }
    const freshKeys = new Set(fresh.map(sKey));
    schoolIssued = chosen.map((x) => ({ grade: x.grade, class: x.class, number: x.number, code: schoolCodes.get(sKey(x)), fresh: freshKeys.has(sKey(x)) }));
    slipsAt = at;
    keepCodes();
    if (fresh.length) bookSaved = false;
  }
  /** 이 모집이 학교 학번에서 대상을 고르는 방식인가 / 옛 방식으로 만든 명부가 남아 있는가 */
  const schoolWay = () => (!d.round.groupKey || d.round.solo) && (d.round.authMode === 'SCHOOL' || d.schoolStudents > 0 || teacher.codeOnly);
  /** 모집의 명부: 학교 학번에서 대상을 고르고, 기기 고정과 쪽지 인쇄를 한 자리에서 */
  function schoolTargetCard() {
    const box = msgBox();
    const on = d.round.authMode === 'SCHOOL';
    const prep = d.round.status === 'PREP';
    const byClass = new Map();
    for (const x of d.students) byClass.set(`${x.grade}-${x.class}`, (byClass.get(`${x.grade}-${x.class}`) || 0) + 1);
    const pick = () => pickFromSchool(async (chosen) => { try {
      const others = on ? 0 : d.students.length;
      if (others) await askRisky(`지금 명부의 ${others}명은 지워지고, 고른 학생 ${chosen.length}명이 대상이 됩니다.\n계속할까요?`);
      await tellReset(await api('PUT', `${base()}/school-students`, { students: chosen.map((x) => ({ grade: x.grade, class: x.class, number: x.number })) }));
      issued = null; schoolIssued = null; await refresh();
    } catch (e) { if (e && e.message) box.replaceChildren(fail(e)); } }, { raw: true, okLabel: '대상으로 정하기', preselected: d.students.map(sKey) }).catch((e) => box.replaceChildren(fail(e)));
    const goSchool = () => { location.hash = 'school'; renderSchool().catch((e) => tell(e.message)); };
    const miss = on ? d.students.filter((x) => !x.hasCode) : [];
    const lock = el('input', { type: 'checkbox', checked: !!d.round.deviceLock, onchange: action(box, async () => { await api('PUT', `${base()}/auth`, { authMode: 'SCHOOL', deviceLock: lock.checked }); await refresh(); }) });
    const checks = prep && d.schoolStudents ? targetChecks(box, on) : null;
    return el('section', { class: 'card' }, el('h2', {}, d.students.length ? `명부 · ${d.students.length}명` : '명부'),
        on && !checks ? el('p', { class: 'muted' }, [...byClass].map(([k, n]) => `${k.replace('-', '학년 ')}반 ${n}명`).join(' · ')) : null,
        checks ? tip('체크한 학생이 이 모집의 대상입니다. 학년·반을 눌러 펼치고, 체크를 바꾼 뒤 「대상 저장」을 누릅니다.') : null,
        checks ? checks.tree : null,
        !d.schoolStudents ? el('p', { class: 'muted' }, '학교 설정에 학번을 먼저 등록해 주세요. ', el('button', { class: 'mini', onclick: goSchool }, '학교 설정 열기')) : null,
        miss.length ? el('div', { class: 'banner warn' }, `코드가 없는 학생 ${miss.length}명 `, el('button', { class: 'mini', onclick: goSchool }, '학교 설정에서 발급')) : null,
        box,
        checks ? el('div', { class: 'row target-save' }, el('span', { class: 'grow muted' }, '대상 ', checks.count), checks.save) : null,
        prep && !checks ? el('p', {}, el('button', { class: d.students.length ? '' : 'primary', disabled: !d.schoolStudents, onclick: pick }, d.students.length ? '학생 다시 고르기' : '학생 고르기')) : null,
        on ? el('div', { class: 'row target-row' }, el('span', { class: 'muted small' }, '선택'),
          prep ? el('label', { class: 'inline' }, lock, '기기 고정') : null,
          el('button', { class: 'link', onclick: goSchool }, '코드 쪽지는 학교 설정에서')) : null);
  }
  /** 대상 학생 명부: 학년 ▸ 반 ▸ 번호를 접고 펴며, 체크된 학생이 이 모집의 대상이다. 바꾼 뒤 저장한다 */
  const targetOpen = new Map(); // 모집마다 펼쳐 둔 학년·반
  function targetChecks(box, on) {
    const picked = new Set(d.students.map(sKey));
    const before = new Set(picked);
    if (!targetOpen.has(d.round.id)) targetOpen.set(d.round.id, new Set());
    const open = targetOpen.get(d.round.id);
    let all = null;
    const tree = el('div', { class: 'tree target-tree' }, el('p', { class: 'muted small' }, '명단을 불러오는 중…'));
    const count = el('b', {}, `${picked.size}명`);
    const changed = () => picked.size !== before.size || [...picked].some((k) => !before.has(k));
    const save = el('button', { disabled: true, onclick: action(box, async () => {
      const chosen = all.filter((x) => picked.has(sKey(x)));
      const others = on ? 0 : d.students.length;
      if (others) await askRisky(`지금 명부의 ${others}명은 지워지고, 고른 학생 ${chosen.length}명이 대상이 됩니다.\n계속할까요?`);
      await tellReset(await api('PUT', `${base()}/school-students`, { students: chosen.map((x) => ({ grade: x.grade, class: x.class, number: x.number })) }));
      issued = null; schoolIssued = null; await refresh();
    }) }, '대상 저장');
    const cb3 = (members, label) => {
      const n = members.filter((x) => picked.has(sKey(x))).length;
      const cb = el('input', { type: 'checkbox', checked: n > 0 && n === members.length, 'aria-label': label, onchange: () => { for (const x of members) cb.checked ? picked.add(sKey(x)) : picked.delete(sKey(x)); draw(); } });
      cb.indeterminate = n > 0 && n < members.length;
      return cb;
    };
    const nOf = (members) => members.filter((x) => picked.has(sKey(x))).length;
    const toggle = (k) => { open.has(k) ? open.delete(k) : open.add(k); draw(); };
    const draw = () => {
      const rows = [];
      const grades = [...new Set(all.map((x) => x.grade))].sort((a, b) => a - b);
      for (const g of grades) {
        const gm = all.filter((x) => x.grade === g), gOpen = open.has(`g${g}`);
        rows.push(el('div', { class: 'tree-row lv0' }, cb3(gm, `${g}학년 전체`),
          el('button', { type: 'button', class: 'tree-toggle', 'aria-expanded': String(gOpen), onclick: () => toggle(`g${g}`) }, `${gOpen ? '▾' : '▸'} ${g}학년`),
          el('span', { class: 'muted' }, `${nOf(gm)} / ${gm.length}명`)));
        if (!gOpen) continue;
        for (const c of [...new Set(gm.map((x) => x.class))].sort((a, b) => a - b)) {
          const cm = gm.filter((x) => x.class === c).sort((a, b) => a.number - b.number), cOpen = open.has(`c${g}-${c}`);
          rows.push(el('div', { class: 'tree-row lv1' }, cb3(cm, `${g}학년 ${c}반 전체`),
            el('button', { type: 'button', class: 'tree-toggle', 'aria-expanded': String(cOpen), onclick: () => toggle(`c${g}-${c}`) }, `${cOpen ? '▾' : '▸'} ${c}반`),
            el('span', { class: 'muted' }, `${nOf(cm)} / ${cm.length}명`)));
          if (!cOpen) continue;
          rows.push(el('div', { class: 'tree-nums' }, cm.map((x) => {
            const name = vName(x);
            return el('label', { class: 'num-chip' + (picked.has(sKey(x)) ? ' on' : '') }, cb3([x], `${g}학년 ${c}반 ${x.number}번`), el('span', {}, `${x.number}번${name ? ' ' + name : ''}`));
          })));
        }
      }
      tree.replaceChildren(...(rows.length ? rows : [el('p', { class: 'muted small' }, '학교 명단이 비어 있습니다')]));
      count.textContent = `${picked.size}명${changed() ? ' · 저장 전' : ''}`;
      save.disabled = !changed() || !picked.size;
    };
    api('GET', '/api/teacher/school/roster').then((r) => {
      all = r.students;
      const grades = [...new Set(all.map((x) => x.grade))];
      if (!open.size && grades.length === 1) open.add(`g${grades[0]}`); // 학년이 하나뿐이면 반까지 바로 보이게
      draw();
    }).catch((e) => tree.replaceChildren(fail(e)));
    return { tree, save, count };
  }
  /** 결과 화면(학교 코드 모집): 이름은 선생님 컴퓨터의 대조표와 맞춘다 */
  function schoolResultCard() {
    const pName = (id) => (d.programs.find((p) => p.id === id) || {}).name || '';
    const results = d.students.map((x) => ({ grade: x.grade, class: x.class, number: x.number, program: x.result ? pName(x.result.programId) : '' }));
    const done = d.students.some((x) => x.result);
    const merged = async () => {
      const names = await pickNames(); if (names === false) return;
      const keep = schoolNames; if (names) schoolNames = names; // 이 파일을 만드는 동안만 이름을 쓴다
      try { downloadBlob(`${d.round.title}_결과_출석부(대조표).xlsx`, matchBook(d.students, { results, resultTitle: d.round.title, programs: d.programs.map((p) => p.name) })); } finally { schoolNames = keep; }
      namedNote(names, d.students);
    };
    const final = async () => {
      const names = await pickNames(); if (names === false) return;
      const nameOf = (x) => (names ? names.get(sKey(x)) || '' : x.name || '');
      namedNote(names, d.students);
      const ranks = d.round.fcfs && !d.round.ranked ? 0 : d.round.maxPrefs === 1 ? 1 : 3; // 낸 지망 칸 수(선착순 하나 누르기는 없음)
      const wroteOf = (x) => (x.app && x.app.kind === 'SUBMITTED' ? (d.round.ranked && x.app.wish && x.app.wish.length ? x.app.wish : x.app.prefs) : []);
      const rows = d.students.slice().sort((a, b) => a.grade - b.grade || a.class - b.class || a.number - b.number).map((x) => [x.grade, x.class, x.number, nameOf(x), x.result ? pName(x.result.programId) : '미배정', x.result ? (d.programs.find((p) => p.id === x.result.programId) || {}).place || '' : '', ...Array.from({ length: ranks }, (_, k) => (wroteOf(x)[k] ? pName(wroteOf(x)[k]) : ''))]);
      const tag = d.round.status === 'PUBLISHED' ? '' : '(미확정)';
      downloadBlob(`${d.round.title}_학생별_배정결과${tag}.xlsx`, xlsxBlob(WorkbookForm.buildXlsx([{ name: '학생별 배정 결과', widths: [6, 5, 6, 12, 20, 16, ...Array.from({ length: ranks }, () => 18)], freeze: 1, rows: [['학년', '반', '번호', '이름', '배정 프로그램', '장소', ...Array.from({ length: ranks }, (_, k) => `${k + 1}지망`)], ...rows] }])));
    };
    const box = msgBox();
    const draft = d.round.status === 'PUBLISHED' ? '' : ' (미확정)';
    return el('section', { class: 'card no-print name-card' }, el('h2', {}, '이름 넣어 내려받기'),
      !done ? el('p', { class: 'muted small' }, '배정이 끝나면 여기서 이름이 들어간 결과를 받습니다')
        : [teacher.codeOnly ? null : tip('이름이 들어간 학생별 결과를 받습니다.'),
          el('div', { class: 'row' }, el('button', { class: 'grow', onclick: action(box, final) }, `학생별 배정 결과 받기${draft}`),
            el('button', { class: 'gray', onclick: action(box, merged) }, '대조표에 결과 넣어 받기')), box]);
  }
  /** 학교 설정: 전교생 코드 발급 · 고른 학생만 쪽지 · 전입생 */
  function schoolCodesCard(students) {
    const box = msgBox();
    const have = students.filter((x) => x.hasCode).length;
    const show = (codes, fresh) => { for (const c of codes) { schoolCodes.set(sKey(c), c.code); if (fresh) freshCodes.set(sKey(c), c.code); } schoolIssued = codes.map((c) => ({ ...c, fresh })); slipsAt = 'school'; bookSaved = false; };
    const reopen = () => renderSchool().catch((e) => tell(e.message));
    const toSlips = () => { const c = document.querySelector('.print-area'); if (c) c.scrollIntoView({ block: 'start', behavior: 'smooth' }); };
    const run = (mode) => action(box, async () => {
      if (mode === 'all' && have) {
        // 대조표 파일이 있으면 새로 만들 필요가 없다: 먼저 그 길을 권한다
        let open = true;
        try { await ask(`대조표 파일이 있나요?\n코드를 발급할 때 받은 「찜콩_학생_대조표.xlsx」가 있으면 새로 만들 필요가 없습니다. 그 파일을 열면 쪽지와 대조표를 그대로 다시 받습니다.`, '대조표 열기', '파일이 없습니다'); } catch (e) { if (!(e instanceof Cancel)) throw e; open = false; }
        if (open) return openMatchFile(reopen);
        await askRisky(`전교생 ${students.length}명의 코드를 모두 새로 만들까요?\n이미 나눠 준 쪽지와 코드는 전부 쓸 수 없게 됩니다. 되돌릴 수 없습니다.`, '전부 새로 만들기');
      }
      if (mode === 'all') { schoolCodes = new Map(); freshCodes = new Map(); }
      const codes = (await api('POST', '/api/teacher/school/codes', { mode })).codes;
      show(codes, true); await renderSchool();
      if (await issuedDialog(students, codes.length)) { await renderSchool(); toSlips(); await printSlips(); } else await renderSchool();
    });
    // 「학생 코드 받기」: 이 창이 코드를 알면 바로, 모르면 대조표를 열게 한 뒤 이어서 한다(다시 발급하지 않는다)
    const knownNow = async () => {
      await pullCodes();
      const withCode = students.filter((x) => x.hasCode);
      let known = withCode.filter((x) => schoolCodes.has(sKey(x)));
      if (known.length) {
        const bad = new Set((await api('POST', '/api/teacher/school/codes/check', { items: known.map((x) => ({ grade: x.grade, class: x.class, number: x.number, code: schoolCodes.get(sKey(x)) })) })).wrong.map(sKey));
        for (const k of bad) schoolCodes.delete(k); // 파일의 코드가 지금 코드와 다르다(그 뒤에 다시 발급했다)
        if (bad.size) keepCodes();
        known = known.filter((x) => !bad.has(sKey(x)));
      }
      return { known, missing: withCode.length - known.length };
    };
    const lacking = (n) => `${n}명은 이 대조표에 지금 쓰는 코드가 없어 빠졌습니다\n코드를 다시 발급한 뒤에 받은 대조표가 따로 있으면 그 파일을 열어 주세요. 없으면 「학생 골라 쪽지 뽑기」로 그 학생만 새로 발급합니다.`;
    const withBook = (what, then) => action(box, async () => {
      let r = await knownNow();
      if (teacher.demo && r.missing) {
        const codes = (await api('POST', '/api/teacher/school/codes', { mode: 'all' })).codes;
        schoolCodes = new Map(codes.map((c) => [sKey(c), c.code])); freshCodes = new Map(schoolCodes); keepCodes();
        notice('체험 학교라 코드를 새로 만들었습니다 · 이 창에서는 계속 이 코드로 받습니다');
        r = await knownNow();
      }
      if (!r.known.length) {
        await ask(`대조표를 열어 주세요\n이 창은 지금 학생 코드를 모릅니다(예전에 발급한 코드는 대조표에만 있습니다). 코드를 발급할 때 받은 「찜콩_학생_대조표.xlsx」를 열면 바로 ${what}.`, '대조표 열기');
        return openMatchFile(async () => {
          r = await knownNow();
          if (!r.known.length) { await renderSchool(); throw new Error('이 파일에는 지금 쓰는 코드가 없습니다. 코드를 발급할 때 받은 대조표인지 확인해 주세요.'); }
          await then(r);
        });
      }
      await then(r);
    });
    const slipsAll = withBook('쪽지를 만듭니다', async (r) => {
      schoolIssued = r.known.map((x) => ({ grade: x.grade, class: x.class, number: x.number, code: schoolCodes.get(sKey(x)), fresh: false }));
      slipsAt = 'school';
      await renderSchool(); toSlips();
      if (r.missing) await tell(lacking(r.missing));
    });
    const some = () => pickFromSchool(async (chosen) => { try { await makeSlips(chosen, 'school'); await renderSchool(); } catch (e) { if (e && e.message) box.replaceChildren(fail(e)); } },
      { raw: true, title: '쪽지를 뽑을 학생', okLabel: '쪽지 만들기', help: '반을 통째로 체크하거나 학번으로 찾아 고릅니다.',
        note: (x) => (!x.hasCode ? '미발급 → 새로 발급' : schoolCodes.has(sKey(x)) ? '' : '코드 모름 → 새로 발급') }).catch((e) => box.replaceChildren(fail(e)));
    const one = el('input', { type: 'text', inputmode: 'numeric', placeholder: '학번 (예: 10203 또는 1-2-3)', 'aria-label': '전입생 학번', autocomplete: 'off' });
    const oneName = el('input', { type: 'text', placeholder: '이름(이 컴퓨터에만)', 'aria-label': '전입생 이름', autocomplete: 'off', maxlength: '20' });
    const readNo = () => {
      const v = one.value.trim();
      const m = /^(\d)(\d{2})(\d{2})$/.exec(v) || /^(\d)\D+(\d{1,2})\D+(\d{1,2})\D*$/.exec(v);
      if (!m) throw new Error('학번을 10203(1학년 2반 3번)이나 1-2-3처럼 적어 주세요.');
      return { grade: Number(m[1]), class: Number(m[2]), number: Number(m[3]) };
    };
    const reissue = action(box, async () => {
      const k = readNo();
      const known = students.find((x) => sKey(x) === sKey(k));
      if (known) { if (known.hasCode) await askRisky(`${k.grade}학년 ${k.class}반 ${k.number}번의 코드를 새로 만듭니다.\n예전 코드는 쓸 수 없게 됩니다. 계속할까요?`, '다시 발급'); }
      else await ask(`${k.grade}학년 ${k.class}반 ${k.number}번은 등록되지 않은 학번입니다.\n전입생으로 추가하고 코드를 발급할까요?`, '추가하고 발급');
      show((await api('POST', '/api/teacher/school/codes', { mode: 'one', ...k, create: !known })).codes, true);
      if (oneName.value.trim()) schoolNames.set(sKey(k), oneName.value.trim()); // 이름은 서버로 보내지 않고 이 창의 대조표에만 넣는다
      // 진행 중인 모집의 명부에도 넣을지 묻는다(이미 들어 있는 모집은 빼고)
      const j = await api('POST', '/api/teacher/school/students/join-rounds', { ...k, dry: true });
      if (j.rounds.length) { try { await ask(`진행 중인 모집 ${j.rounds.length}개의 명부에도 넣을까요?\n${j.rounds.join(', ')}`, '넣기'); await api('POST', '/api/teacher/school/students/join-rounds', k); } catch (e) { if (!(e instanceof Cancel)) throw e; } }
      await renderSchool();
      if (j.later.length) tell(`배정이 끝난 모집에는 그 모집의 명단에서 「전입생 추가」로 넣어 주세요\n${j.later.join(', ')}`);
    });
    const book = action(box, async () => { const r = await knownNow(); if (!r.known.length) throw new Error('받을 코드가 없습니다. 코드를 먼저 발급해 주세요.'); saveBook(students); notice(`대조표를 받았습니다 · ${r.known.length}명`); });
    return el('section', { class: 'card no-print code-card' }, el('h2', {}, `학생 코드 · ${have}/${students.length}`),
      box,
      el('div', { class: 'row' },
        el('button', { class: 'primary', id: 'schoolSlips', disabled: !students.length, onclick: () => schoolQrDialog('slips') }, el('span', { class: 'icon-print light', 'aria-hidden': 'true' }), 'QR 쪽지 인쇄'),
        el('button', { class: 'gray', id: 'seeCodes', type: 'button', disabled: !students.some((x) => schoolCodes.has(sKey(x))), onclick: () => codesDialog(students) }, '코드 보기'),
        teacher.admin && have < students.length ? el('button', { disabled: !students.length, onclick: run('missing') }, have ? `미발급 ${students.length - have}명 발급` : '전교생 코드 발급') : null),
      el('label', { class: 'small', for: 'oneNo' }, '전입생'),
      el('div', { class: 'row one-row' }, el('div', { class: 'grow' }, Object.assign(one, { id: 'oneNo' })), teacher.codeOnly ? el('div', { class: 'grow' }, oneName) : null, el('button', { onclick: reissue }, '이 학생만 발급')),
      el('div', { class: 'book-row' }, el('span', { class: 'book-why' }, el('b', {}, '대조표'), ' 출석부에 이름을 넣어 뽑을 때 필요합니다'),
        el('button', { class: 'gray', id: 'bookGet', disabled: !have, onclick: book }, '받기'),
        el('button', { class: 'gray', id: 'bookOpen', onclick: () => openMatchFile(reopen) }, '열기')),
      teacher.admin && have ? el('details', { class: 'danger-zone code-danger' }, el('summary', {}, '위험한 작업'),
        el('button', { class: 'link', onclick: run('all') }, '코드 전부 새로 만들기 (나눠 준 쪽지 무효)')) : null);
  }
  /** 연수·강당 시연용: 가짜 학번을 만들고, 학생 화면에서 한 명에 하나씩 받아 가게 한다(실제 학생과 섞이지 않는 6학년) */
  function trialCard(trial, box) {
    const cb = el('input', { type: 'checkbox', checked: trial.claimOn, disabled: !trial.count });
    cb.onchange = action(box, async () => { const on = cb.checked; try { await api('PUT', '/api/teacher/school/trial-claim', { on }); } catch (e) { cb.checked = !on; throw e; } notice(on ? '학생 공통 QR로 들어오면 체험 번호를 자동으로 받아 바로 들어갑니다' : '체험 번호 자동 입장을 껐습니다'); await renderSchool(); });
    return el('details', { class: 'card fold trial-card no-print' }, el('summary', {}, `연수 · 강당 시연용 가짜 학번${trial.count ? ` · ${trial.count}명 중 ${trial.claimed}명 받아 감` : ''}`),
      tip('실제 학생 없이 여러 명이 동시에 신청해 보는 연수·발표용입니다. 6학년 1~20반에 가짜 학번을 만들고, 켜 두면 학생 공통 QR로 들어오는 사람마다 체험 번호를 하나씩 자동으로 받아 코드 입력 없이 바로 들어갑니다. 같은 번호가 두 번 나가지 않고, 받은 번호는 그 기기에 기억됩니다.'),
      el('div', { class: 'row' },
        el('button', { class: 'gray', onclick: action(box, async () => {
          if (trial.count) await askRisky(`가짜 학번을 새로 만들까요?\n지금 있는 가짜 학번 ${trial.count}명(받아 간 ${trial.claimed}명 포함)은 지워집니다.`, '새로 만들기');
          await api('POST', '/api/teacher/school/trial', { action: 'make', count: 500 }); notice('가짜 학번 500명을 만들었습니다 · 모집의 대상에서 6학년을 고르세요'); await renderSchool();
        }) }, trial.count ? '가짜 학번 500명 다시 만들기' : '가짜 학번 500명 생성'),
        trial.count ? el('button', { class: 'link', onclick: action(box, async () => {
          await askRisky(`가짜 학번 ${trial.count}명을 지울까요?\n받아 간 체험 번호로는 더 들어올 수 없습니다.`, '지우기');
          await api('POST', '/api/teacher/school/trial', { action: 'clear' }); await renderSchool();
        }) }, '가짜 학번 지우기') : null),
      el('label', { class: 'inline' }, cb, '학생 공통 QR로 들어오면 체험 번호 자동 발급 · 바로 입장'),
      trial.claimOn ? el('div', { class: 'banner warn' }, '켜져 있는 동안은 학교 학생 주소를 아는 누구나 체험 번호를 받을 수 있습니다. 연수가 끝나면 끄거나 가짜 학번을 지워 주세요.') : null);
  }
  /** 학생 준비 현황: 서버에 무엇이 들어 있고, 이 창이 무엇을 알고 있고, 다음에 무엇을 누르는지 한 카드에 */
  function readyCard(students) {
    if (!teacher.codeOnly || !teacher.admin) return null;
    const have = students.filter((x) => x.hasCode).length, total = students.length;
    const classes = new Set(students.map((x) => `${x.grade}-${x.class}`)).size;
    const names = students.filter((x) => schoolNames.has(sKey(x))).length, codes = students.filter((x) => x.hasCode && schoolCodes.has(sKey(x))).length;
    const li = (ok, title, text) => el('li', { class: ok ? 'done' : '' }, el('b', {}, ok ? '✓' : '·'), el('span', {}, el('strong', {}, title), ' ', text));
    let next, btn = null;
    if (!total) next = '아래 「전교생 학번」에서 「파일 올리기」로 대조표(또는 명렬표)를 올립니다.';
    else if (have < total) next = `오른쪽 「학생 코드」에서 「${have ? `미발급 ${total - have}명 발급` : '전교생 코드 발급'}」을 누릅니다. 쪽지와 「대조표 받기」이 바로 뜹니다.`;
    else if (codes === have) next = ''; // 준비 끝: 할 일이 없으면 줄을 두지 않는다(대조표는 아래 「학생 코드」 칸에서)
    else if (codes < have) { next = `${have - codes}명은 보관 전에 발급한 코드라 열람되지 않습니다 · 발급 때 저장한 대조표를 한 번 열면 그 뒤로는 열람됩니다(없으면 다시 발급)`; btn = el('button', { onclick: () => openMatchFile(() => renderSchool().catch((e) => tell(e.message))) }, '대조표 열기'); btn = el('button', { onclick: () => openMatchFile(() => renderSchool().catch((e) => tell(e.message))) }, '대조표 열기'); }
    else { next = '이름이 이 창에 없습니다. 이름을 적은 대조표를 열면 이름과 코드가 한 파일로 합쳐집니다.'; btn = el('button', { onclick: () => openMatchFile(() => renderSchool().catch((e) => tell(e.message))) }, '대조표 열기'); }
    return el('section', { class: 'card ready no-print', 'aria-label': '학생 준비 현황' },
      el('ol', { class: 'ready-list' },
        li(total > 0, '① 학번 등록', total ? `서버에 ${total}명 · ${classes}개 반` : '아직 없음'),
        li(total > 0 && have === total, '② 코드 발급', total ? `${have} / ${total}명` : '학번을 먼저 등록'),
        li(total > 0 && have === total && codes === have, '③ 코드 열람', total ? `학번별 코드 ${codes}명${names ? ` · 이름 ${names}명(이 창에만)` : ''}` : '—')),
      next ? el('div', { class: 'row ready-next' }, el('p', { class: 'grow' }, el('b', {}, '다음 할 일 · '), next), btn) : null);
  }
  /** 쪽지(반별, 공통 QR) + 대조표 저장 */
  function schoolSlipsCard(schoolUrl, students, after = () => renderSchool().catch((e) => tell(e.message))) {
    const fresh = schoolIssued.filter((c) => c.fresh).length;
    const unknown = students.filter((x) => x.hasCode && !schoolCodes.has(sKey(x))).length; // 코드는 있는데 이 창이 모르는 학생
    const classes = new Map();
    for (const c of schoolIssued) { const k = `${c.grade}학년 ${c.class}반`; if (!classes.has(k)) classes.set(k, []); classes.get(k).push(c); }
    const card = el('section', { class: 'card print-area' },
      el('div', { class: 'no-print' }, el('h2', {}, `쪽지 ${schoolIssued.length}명${fresh ? ` · 새로 발급 ${fresh}명` : ' · 코드는 그대로'}`),
        fresh ? el('div', { class: 'banner warn' }, '쪽지를 인쇄해 나눠 주세요 · 코드는 언제든 다시 볼 수 있습니다') : null,
        fresh && unknown ? el('div', { class: 'banner info' }, `코드를 모르는 학생 ${unknown}명 · 「대조표 열기」로 먼저 열면 한 파일로 합쳐집니다`) : null,
        el('div', { class: 'row' },
          el('button', { class: (fresh && !bookSaved) || guiding ? '' : 'primary', onclick: () => printSlips() }, '쪽지 인쇄 · PDF로 저장'),
          fresh || schoolNames.size ? el('button', { class: fresh && !bookSaved ? 'primary' : '', onclick: () => { saveBook(students); after(); } }, '대조표 받기') : null,
          el('button', { class: 'link', onclick: () => { schoolIssued = null; after(); } }, '닫기')),
        el('p', { class: 'muted small slip-url' }, '쪽지의 QR을 찍으면 코드를 적지 않고 바로 자기 목록으로 들어갑니다', schoolUrl ? ` · 주소로 들어오면 코드 입력: ${schoolUrl}` : '')),
      el('div', { class: 'slip-scroll' }, [...classes].map(([k, list]) => el('div', { class: 'slip-class' }, el('h3', {}, `${k} · ${list.length}명`), el('p', { class: 'cut-note' }, '✂ 점선을 따라 잘라 한 명씩 나눠 주세요'),
        el('div', { class: 'slips' }, list.map((c) => el('div', { class: 'slip' },
          el('div', { class: 'slip-text' }, el('div', { class: 'small' }, teacher.schoolName), el('div', { class: 'slip-who' }, `${c.grade}학년 ${c.class}반 ${c.number}번`), el('div', { class: 'code' }, c.code)),
          el('div', { class: 'slip-qr', 'aria-hidden': 'true' }))))))));
    // 쪽지마다 그 학생의 QR: 학교 공통 주소 뒤에 그 학생 코드가 붙어, 찍으면 코드를 적지 않고 자기 목록으로 들어간다
    const slots = [...card.querySelectorAll('.slip-qr')];
    const toPic = (svg) => { const pic = svg ? new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement : null; return pic && pic.nodeName === 'svg' ? pic : null; };
    const order = [...classes.values()].flat(); // 화면에 그린 순서
    (async () => {
      try {
        for (let i = 0; i < order.length; i += 200) {
          const part = order.slice(i, i + 200);
          const { svgs } = await api('POST', '/api/teacher/school/slip-qr', { codes: part.map((c) => c.code) });
          svgs.forEach((svg, j) => { const pic = toPic(svg); if (pic && slots[i + j]) slots[i + j].replaceChildren(document.importNode(pic, true)); });
        }
      } catch (e) {
        // 개인 QR을 만들지 못하면 학교 공통 QR을 넣는다(코드를 직접 적으면 된다)
        const pic = toPic(await fetch('/api/teacher/school/qr.svg').then((r) => (r.ok ? r.text() : '')).catch(() => ''));
        if (pic) for (const slot of slots) if (!slot.firstChild) slot.replaceChildren(document.importNode(pic, true));
      }
    })();
    return card;
  }

  // ───────── 학생코드 · QR ─────────
  function codesIssueCard() {
    const box = msgBox();
    const have = d.students.filter((s) => s.hasCode).length;
    const run = (mode) => action(box, async () => {
      if (mode === 'all' && have) await askRisky('모든 학생의 코드를 새로 만듭니다.\n이전에 나눠 준 코드는 쓸 수 없게 됩니다. 계속할까요?');
      issued = (await api('POST', `${base()}/codes`, { mode })).codes; await refresh();
    });
    return el('section', { class: 'card no-print' }, el('h2', {}, `③ 학생코드 · ${have}/${d.students.length}`),
      box,
      el('div', { class: 'row' },
        el('button', { disabled: !d.students.length || have === d.students.length, onclick: run('missing') }, have ? '미발급만 발급' : '발급'),
        have ? el('button', { class: 'gray', onclick: run('all') }, '전체 다시 발급') : null));
  }

  function codesCard() {
    const url = d.joinUrl;
    const anon = d.round.authMode === 'ANON';
    const map = anon && anonNames && anonNames.roundId === d.round.id ? anonNames.map : null;
    const who = (c) => (anon ? `${c.number}번${map && map.get(c.number) ? ' · ' + map.get(c.number) : ''}` : sName(c));
    const xlsxType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    // 대조표: 붙여 넣은 "학번 이름"의 첫 덩어리가 숫자면 학번 칸으로 나눈다
    const split = (v) => { const m = /^(\d{3,6})\s+(.+)$/.exec(v || ''); return m ? { sid: m[1], name: m[2] } : { sid: /^\d{3,6}$/.test(v || '') ? v : '', name: /^\d{3,6}$/.test(v || '') ? '' : (v || '') }; };
    const sheet = () => downloadBlob(`${d.round.title}_코드_대조표.xlsx`, new Blob([WorkbookForm.buildCodeSheet({ title: d.round.title, codes: issued.map((c) => ({ number: c.number, code: c.code, ...split(map && map.get(c.number)) })) })], { type: xlsxType }));
    const box = msgBox();
    const area = el('textarea', { rows: '5', placeholder: '명렬표에서 학번과 이름을 복사해 붙여넣기 (한 줄에 한 명, 1번부터 차례로)\n예)\n10101\t김하늘\n10102\t이바다', 'aria-label': '학번과 이름 붙여넣기', autocomplete: 'off', spellcheck: 'false' });
    const put = action(box, async () => {
      const lines = area.value.split(/\r?\n/).map((l) => l.split(/\t|,/).map((c) => c.trim()).filter(Boolean).join(' ')).filter(Boolean);
      if (!lines.length) throw new Error('학번과 이름을 한 줄에 한 명씩 붙여 넣어 주세요.');
      if (lines.length > d.students.length) throw new Error(`붙여 넣은 학생이 ${lines.length}명인데 번호는 ${d.students.length}개입니다. 「입장」에서 인원을 늘린 뒤 다시 해 주세요.`);
      anonNames = { roundId: d.round.id, map: new Map(lines.map((l, i) => [i + 1, l.slice(0, 40)])) };
      applyAnonNames(); renderRound();
    });
    const card = el('section', { class: 'card print-area' },
      el('div', { class: 'no-print' }, el('h2', {}, `학생코드 ${issued.length}명`),
        el('div', { class: 'banner warn' }, '지금만 볼 수 있어요 · 인쇄하거나 저장하세요'),
        el('div', { class: 'row' },
          el('button', { class: 'primary', onclick: () => printArea() }, '쪽지 인쇄'),
          anon ? el('button', { onclick: sheet }, '코드 대조표(엑셀)')
            : el('button', { onclick: () => download('학생코드.csv', toCsvText([['학년', '반', '번호', '이름', '신청코드'], ...issued.map((c) => [c.grade, c.class, c.number, c.name, c.code])])) }, 'CSV'),
          el('button', { class: 'link', onclick: () => { issued = null; renderRound(); } }, '닫기')),
        anon ? el('details', { class: 'slip-names', open: map ? '' : null }, el('summary', {}, map ? `쪽지에 학번·이름 ${map.size}명 넣음 (이 컴퓨터에서만)` : '쪽지에 학번·이름 넣기 (이 컴퓨터에서만)'),
          tip('붙여 넣은 학번·이름은 서버로 보내지 않습니다. 쪽지와 코드 대조표에만 들어가고, 이 창을 닫거나 새로 고치면 사라집니다.'),
          area, box,
          el('div', { class: 'row' }, el('button', { onclick: put }, '쪽지에 넣기'),
            map ? el('button', { class: 'link', onclick: () => { anonNames = null; applyAnonNames(); renderRound(); } }, '지우기') : null)) : null,
        el('p', { class: 'muted small slip-url' }, '접속 주소(모든 학생 같음): ', url)),
      el('p', { class: 'cut-note' }, '✂ 점선을 따라 잘라 한 명씩 나눠 주세요'), el('div', { class: 'slips' }, issued.map((c) => el('div', { class: 'slip' },
        el('div', { class: 'slip-text' }, el('div', { class: 'small' }, d.round.title), el('div', { class: 'slip-who' }, who(c)), el('div', { class: 'code' }, c.code)),
        el('div', { class: 'slip-qr', 'aria-hidden': 'true' })))));
    // QR은 모든 쪽지가 같다: 한 번만 받아 와 쪽지마다 베껴 넣는다
    fetch(`${base()}/qr.svg`).then((r) => (r.ok ? r.text() : '')).then((svg) => {
      const pic = svg ? new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement : null;
      if (!pic || pic.nodeName !== 'svg') return;
      for (const slot of card.querySelectorAll('.slip-qr')) slot.replaceChildren(document.importNode(pic, true));
    }).catch(() => { /* QR 없이도 쪽지는 쓸 수 있다 */ });
    return card;
  }

  /**
   * 겹치지 않게: 고른 모집에서 배정받은 프로그램(이름이 같은 것)은 그 학생이 다시 고르거나 배정받지 않는다.
   * 1학기·2학기처럼 같은 프로그램을 다시 여는 모집, 자유학기의 다른 시간대에 쓴다.
   */
  function avoidCard() {
    const picked = new Set(d.avoid.map((a) => a.id));
    if (!others.length && !picked.size) return null;
    const box = msgBox();
    const stepName = (r) => STEPS.find((s) => s[0] === r.status)[1];
    const rows = others.map((r) => [r, el('input', { type: 'checkbox', checked: picked.has(r.id) })]);
    return el('details', { class: 'card', open: picked.size > 0 }, el('summary', {}, picked.size ? `지난 모집과 겹치지 않게 · ${picked.size}개` : '지난 모집과 겹치지 않게'),
      el('p', { class: 'muted' }, '고른 모집에서 배정받은 프로그램은 같은 이름이면 그 학생에게서 빠집니다.'),
      picked.size ? el('div', { class: 'banner info' }, d.avoid.some((a) => !a.allocated) ? `지금 빠지는 조합 ${d.avoidCount}건 · 아직 배정 전인 모집은 배정할 때 반영됩니다` : `지금 빠지는 조합 ${d.avoidCount}건`) : null,
      rows.map(([r, c]) => el('label', { class: 'inline' }, c, `${r.title} · ${stepName(r)}`)),
      box,
      el('p', {}, el('button', { onclick: action(box, async () => { await api('PUT', `${base()}/avoid`, { ids: rows.filter(([, c]) => c.checked).map(([r]) => r.id) }); await refresh(); }) }, '저장')));
  }
  function qrCard() {
    const links = roundLinks();
    if (!links.some((l) => l[0] === linkPick)) linkPick = links[0][0];
    const img = el('img', { class: 'qr', alt: '학생 접속 QR' }), url = el('div', { class: 'url' }), hint = el('p', { class: 'muted small' });
    const big = el('button', { class: 'gray no-print', 'data-view': '1' }, '크게 보기');
    const seg = links.length > 1 ? el('div', { class: 'seg link-seg', role: 'group', 'aria-label': '보여 줄 QR 고르기', 'data-view': '1' }, links.map(([k, label]) => el('button', { type: 'button', 'data-k': k, onclick: () => { linkPick = k; draw(); } }, label))) : null;
    const draw = () => {
      const l = links.find((x) => x[0] === linkPick);
      img.src = l[4]; url.textContent = l[3]; hint.textContent = l[2];
      big.onclick = () => window.open(l[4], '_blank', 'noopener');
      if (seg) for (const b of seg.children) { const on = b.getAttribute('data-k') === linkPick; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); }
    };
    draw();
    const said = el('p', { class: 'copied', role: 'status', 'aria-live': 'polite' });
    const copy = el('button', { class: 'no-print link-copy', onclick: async () => {
      const ok = await copyText(links.find((x) => x[0] === linkPick)[3]);
      said.textContent = ok ? '학생 접속 주소를 복사했습니다 · 학급 단체방이나 알림장에 붙여 넣으세요' : '복사하지 못했습니다. 주소를 길게 눌러 복사해 주세요.';
      if (ok) { copy.textContent = '✓ 복사됨'; clearTimeout(copy.t); copy.t = setTimeout(() => { copy.textContent = '링크 복사'; }, 1800); }
    } }, '링크 복사');
    return el('section', { class: 'card link-share-card' }, el('h2', {}, d.round.status === 'PREP' ? '④ QR' : 'QR'), seg,
      el('div', { class: 'row' }, img,
        el('div', { class: 'grow' }, url, hint,
          d.round.authMode === 'PIN' && d.round.entryPin ? el('div', { class: 'pin' }, el('span', { class: 'muted' }, '입장 번호'), el('b', {}, d.round.entryPin)) : null,
          /^http:\/\/(localhost|127\.)/.test(d.joinUrl) ? el('div', { class: 'banner warn' }, '이 컴퓨터에서만 열리는 주소') : null,
          el('div', { class: 'row qr-actions' }, copy, big), said)));
  }

  // ───────── 접수 확인 ─────────
  const unresolved = () => d.students.filter((s) => !s.app);

  function statsCard() {
    const total = d.students.length, miss = unresolved().length;
    const proxy = d.students.filter((s) => s.app && s.app.enteredBy).length;
    // 「제출」「미제출」 칸을 누르면 아래 명단이 그쪽을 먼저 보여 준다(접수 중에는 명단 탭으로 옮겨 간다)
    const pick = (which, n, label) => el('button', { type: 'button', class: 'stat', 'aria-pressed': pendShow === which ? 'true' : 'false', title: label + ' 학생 명단 보기', onclick: () => {
      pendShow = which; tabAt.set('open' + d.round.id, 'pending'); renderRound();
      requestAnimationFrame(() => { const t = document.getElementById('pendList'); if (t) t.scrollIntoView({ block: 'start', behavior: 'smooth' }); });
    } }, el('b', {}, n), label);
    return el('section', { class: 'card plain' }, el('div', { class: 'stats' },
      // 숫자는 0부터 올라가는 효과 없이 확정값을 바로 보여 준다(올라가는 도중의 숫자를 실제 값으로 잘못 읽지 않게)
      el('div', { class: 'stat' }, el('b', {}, total), '전체'), pick('done', total - miss, '제출'),
      pick('miss', miss, '미제출'), el('div', { class: 'stat' }, el('b', {}, proxy), '교사 입력')));
  }

  let linkPick = 'school'; // 복사할 주소·보여 줄 QR: 학교 전체 신청 목록(기본) | 이 모집 바로가기
  /** 이 모집에서 학생에게 줄 수 있는 주소: [종류, 이름, 설명, 주소, QR 그림] */
  const roundLinks = () => {
    const out = [];
    if (schoolLink && schoolLink !== d.joinUrl && (!d.round.groupKey || d.round.solo)) out.push(['school', '학교 전체 신청 목록', '학생은 QR이나 이 주소 하나로 들어옵니다 · 모집을 새로 열어도 바뀌지 않습니다', schoolLink, '/api/teacher/school/qr.svg']);
    // 학생에게 주는 주소·QR은 하나뿐이어야 헷갈리지 않는다. 학교 공통 주소가 있으면 그것만 보여 주고, 없을 때(자유학기 묶음 등)만 이 모집의 주소를 쓴다
    if (!out.length) out.push(['round', '학생 접속 주소', '학생이 QR이나 이 주소로 들어옵니다', d.joinUrl, `${base()}/qr.svg`]);
    return out;
  };
  function openNext() {
    const box = msgBox();
    const miss = unresolved().length;
    const deadline = el('input', { type: 'datetime-local', id: 'openDeadline', value: toLocalInput(d.round.deadlineAt) });
    // 학생에게 줄 주소·QR·링크 복사는 아래 「QR」 탭 한 곳에 둔다
    const total = d.students.length, sent = total - miss;
    const meterBar = el('i', {});
    meterBar.style.width = (total ? Math.round((sent / total) * 100) : 0) + '%'; // 인라인 style 속성은 CSP가 막으므로 스크립트로 넣는다
    return el('section', { class: 'card next no-print' },
      // 마감 시각이 지나면 학생 쪽은 저절로 닫힌다. 교사가 '접수 마감'을 눌러야 다음 단계로 간다.
      d.round.deadlinePassed ? el('div', { class: 'banner warn' }, '마감 시각이 지났습니다 · 학생은 더 신청할 수 없습니다. ‘접수 마감’을 누르거나 마감 시각을 늦춰 주세요.') : null,
      el('div', { class: 'row' }, el('h2', { class: 'grow' }, (d.round.scheduled ? `시작 예약 ${fmtShort(d.round.openAt)}` : miss ? `제출 ${d.students.length - miss} / ${d.students.length}` : '전원 제출'),
          d.round.scheduled || !total ? null : el('span', { class: 'pct' }, `${Math.round((sent / total) * 100)}%`),
          d.round.deadlineAt ? el('span', { class: 'h2-sub' }, `마감 ${fmtShort(d.round.deadlineAt)}`) : null),
        el('button', { class: 'mini', onclick: refresh }, '새로 고침')),
      d.round.scheduled || !total ? null : el('div', { class: 'meter', role: 'progressbar', 'aria-label': '제출 현황', 'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': String(sent) }, meterBar),
      box,
      el('button', { class: 'primary big', onclick: action(box, async () => {
        // 방금 낸 학생이 빠지지 않게, 창을 띄우기 직전에 서버에서 다시 받는다(화면은 그대로 두고 숫자만)
        const fresh = await api('GET', base());
        const total = fresh.students.length, left = fresh.students.filter((x) => !x.app).length;
        await ask(left ? `미제출 ${left}명이 있습니다 (제출 ${total - left} / ${total}).\n마감 후에도 선생님이 대신 입력할 수 있습니다. 마감할까요?` : `접수를 마감할까요?\n${total}명 모두 제출했습니다.`);
        await api('POST', `${base()}/close`, {}); await refresh();
      }) }, '접수 마감'),
      // 접수를 멈추지 않고 마감 시각만 바꾼다(연장·당기기). 비우면 직접 마감할 때까지 받는다. 자주 쓰지 않으니 접어 둔다
      el('div', { class: 'next-aux' }, el('details', { class: 'fold flat', open: '' }, el('summary', {}, '마감 시각 바꾸기'),
        el('div', { class: 'row' }, el('div', { class: 'grow' }, deadline),
          el('button', { class: 'gray', onclick: action(box, async () => { await api('PUT', `${base()}/deadline`, { deadlineAt: fromLocalInput(deadline.value) }); await refresh(); }) }, '저장'))),
      // 이전 단계로: 접수를 멈추고 준비 단계로 돌아간다. 학생은 자기 신청을 볼 수만 있다.
      el('button', { class: 'link step-back', onclick: action(box, async () => {
        await ask('준비 단계로 돌아갈까요?\n접수를 멈춥니다. 학생은 자기 신청을 볼 수 있지만 고칠 수는 없습니다.\n명부·프로그램을 고친 뒤 다시 ‘접수 시작’을 누르면 이어서 받습니다. 이미 낸 신청은 그대로 남습니다.', '돌아가기');
        await api('POST', `${base()}/pause`, {}); await refresh();
      }) }, '← 준비 단계로 돌아가기')));
  }

  function closedNext() {
    const box = msgBox();
    const miss = unresolved().length;
    if (d.round.fcfs) {
      return el('section', { class: 'card next no-print' },
        el('h2', {}, miss ? `신청하지 않은 학생 ${miss}명` : '모두 신청했습니다'),
        d.round.solo ? null : el('p', {}, '배정은 묶음 화면에서 모든 시간대를 한 번에 합니다.'),
        box,
        d.round.solo ? el('button', { class: 'primary big', onclick: action(box, async () => {
          await ask(miss ? `배정할까요?\n학생이 잡은 자리는 그대로 확정하고, 신청하지 않은 ${miss}명은 남은 자리에 무작위로 배정합니다.\n‘공개’ 전에는 학생에게 보이지 않습니다.` : '배정할까요?\n학생이 잡은 자리를 그대로 확정합니다.\n‘공개’ 전에는 학생에게 보이지 않습니다.', '배정하기');
          await api('POST', `/api/teacher/groups/${d.round.groupKey}/allocate`, {});
          await refresh();
        }) }, '배정하기') : el('button', { class: 'primary big', onclick: () => { location.hash = ''; renderRounds(); } }, '모집 목록으로'),
        el('div', { class: 'row' }, el('button', { class: 'link step-back', onclick: action(box, async () => {
          await ask('접수를 다시 열까요?\n학생이 다시 자리를 잡고 바꿀 수 있습니다. 이미 잡은 자리는 그대로 남습니다.', '다시 열기');
          await api('POST', `${base()}/reopen`, {}); await refresh();
        }) }, '← 접수 중으로 돌아가기')));
    }
    return el('section', { class: 'card next no-print' },
      el('h2', {}, miss ? `미제출 ${miss}명` : '배정 준비 완료'),
      box,
      el('button', { class: 'primary big', onclick: action(box, async () => {
        // 미제출 학생이 있어도 배정할 수 있다. 그 학생들은 지망 단계에 참가하지 않고 남은 자리에 배정된다는 것을 먼저 알린다.
        await ask(miss
          ? `미제출 ${miss}명을 포함해 배정할까요?\n미제출 학생은 남은 자리에 무작위로 배정됩니다. 먼저 ‘대신 입력’으로 희망을 넣을 수도 있습니다.\n‘공개’ 전에는 학생에게 보이지 않습니다. 신청이 같으면 다시 배정해도 같은 결과가 나옵니다.`
          : '배정할까요?\n‘공개’ 전에는 학생에게 보이지 않습니다. 신청이 같으면 다시 배정해도 같은 결과가 나옵니다.', '배정하기');
        await api('POST', `${base()}/allocate`, { includeUnsubmitted: miss > 0 }); await refresh();
      }) }, '배정하기'),
      // 이전 단계로: 배정하기 전이면 접수 중이나 준비 단계로 바로 돌아갈 수 있다
      el('div', { class: 'row' },
        el('button', { class: 'link step-back', onclick: action(box, async () => {
          await ask('접수를 다시 열까요?\n학생이 다시 신청하고 고칠 수 있습니다. 이미 낸 신청은 그대로 남습니다.\n마감 시각은 지워지며, 다시 ‘접수 마감’을 눌러 닫습니다.', '다시 열기');
          await api('POST', `${base()}/reopen`, {}); await refresh();
        }) }, '← 접수 중으로 돌아가기')));
  }

  /** 학생이 낸 지망을 순위와 함께: "1지망 가 · 2지망 나 · 3지망 다". 선착순 · 1~3지망은 적어 낸 순서와 자리를 잡은 곳을 함께 보여 준다 */
  function prefLine(s, pName) {
    const chip = (rank, id, got) => el('span', { class: 'pref-chip' + (got ? ' on' : '') }, el('small', {}, rank), pName(id), got ? el('small', { class: 'got' }, '신청됨') : null);
    if (d.round.ranked) {
      const wish = s.app.wish && s.app.wish.length ? s.app.wish : null;
      return el('span', { class: 'pref-chips' }, wish ? wish.map((id, k) => chip(`${k + 1}지망`, id, id === s.app.prefs[0])) : chip('신청', s.app.prefs[0], true));
    }
    if (d.round.fcfs) return pName(s.app.prefs[0]);
    return el('span', { class: 'pref-chips' }, s.app.prefs.map((id, k) => chip(d.round.maxPrefs === 1 ? '1지망' : `${k + 1}지망`, id, false)));
  }
  let pendFilter = { grade: 0, cls: 0 }; // 미제출 목록에서 골라 보는 학년·반(0 = 모두)
  function pendingCard() {
    const box = msgBox();
    const miss = unresolved();
    const done = d.students.filter((s) => s.app);
    const pName = (id) => (d.programs.find((p) => p.id === id) || {}).name || '?';
    const rowOf = (s) => el('tr', {}, el('td', {}, sNo(s)), showNames() ? el('td', {}, vName(s)) : null,
      el('td', {}, s.app ? [s.app.kind === 'SUBMITTED' ? prefLine(s, pName) : String(s.app.note || '').startsWith('미제출') ? '미제출 → 남은 자리' : '희망 없음', s.app.enteredBy ? ` · ${s.app.enteredBy}` : null] : '미제출'),
      el('td', { class: 'no-print' }, el('div', { class: 'row' },
        el('button', { class: 'mini', onclick: () => proxyDialog(s) }, s.app ? '수정' : '대신 입력'),
        !s.app && d.round.allowNoPref ? el('button', { class: 'mini gray', onclick: () => noPrefDialog(s) }, '희망 없음') : null,
        ['CODE', 'ANON'].includes(d.round.authMode) ? el('button', { class: 'mini gray', onclick: action(box, async () => {
          await askRisky(`${sName(s)} 학생의 코드를 다시 발급할까요?\n이전 코드는 쓸 수 없게 됩니다.`);
          issued = (await api('POST', `${base()}/students/${s.id}/code`, {})).codes; await refresh();
        }) }, '코드 재발급') : null,
        // 기기 고정: 다른 기기에서 들어오려다 막힌 학생은 눈에 띄게, 풀어 주는 버튼은 접속한 학생에게만
        s.hasDevice ? el('button', { class: s.blockedAt ? 'mini danger' : 'mini gray', onclick: action(box, async () => {
          await ask(`${sName(s)} 학생의 기기 고정을 풀까요?\n다음에 처음 들어오는 기기가 새로 고정됩니다. 신청 내용은 그대로입니다.`);
          await api('POST', `${base()}/students/${s.id}/device-reset`, {}); await refresh();
        }) }, s.blockedAt ? '다른 기기 시도 · 기기 고정 해제' : '기기 고정 해제') : null,
        d.round.authMode === 'SCHOOL' ? el('button', { class: 'mini gray', onclick: () => codeSlipDialog(s) }, '코드 · 쪽지') : null)));
    const table = (list) => el('div', { class: 'table-wrap scroll-box' }, el('table', { class: showNames() ? 'cards' : 'cards slim' }, el('thead', {}, el('tr', {}, ['학번', '이름', '신청', ''].filter((h) => showNames() || h !== '이름').map((h) => el('th', {}, h)))), el('tbody', {}, list.map(rowOf))));
    /** 학생이 많을 때(60명 넘고 반이 둘 이상): 반마다 접어 두고 펼칠 때 그 반 줄만 그린다. 500명을 한꺼번에 그리지 않는다 */
    const LONG = 60;
    const byClass = (list, word, openFirst) => {
      const groups = new Map();
      for (const x of list) { const k = x.grade * 100 + x.class; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(x); }
      if (list.length <= LONG || groups.size < 2) return table(list);
      return el('div', { class: 'class-folds' }, [...groups].sort((a, b) => a[0] - b[0]).map(([k, rows], i) => {
        const fold = el('details', { class: 'class-fold' }, el('summary', {}, el('b', {}, k ? `${Math.floor(k / 100)}학년 ${k % 100}반` : '번호순'), ` · ${word} ${rows.length}명`));
        const fill = () => { if (fold.open && fold.children.length === 1) fold.append(table(rows)); };
        fold.addEventListener('toggle', fill);
        if (openFirst && i === 0) { fold.open = true; fill(); }
        return fold;
      }));
    };
    // 학년·반을 골라 그 반만 본다(고른 값은 화면을 새로 그려도 남는다)
    const grades = [...new Set(d.students.map((s) => s.grade))].sort((a, b) => a - b);
    if (pendFilter.grade && !grades.includes(pendFilter.grade)) pendFilter = { grade: 0, cls: 0 };
    const classes = () => [...new Set(d.students.filter((s) => !pendFilter.grade || s.grade === pendFilter.grade).map((s) => s.class))].sort((a, b) => a - b);
    if (pendFilter.cls && !classes().includes(pendFilter.cls)) pendFilter.cls = 0;
    const find = el('input', { type: 'search', value: pendFind, placeholder: showNames() ? '이름·학번 찾기' : '학번 찾기', 'aria-label': '학생 찾기', oninput: () => { pendFind = find.value; draw(); } });
    const inView = (s) => (!pendFilter.grade || s.grade === pendFilter.grade) && (!pendFilter.cls || s.class === pendFilter.cls) && sHit(s, pendFind.trim());
    const gSel = el('select', { 'aria-label': '학년', onchange: (e) => { pendFilter = { grade: Number(e.target.value), cls: 0 }; draw(); } });
    const cSel = el('select', { 'aria-label': '반', onchange: (e) => { pendFilter.cls = Number(e.target.value); draw(); } });
    const body = el('div', {});
    // 반별 미제출 인원: 어느 반에 알려야 하는지 한 줄로. 누르면 그 반만 본다(다시 누르면 전체)
    const chips = el('div', { class: 'miss-chips no-print', role: 'group', 'aria-label': '반별 미제출 인원' });
    const drawChips = () => {
      const by = new Map();
      for (const s of miss) { const k = s.grade * 100 + s.class; by.set(k, (by.get(k) || 0) + 1); }
      const keys = [...by.keys()].sort((a, b) => a - b), many = new Set(keys.map((k) => Math.floor(k / 100))).size > 1;
      // 반이 많으면(7개 이상) 단추 구름 대신 아래 「반」 고르기에 인원을 적는다(같은 일을 두 번 보여 주지 않게)
      chips.hidden = (keys.length < 2 && !pendFilter.cls) || keys.length > 6;
      chips.replaceChildren(...keys.map((k) => {
        const g = Math.floor(k / 100), c = k % 100, on = pendFilter.grade === g && pendFilter.cls === c;
        return el('button', { type: 'button', class: on ? 'chip on' : 'chip', 'aria-pressed': on ? 'true' : 'false', onclick: () => { pendFilter = on ? { grade: 0, cls: 0 } : { grade: g, cls: c }; draw(); } }, `${many ? g + '학년 ' : ''}${c}반 `, el('b', {}, `${by.get(k)}명`));
      }));
    };
    const draw = () => {
      drawChips();
      gSel.replaceChildren(el('option', { value: '0' }, '모든 학년'), ...grades.map((g) => el('option', { value: String(g), selected: g === pendFilter.grade }, `${g}학년`)));
      const missIn = (c) => miss.filter((s) => s.class === c && (!pendFilter.grade || s.grade === pendFilter.grade)).length;
      cSel.replaceChildren(el('option', { value: '0' }, '모든 반'), ...classes().map((c) => el('option', { value: String(c), selected: c === pendFilter.cls }, `${c}반 · ${missIn(c) ? '미제출 ' + missIn(c) + '명' : '다 냄'}`)));
      const m = miss.filter(inView), dn = done.filter(inView), all = d.students.filter(inView).length;
      const filtered = !!(pendFilter.grade || pendFilter.cls || pendFind.trim());
      if (pendShow === 'done') return body.replaceChildren(...[
        filtered ? el('p', { class: 'muted small pend-count' }, `${pendFilter.grade ? pendFilter.grade + '학년 ' : ''}${pendFilter.cls ? pendFilter.cls + '반 ' : ''}${pendFind.trim() ? `「${pendFind.trim()}」 ` : ''}· ${all}명 중 제출 ${dn.length}명`) : null,
        el('p', { class: 'pend-head' }, el('b', {}, `제출 ${dn.length}명`)),
        dn.length ? byClass(dn, '제출', true) : el('p', { class: 'muted small' }, filtered ? '여기에는 아직 낸 학생이 없습니다' : '아직 낸 학생이 없습니다'),
        el('details', {}, el('summary', {}, `미제출 ${m.length}명`), m.length ? byClass(m, '미제출', false) : null)].filter(Boolean));
      body.replaceChildren(...[
        filtered ? el('p', { class: 'muted small pend-count' }, `${pendFilter.grade ? pendFilter.grade + '학년 ' : ''}${pendFilter.cls ? pendFilter.cls + '반 ' : ''}${pendFind.trim() ? `「${pendFind.trim()}」 ` : ''}· ${all}명 중 미제출 ${m.length}명`) : null,
        m.length ? byClass(m, '미제출', true) : el('p', { class: 'muted small' }, pendFind.trim() ? (dn.length ? '찾는 학생은 이미 냈습니다 · 아래 「제출」에 있습니다' : '찾는 학생이 없습니다') : filtered ? '이 반은 모두 냈습니다' : '모두 냈습니다'),
        el('details', { open: pendFind.trim() && dn.length ? '' : null }, el('summary', {}, `제출 ${dn.length}명`), dn.length ? byClass(dn, '제출', !m.length) : null)].filter(Boolean));
    };
    draw();
    return el('section', { class: 'card', id: 'pendList' }, box, chips, // 제목은 탭 이름(미제출 N)이 대신한다
      el('div', { class: 'row pend-filter no-print' }, el('div', { class: 'grow pend-find' }, find), el('div', { class: 'pend-sel' }, gSel), el('div', { class: 'pend-sel' }, cSel)),
      teacher.codeOnly && d.round.authMode === 'SCHOOL' ? matchBar(() => renderRound(), true) : null,
      d.round.status === 'OPEN' ? el('p', { class: 'pend-links no-print' }, el('button', { class: 'link', onclick: () => classLinksDialog() }, '담임 선생님용 · 반별 현황 링크 복사')) : null,
      body);
  }

  /** 제목 줄. 준비 단계에서는 옆의 '이름 바꾸기'로 이름·학년도를 고친다(다른 곳에서 다시 적지 않는다) */
  function titleLine(title, year, grade, save, extra) {
    return el('div', { class: 'title-line' }, el('h1', {}, title), el('span', { class: 'state' }, gradeName(grade)), save ? el('button', { class: 'link no-print', onclick: () => {
      const name = el('input', { type: 'text', value: title, 'aria-label': '이름', maxlength: '40' });
      const y = el('input', { type: 'number', inputmode: 'numeric', value: String(year), 'aria-label': '학년도' });
      const g = gradeSelect(grade, 'editGrade');
      dialog('이름 · 대상 바꾸기', [el('label', {}, '이름'), name, el('label', {}, '대상 (학년 여러 개를 함께 고를 수 있습니다)'), g, el('label', {}, '학년도'), y], () => save(name.value, Number(y.value), Number(g.value)));
    } }, '이름 · 대상 바꾸기') : null, [].concat(extra || []).filter(Boolean));
  }
  function dialog(title, bodyNodes, onOk) {
    const box = msgBox();
    const dlg = el('dialog', {}, el('h2', {}, title), bodyNodes, box,
      el('div', { class: 'row' }, el('button', { class: 'gray', onclick: () => { dlg.close(); dlg.remove(); } }, '취소'),
        el('button', { class: 'primary grow', onclick: action(box, async () => { await onOk(); dlg.close(); dlg.remove(); await refresh(); }) }, '저장')));
    document.body.append(dlg);
    dlg.showModal();
  }

  function proxyDialog(s) {
    const blocked = new Set(d.restrictions.filter((r) => r.studentId === s.id).map((r) => r.programId));
    const options = d.programs.filter((p) => !blocked.has(p.id));
    const cur = s.app && s.app.kind === 'SUBMITTED' ? s.app.prefs : [];
    const sels = [0, 1, 2].slice(0, d.round.fcfs ? 1 : Math.min(3, options.length)).map((i) =>
      el('select', { 'aria-label': STAGE[i + 1] }, el('option', { value: '' }, i === 0 ? '선택' : '선택 안 함'), options.map((p) => el('option', { value: String(p.id), selected: cur[i] === p.id }, p.name))));
    const note = el('input', { type: 'text', placeholder: '예: 교실에서 직접 확인', 'aria-label': '확인 방법' });
    const requestId = newRequestId();
    dialog(sName(s), [sels.map((x, i) => el('div', { class: 'rank plain' }, el('span', { class: 'tag' }, d.round.fcfs ? '선택' : STAGE[i + 1]), x)),
      el('label', {}, '확인 방법 · 선택'), note], () =>
      api('POST', `${base()}/students/${s.id}/application`, { prefs: sels.map((x) => (x.value ? Number(x.value) : null)).filter((v, i) => !d.round.fcfs || i === 0), note: note.value, requestId, baseVersion: s.app ? s.app.version : 0 }));
  }

  function noPrefDialog(s) {
    const note = el('input', { type: 'text', placeholder: '예: 담임이 본인에게 확인', 'aria-label': '확인 근거' });
    const requestId = newRequestId();
    dialog(`${sName(s)} · 희망 없음 (남은 자리 배정)`, [el('label', {}, '확인 근거 · 기록됨'), note], () =>
      api('POST', `${base()}/students/${s.id}/no-preference`, { note: note.value, requestId, baseVersion: 0 }));
  }

  // ───────── 배정 검토 · 공개 ─────────
  /** 공개 뒤: 알림장·단체방에 붙여 넣을 안내 글을 복사한다(학교 공통 주소 · 확인 방법 · 열람 기간) */
  function noticeText() {
    const url = schoolLink && (!d.round.groupKey || d.round.solo) ? schoolLink : d.joinUrl;
    const byCode = ['SCHOOL', 'CODE', 'ANON'].includes(d.round.authMode);
    return [`[${d.round.title} 결과 안내]`, '배정 결과가 나왔습니다. 아래 주소(또는 학교 공통 QR)로 들어가 확인해 주세요.', '',
      `▶ 접속 주소: ${url}`,
      `▶ 확인 방법: ${byCode ? '배부받은 신청코드로 확인' : '학년·반·번호와 이름으로 확인'}`,
      d.round.viewUntil ? `▶ 확인 기간: ${fmtShort(d.round.viewUntil)}까지` : null].filter((x) => x !== null).join(String.fromCharCode(10));
  }
  function noticeCopy() {
    const said = el('p', { class: 'copied link-said', role: 'status', 'aria-live': 'polite' });
    const btn = el('button', { class: 'primary big', onclick: async () => {
      const ok = await copyText(noticeText());
      said.textContent = ok ? '안내 글을 복사했습니다 · 알림장이나 학급 단체방에 붙여 넣으세요' : '복사하지 못했습니다. 아래 글을 길게 눌러 복사해 주세요.';
      if (ok) { btn.textContent = '✓ 복사됨'; clearTimeout(btn.t); btn.t = setTimeout(() => { btn.textContent = '알림장 공지 복사'; }, 1800); }
    } }, '알림장 공지 복사');
    return el('div', { class: 'notice-copy' }, btn, said, popBtn('복사되는 글 보기', '알림장 공지', () => [el('pre', { class: 'notice-text' }, noticeText())]));
  }
  function reviewNext() {
    const box = msgBox();
    const published = d.round.status === 'PUBLISHED';
    const v = d.run.verification;
    const until = el('input', { type: 'datetime-local', id: 'viewUntil', value: toLocalInput(d.round.viewUntil) });
    // 먼저 보이는 것: 공개 여부, 배정 인원, 확인이 필요한 것. 그다음 프로그램별 표, 명단 확인, 공개 순서로 둔다
    const placed = d.students.filter((s) => s.result).length, total = d.students.length;
    const bad = v.checks.filter((c) => !c.ok);
    // 규칙 확인(위반 없음)과 별개로, 미신청 학생 수와 지망 반영률을 함께 보여 준다(규칙을 지킨 것이 곧 학생이 원하는 곳에 간 것은 아니므로)
    const stats = ReviewText.allocationStats(d.students, { fcfs: d.round.fcfs, maxPrefs: d.round.maxPrefs });
    const state = ReviewText.reviewState(stats, bad.length);
    const counts = new Map(d.programs.map((p) => [p.id, 0]));
    for (const s of d.students) if (s.result) counts.set(s.result.programId, (counts.get(s.result.programId) || 0) + 1);
    // 아래 「명단」 탭으로: 반별·프로그램별, 프로그램 이름을 눌렀으면 그 프로그램만 골라 둔다
    const toList = (by, pick) => () => {
      listBy = by; listPick = pick || null; tabAt.set('result' + d.round.id, 'list');
      renderRound();
      const target = document.querySelector('.tab-body');
      if (target) target.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    };
    const showMax = d.programs.some((p) => p.maxCapacity && p.maxCapacity !== p.target); // 목표 인원과 최대 정원이 다른 프로그램이 있을 때만 칸을 나눈다
    const table = el('div', { class: 'table-wrap' }, el('table', { class: 'fill-table' },
      el('thead', {}, el('tr', {}, el('th', {}, '프로그램'), el('th', { class: 'num' }, '배정'), el('th', { class: 'num' }, showMax ? '배정 인원' : '정원'), showMax ? el('th', { class: 'num' }, '최대 정원') : null)),
      el('tbody', {}, d.programs.map((p) => {
        const n = counts.get(p.id) || 0, cap = p.maxCapacity || p.target;
        const bar = el('i', {}); bar.style.width = Math.min(100, cap ? Math.round((n / cap) * 100) : 0) + '%';
        return el('tr', { class: n > cap ? 'over' : n >= cap ? 'full' : '' },
          el('td', {}, el('button', { type: 'button', class: 'cell-link', title: `${p.name} 명단 보기`, onclick: toList('program', String(p.id)) }, p.name),
            n > cap ? el('span', { class: 'fill-badge over' }, '초과') : n >= cap ? el('span', { class: 'fill-badge' }, '만석') : null,
            el('div', { class: 'fill-bar', 'aria-hidden': 'true' }, bar)),
          el('td', { class: 'num' }, el('b', {}, String(n))), el('td', { class: 'num' }, String(p.target)), showMax ? el('td', { class: 'num' }, String(cap)) : null);
      }))));
    return el('section', { class: 'card next no-print' },
      el('div', { class: 'row review-head' }, el('h2', { class: 'grow' }, published ? '공개 완료' : '배정 결과 확인'),
        el('span', { class: published ? 'state ok' : 'state todo' }, published ? '학생에게 공개됨' : '아직 비공개')),
      el('p', { class: 'muted small run-times' }, el('span', {}, `배정 ${fmtShort(d.run.createdAt)}`), published ? el('span', {}, ` · 공개 ${fmtShort(d.run.publishedAt)}`) : el('span', {}, ' · 아직 공개 전')),
      el('p', { class: 'review-sum' }, el('b', {}, `배정 완료 ${placed}명`), ` / 대상 ${total}명`,
        total - placed ? el('span', { class: 'need' }, ` · 미배정 ${total - placed}명`) : null,
        state.level === 'ok' ? ` · ${state.text}` : el('span', { class: state.level === 'bad' ? 'need' : 'caution' }, ` · ${state.text}`)),
      el('p', { class: 'review-stats', 'data-stats': '1' }, ReviewText.statsLine(stats)),
      stats.unsubmitted ? el('div', { class: 'banner warn review-warn', role: 'note' }, el('b', {}, '주의'), ' · ', ReviewText.unsubmittedNote(stats)) : null,
      el('p', { class: 'rules-title' }, ReviewText.rulesTitle(v.checks)),
      el('ul', { class: 'checks', 'aria-label': ReviewText.rulesTitle(v.checks) }, [...bad, ...v.checks.filter((c) => c.ok)].map((c) => el('li', { class: c.ok ? 'ok' : 'no', title: c.detail || '' }, ReviewText.ruleLabel(c)))),
      el('span', { class: 'q-wrap' }, qHelp(d.round.fcfs ? '배정 기준 · 먼저 신청한 순서로 자리 확정 · 신청하지 않은 학생은 남은 자리에 무작위' : (d.round.maxPrefs === 1 ? '배정 기준 · 1지망 하나만 받아, 정원을 넘으면 무작위 추첨 · 떨어지면 남은 자리 · 접수 시각은 영향 없음' : '배정 기준 · 1지망부터 차례로, 정원을 넘으면 무작위 추첨 · 떨어지면 2·3지망 → 남은 자리 · 접수 시각은 영향 없음'))),
      table,
      box,
      published ? noticeCopy() : el('button', { class: 'primary big', onclick: action(box, async () => {
        if (total - placed) throw new Error(`배정되지 않은 학생이 ${total - placed}명 있어 공개할 수 없습니다. 아래 「명단」에서 배정하거나 다시 배정해 주세요.`);
        if (bad.length) await askRisky(`확인이 필요한 항목이 ${bad.length}건 있습니다\n${bad.map((c) => '· ' + ReviewText.ruleLabel(c)).join('\n')}\n이대로 공개하면 학생에게 이 결과가 그대로 보입니다.`, '무시하고 공개', '돌아가서 확인');
        await ask('이 결과를 학생에게 공개할까요?\n학생이 바로 자기 배정 결과를 볼 수 있습니다.\n잘못 공개했다면 ‘공개 전으로 돌아가기’로 거둘 수 있지만, 이미 본 학생은 기억합니다.', '공개');
        await api('POST', `${base()}/publish`, { runId: d.run.id }); await refresh();
      }) }, '결과 공개'),
      // 학생이 결과를 볼 수 있는 기간. 비우면 기한 없이 볼 수 있다. 교사 화면의 명단은 기간과 상관없이 남는다.
      el('details', { class: 'fold flat', open: '' }, el('summary', {}, d.round.viewEnded ? '학생 열람 기간 · 지남' : '학생 열람 기간'),
        el('div', { class: 'row' }, el('div', { class: 'grow' }, until),
          el('button', { class: 'gray', onclick: action(box, async () => { await api('PUT', `${base()}/view-until`, { viewUntil: fromLocalInput(until.value) }); await refresh(); }) }, '저장'))),
      published ? [el('div', { class: 'row' }, el('button', { class: 'link step-back', onclick: action(box, async () => {
        await askRisky('이미 공개된 결과를 바꾸고, 학생이 본 결과가 바뀔 수 있습니다. 계속할까요?\n학생 화면에서 결과가 사라지고 ‘배정 검토’ 단계로 돌아갑니다. 배정 결과는 그대로 남아 다시 공개할 수 있습니다.', '공개 취소');
        await api('POST', `${base()}/unpublish`, {}); await refresh();
      }) }, '← 공개 전으로 돌아가기')),
      d.round.fcfs || d.round.solo ? null : el('details', { class: 'danger-zone pub-danger' }, el('summary', {}, '처음부터 다시 배정하기 (위험한 작업)'),
        tip('학생이 이미 결과를 봤을 수 있습니다. 꼭 필요할 때만 쓰세요. 한 명만 바꿀 때는 명단의 「변경」이 낫습니다.'),
        el('div', { class: 'row' }, el('button', { class: 'gray', onclick: action(box, async () => {
          await askRisky('이미 공개된 결과를 바꾸고, 학생이 본 결과가 바뀔 수 있습니다. 계속할까요?\n공개를 거두고 배정 결과를 지운 뒤 ‘접수 마감’으로 돌아갑니다. 그다음 「배정하기」를 다시 누릅니다.', '다시 배정하기');
          await api('POST', `${base()}/unpublish`, {}); await api('POST', `${base()}/unallocate`, {}); await refresh();
        }) }, '다시 배정하기')))] : d.round.solo ? el('div', { class: 'row' }, el('button', { class: 'link step-back', onclick: action(box, async () => {
          await ask('배정을 취소하고 접수 마감으로 돌아갈까요?\n무작위로 채운 자리만 지워집니다. 학생이 잡은 자리는 그대로 남습니다.', '배정 취소');
          await api('POST', `/api/teacher/groups/${d.round.groupKey}/unallocate`, {}); await refresh();
        }) }, '← 접수 마감으로 돌아가기')) : d.round.fcfs ? el('p', { class: 'muted' }, '배정 취소는 묶음 화면에서') : el('div', { class: 'row' },
        el('button', { class: 'link step-back', onclick: action(box, async () => {
          await askRisky('배정을 취소하고 접수 마감으로 돌아갈까요?\n지금 배정 결과는 지워집니다. 미제출로 배정했던 학생은 다시 미제출이 됩니다.\n신청이 바뀌지 않았다면 다시 배정해도 같은 결과가 나옵니다.', '배정 취소');
          await api('POST', `${base()}/unallocate`, {}); await refresh();
        }) }, '← 접수 마감으로 돌아가기')));
  }

  // 명단 파일: 엑셀·한글은 이 브라우저에서 만들고, PDF·CSV 는 서버가 만든다
  const FORMATS = [['xlsx', '엑셀 (.xlsx)'], ['pdf', 'PDF (.pdf)'], ['hwpx', '한글 (.hwpx)'], ['csv', 'CSV']];
  let exportFormat = 'xlsx';
  /** 명단 파일: 형식을 고르고 학급별·프로그램별로 받는다 */
  function rosterFileCard() {
    const box = msgBox();
    const draft = d.round.status === 'PUBLISHED' ? '' : ' (미확정)';
    return el('section', { class: 'card no-print' }, el('h2', {}, '명단'),
      el('div', { class: 'row export' },
        el('select', { id: 'exportFormat', 'aria-label': '파일 형식', onchange: (e) => { exportFormat = e.target.value; } },
          FORMATS.map(([value, label]) => el('option', { value, selected: value === exportFormat }, label))),
        el('button', { class: 'grow', onclick: action(box, () => exportRoster('class')) }, `학급별${draft}`),
        el('button', { class: 'grow', onclick: action(box, () => exportRoster('program')) }, `프로그램별${draft}`)),
      draft && !teacher.codeOnly ? tip('아직 공개 전이라 파일 이름과 제목에 (미확정)이 붙습니다. 「결과 공개」 뒤에 받으면 빠집니다.') : null,
      box);
  }
  async function exportRoster(by) {
    // 이름 저장 잠금: 받을 때마다 대조표를 골라 이 컴퓨터에서 이름을 맞춰 넣는다(서버로 보내지 않는다)
    const names = await pickNames();
    if (names === false) return;
    if (!names && (exportFormat === 'csv' || exportFormat === 'pdf')) {
      // 서버에 이름이 있는 학교: CSV·PDF 는 서버가 만든 파일을 그대로 받는다
      location.href = `${base()}/export?by=${by}${exportFormat === 'pdf' ? '&format=pdf' : ''}`;
      notice(`명단 ${exportFormat.toUpperCase()} 파일을 받는 중입니다 · ${/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) ? '내 파일(다운로드)' : '다운로드 폴더'}에서 여세요`);
      return;
    }
    const doc = await api('GET', `${base()}/export?by=${by}&format=json`);
    if (names) for (const r of doc.rows) r.name = names.get(sKey(r)) || '';
    if (exportFormat === 'xlsx') downloadBlob(`${doc.basename}.xlsx`, new Blob([RosterExport.buildXlsx(doc)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    else if (exportFormat === 'hwpx') downloadBlob(`${doc.basename}.hwpx`, new Blob([RosterExport.buildHwpx(doc)], { type: 'application/hwp+zip' }));
    else if (exportFormat === 'csv') {
      const head = by === 'class' ? ['학년', '반', '번호', '이름', '배정 프로그램', '장소/준비물'] : ['배정 프로그램', '장소/준비물', '학년', '반', '번호', '이름'];
      const cell = (v) => { const t = String(v == null ? '' : v); return /^[=+\-@\t\r]/.test(t) ? "'" + t : t; };
      const q = (v) => `"${cell(v).replace(/"/g, '""')}"`;
      const rows = doc.rows.map((r) => (by === 'class' ? [r.grade, r.class, r.number, r.name, r.program, r.place] : [r.program, r.place, r.grade, r.class, r.number, r.name]));
      downloadBlob(`${doc.basename}.csv`, new Blob(['\ufeff' + [head, ...rows].map((r) => r.map(q).join(',')).join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' }));
    } else {
      // PDF: 이름이 서버를 거치지 않도록 인쇄 창에서 「PDF로 저장」
      const sheet = el('div', { class: 'print-root att-print' }, RosterExport.groupRoster(doc.rows, doc.by).map((g) => el('div', { class: 'print-page' },
        el('h3', {}, `${doc.title} · ${g.name}${doc.draft ? ' (미확정)' : ''}`), g.note ? el('p', {}, g.note) : null,
        el('table', {}, el('thead', {}, el('tr', {}, g.head.map((h) => el('th', {}, h)))), el('tbody', {}, g.rows.map((r) => el('tr', {}, r.map((v) => el('td', {}, String(v == null ? '' : v))))))))));
      printSheet(sheet);
    }
    namedNote(names, doc.rows);
  }

  // ───────── 배정 뒤 고치기: 배정 바꾸기 · 전출 · 전입 ─────────
  const seatLabel = (p) => `${p.name} · ${d.students.filter((x) => x.result && x.result.programId === p.id).length}/${p.target}`;
  /** 한 학생의 배정을 바꾸거나, 전출 처리한다 */
  function editResult(s) {
    const box = msgBox();
    const count = (pid) => d.students.filter((x) => x.result && x.result.programId === pid).length;
    const capOf = (p) => (d.round.fcfs ? p.target : p.maxCapacity || p.target);
    const banned = (sid, pid) => d.restrictions.some((r) => r.studentId === sid && r.programId === pid);
    const pNameOf = (id) => (d.programs.find((p) => p.id === id) || {}).name || '?';
    const RANK = d.round.fcfs && !(d.round.ranked && s.app && s.app.wish && s.app.wish.length) ? ['선택'] : ['1지망', '2지망', '3지망'];
    // 이 학생이 낸 희망: 옮길 곳을 정할 때 참고한다
    const wrote = s.app && s.app.kind === 'SUBMITTED' ? (d.round.ranked && s.app.wish && s.app.wish.length ? s.app.wish : s.app.prefs) : [];
    const wish = wrote.length
      ? el('ul', { class: 'wish-list' }, wrote.map((pid, k) => el('li', { class: pid === s.result.programId ? 'on' : '' }, el('span', {}, RANK[k] || `${k + 1}지망`), el('b', {}, pNameOf(pid)), pid === s.result.programId ? el('small', {}, '지금 배정') : null)))
      : el('p', { class: 'muted small' }, s.app && String(s.app.note || '').startsWith('미제출') ? '신청하지 않아 남은 자리에 배정된 학생입니다' : s.app ? '희망 없음으로 낸 학생입니다' : '낸 희망이 없습니다');
    const sel = el('select', { 'aria-label': '배정 프로그램', onchange: () => drawSwap() }, d.programs.map((p) => el('option', { value: String(p.id), selected: p.id === s.result.programId, disabled: banned(s.id, p.id) && p.id !== s.result.programId }, seatLabel(p) + (count(p.id) >= capOf(p) && p.id !== s.result.programId ? ' · 만석' : '') + (banned(s.id, p.id) ? ' · 참여 제한' : ''))));
    const swapBox = el('div', { class: 'swap-box' });
    let partner = null; // 맞바꿀 학생(고르지 않으면 그냥 옮긴다)
    const drawSwap = () => {
      const pid = Number(sel.value);
      partner = null;
      if (pid === s.result.programId) return swapBox.replaceChildren();
      const p = d.programs.find((x) => x.id === pid), full = count(pid) >= capOf(p);
      const others = d.students.filter((x) => x.result && x.result.programId === pid).sort((a, b) => a.grade - b.grade || a.class - b.class || a.number - b.number);
      const pick = el('select', { 'aria-label': '맞바꿀 학생', onchange: () => { partner = pick.value ? Number(pick.value) : null; note(); } },
        el('option', { value: '' }, full ? '맞바꿀 학생 고르기' : '맞바꾸지 않고 옮기기'),
        others.map((x) => el('option', { value: String(x.id), disabled: banned(x.id, s.result.programId) }, sName(x) + (banned(x.id, s.result.programId) ? ' · 참여 제한' : ''))));
      const hint = el('p', { class: 'muted small' });
      const note = () => {
        hint.textContent = partner ? `${sName(d.students.find((x) => x.id === partner))} 학생이 「${pNameOf(s.result.programId)}」으로 옮겨 갑니다 · 두 프로그램의 인원은 그대로입니다`
          : full ? `「${p.name}」은 정원이 찼습니다 · 그 프로그램의 학생 한 명과 맞바꾸면 인원이 그대로입니다` : '그냥 옮기면 두 프로그램의 인원이 달라집니다 · 저장 뒤 자동 검증이 다시 확인합니다';
      };
      note();
      swapBox.replaceChildren(el('label', {}, '1:1 맞바꾸기'), pick, hint);
    };
    const close = () => { dlg.close(); dlg.remove(); };
    const dlg = el('dialog', { class: 'edit-result' }, el('h2', {}, sName(s)),
      el('label', {}, '낸 희망'), wish,
      el('label', {}, '배정 프로그램'), sel, swapBox, box,
      el('div', { class: 'row' }, el('button', { class: 'gray', onclick: close }, '취소'),
        el('button', { class: 'primary grow', onclick: action(box, async () => {
          const pid = Number(sel.value);
          let v = null;
          if (pid !== s.result.programId) {
            if (partner) v = (await api('POST', `${base()}/results/swap`, { a: s.id, b: partner })).verification;
            else {
              const p = d.programs.find((x) => x.id === pid);
              if (count(pid) >= capOf(p)) await ask(`「${p.name}」은 정원이 찼습니다.\n맞바꾸지 않고 옮기면 정원을 넘습니다. 그래도 옮길까요?`, '옮기기');
              await api('PUT', `${base()}/students/${s.id}/result`, { programId: pid });
            }
          }
          close();
          await refresh();
          // 고친 뒤 자동 검증을 다시 한 결과를 알려 준다
          const checks = d.run && d.run.verification ? d.run.verification.checks.filter((c) => !c.ok) : [];
          if (pid !== s.result.programId) notice(checks.length ? `바꿨습니다 · 확인 필요: ${checks.map(ReviewText.ruleLabel).join(', ')}` : '바꿨습니다 · 규칙 위반 없음(빠짐·중복 · 정원 · 참여 제한)');
        }) }, '저장')),
      el('div', { class: 'danger-zone' }, el('button', { class: 'link', onclick: action(box, async () => {
        await askRisky(`${sName(s)} 학생을 전출 처리할까요?\n명단과 배정 결과에서 빠지고, 이 학생의 신청 기록도 지워집니다.\n되돌릴 수 없습니다.`, '전출 처리');
        await api('POST', `${base()}/students/${s.id}/transfer-out`, {});
        close();
        await refresh();
      }) }, '전출 처리 · 명단에서 빼기')));
    document.body.append(dlg);
    dlg.showModal();
  }
  /** 개별 재발급 직후: 갖고 있던 대조표 파일과 서버 코드가 어긋났음을 알리고, 새 대조표를 받게 한다.
      이 창에 대조표가 열려 있지 않으면 받는 파일에는 이 창이 아는 코드만 들어가므로, 먼저 열어 합치는 길도 함께 둔다 */
  function bookChangedNote(after) {
    const opened = schoolNames.size > 0;
    const get = () => { downloadBlob('찜콩_학생_대조표.xlsx', matchBook([])); bookSaved = true; after(); };
    return el('div', { class: 'banner warn book-changed', role: 'alert' },
      el('b', {}, '대조표가 바뀌었어요. 새 대조표를 받아 두세요'),
      el('p', { class: 'small' }, opened ? '받는 파일에는 열어 둔 대조표에 이 학생의 새 코드를 합쳐 넣습니다. 예전 파일은 지워 주세요.'
        : `이 컴퓨터에는 대조표가 열려 있지 않아, 지금 받으면 이 창이 아는 코드 ${schoolCodes.size}명만 들어갑니다. 기존 대조표가 있으면 먼저 「대조표 열어 합치기」를 누르세요.`),
      el('div', { class: 'row' }, opened ? null : el('button', { class: 'gray', onclick: () => openMatchFile(after) }, '대조표 열어 합치기'),
        el('button', { class: 'primary grow', onclick: get }, opened ? '새 대조표 받기' : `새 코드만 담아 받기`)));
  }
  /** 코드를 잃어버린 학생: 이 창이 코드를 알면(대조표·방금 발급) 바로 보여 주고 쪽지 한 장을 찍는다. 모르면 대조표를 열거나 새로 발급한다 */
  let slipPulled = null;
  function codeSlipDialog(s) {
    if (!schoolCodes.has(sKey(s)) && slipPulled !== sKey(s)) { slipPulled = sKey(s); pullCodes().then(() => codeSlipDialog(s)); return; } // 보관된 코드를 먼저 읽는다(학생마다 한 번)
    const box = msgBox();
    const key = sKey(s), code = schoolCodes.get(key);
    const close = () => { dlg.close(); dlg.remove(); };
    const again = () => { close(); renderRound(); codeSlipDialog(s); };
    let body;
    if (code) {
      const qr = el('div', { class: 'slip-qr' });
      const slip = el('div', { class: 'slip one' }, el('div', { class: 'grow' }, el('div', { class: 'small' }, teacher.schoolName),
        el('div', { class: 'slip-who' }, `${s.grade}학년 ${s.class}반 ${s.number}번`), el('div', { class: 'code' }, code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code)), qr);
      api('POST', '/api/teacher/school/slip-qr', { codes: [code] }).then(({ svgs }) => {
        const pic = new DOMParser().parseFromString(svgs[0], 'image/svg+xml').documentElement;
        if (pic.nodeName === 'svg') qr.replaceChildren(document.importNode(pic, true));
      }).catch(() => { /* QR 없이도 코드는 보인다 */ });
      body = [slip, tip('쪽지의 QR을 찍거나, 학교 공통 주소에서 이 코드를 넣습니다'),
        freshCodes.get(key) === code && !bookSaved ? bookChangedNote(again) : null,
        el('div', { class: 'row' }, el('button', { class: 'gray', onclick: close }, '닫기'),
          el('button', { class: 'primary grow', onclick: () => { const sheet = el('div', { class: 'print-root' }, el('div', { class: 'slips' }, slip.cloneNode(true))); close(); printSheet(sheet); } }, '쪽지 1장 인쇄'))];
    } else {
      body = [el('p', {}, '이 창은 이 학생의 코드를 모릅니다.'),
        el('p', { class: 'small slip-help' }, '대조표 파일이 있으면 「대조표 열기」: 코드는 그대로 두고 쪽지만 다시 뽑습니다. 파일이 없을 때만 「새 코드 발급」: 예전 코드·쪽지는 못 쓰게 되고 대조표도 새로 받아야 합니다.'),
        box,
        el('div', { class: 'row' }, el('button', { class: 'gray', onclick: close }, '닫기'),
          el('button', { class: 'grow', onclick: () => openMatchFile(again) }, '대조표 열기'),
          teacher.admin ? el('button', { class: 'grow', onclick: action(box, async () => {
            await askRisky(`${sName(s)} 학생의 코드를 새로 발급할까요?\n예전 코드와 예전 쪽지는 쓸 수 없게 됩니다.`, '새 코드 발급');
            const out = await api('POST', '/api/teacher/school/codes', { mode: 'one', grade: s.grade, class: s.class, number: s.number });
            for (const c of out.codes) { schoolCodes.set(sKey(c), c.code); freshCodes.set(sKey(c), c.code); }
            bookSaved = false;
            again();
            notice('새 코드를 발급했습니다 · 대조표가 바뀌었어요. 새 대조표를 받아 두세요');
          }) }, '새 코드 발급') : null)];
    }
    const dlg = el('dialog', { class: 'code-slip' }, el('h2', {}, sName(s)), body);
    document.body.append(dlg);
    dlg.showModal();
  }
  /** 담임 선생님용 링크: 반마다 다른 주소. 로그인 없이 그 반의 제출률과 미제출 학번만 보인다 */
  async function classLinksDialog() {
    let links;
    try { links = (await api('GET', `${base()}/class-links`)).links; } catch (e) { return tell(e.message); }
    const close = () => { dlg.close(); dlg.remove(); };
    const many = new Set(links.map((l) => l.grade)).size > 1;
    const row = (l) => {
      const btn = el('button', { class: 'mini', onclick: async () => {
        const ok = await copyText(`[${d.round.title}] ${l.grade}학년 ${l.class}반 제출 현황(보기 전용)\n${l.url}`);
        btn.textContent = ok ? '✓ 복사됨' : '복사 실패';
        setTimeout(() => { btn.textContent = '링크 복사'; }, 1800);
      } }, '링크 복사');
      return el('li', {}, el('b', { class: 'grow' }, `${many ? l.grade + '학년 ' : ''}${l.class}반`, el('span', { class: 'muted small' }, ` · ${l.students}명`)), btn);
    };
    const dlg = el('dialog', { class: 'class-links' }, el('h2', {}, '반별 현황 링크'),
      tip('담임 선생님께 그 반의 링크만 보내세요. 로그인 없이 그 반의 제출률과 미제출 학번만 보입니다(이름·신청 내용·다른 반은 나오지 않고, 고칠 수 없습니다).'),
      el('ul', { class: 'class-link-list' }, links.map(row)),
      el('div', { class: 'row' }, el('button', { class: 'gray grow', onclick: close }, '닫기')));
    document.body.append(dlg);
    dlg.showModal();
  }
  /** 전입생을 명단에 더하고 프로그램에 바로 배정한다 */
  function transferIn() {
    const box = msgBox();
    const num = (label) => el('input', { type: 'text', inputmode: 'numeric', 'aria-label': label, placeholder: label, maxlength: '3' });
    const grade = num('학년'), cls = num('반'), number = num('번호');
    const name = el('input', { type: 'text', 'aria-label': '이름', placeholder: '이름', maxlength: '40' });
    const sel = el('select', { 'aria-label': '배정 프로그램' }, d.programs.map((p) => el('option', { value: String(p.id) }, seatLabel(p))));
    const close = () => { dlg.close(); dlg.remove(); };
    const dlg = el('dialog', {}, el('h2', {}, '전입생 추가'),
      el('div', { class: 'three' }, grade, cls, number), teacher.codeOnly ? null : name,
      el('label', {}, '배정 프로그램'), sel, box,
      el('div', { class: 'row' }, el('button', { class: 'gray', onclick: close }, '취소'),
        el('button', { class: 'primary grow', onclick: action(box, async () => {
          const r = await api('POST', `${base()}/transfer-in`, { grade: Number(grade.value), class: Number(cls.value), number: Number(number.value), name: name.value, programId: Number(sel.value) });
          close();
          await refresh();
          if (r.needCode) tell('명단에 넣었습니다\n이 학생은 아직 코드가 없습니다. 학교 설정의 전입생 칸에 학번을 적어 코드를 발급해 주세요.');
        }) }, '추가')));
    document.body.append(dlg);
    dlg.showModal();
  }

  function resultCards() {
    const counts = new Map(d.programs.map((p) => [p.id, 0]));
    const stages = { 1: 0, 2: 0, 3: 0, R: 0 };
    for (const s of d.students) { counts.set(s.result.programId, counts.get(s.result.programId) + 1); stages[s.result.stage]++; }
    const pName = (id) => d.programs.find((p) => p.id === id).name;
    const STAGE = d.round.fcfs ? { 1: '잡은 자리', R: '남은 자리' } : { 1: '1지망', 2: '2지망', 3: '3지망', R: '남은 자리' };
    // 남은 자리로 간 이유(교사 화면에만): 적어 낸 지망이 모두 찼는지, 아예 내지 않았는지
    const full = (id) => { const p = d.programs.find((x) => x.id === id); return p && counts.get(id) >= p.target; };
    const prefsOf = (s) => (s.app && s.app.kind === 'SUBMITTED' ? s.app.prefs : []).filter((id) => d.programs.some((p) => p.id === id));
    const why = (s) => {
      if (s.result.stage !== 'R') return '';
      const pf = prefsOf(s);
      if (!pf.length) return s.app && s.app.kind === 'NO_PREFERENCE_CONFIRMED' ? '지망 없음으로 확인' : '신청하지 않음';
      return pf.map((id, i) => `${i + 1}지망 ${(d.programs.find((p) => p.id === id) || {}).name}(${full(id) ? '마감' : '참여 제한·시간 겹침'})`).join(', ');
    };
    const stageTd = (s) => el('td', {}, STAGE[s.result.stage], s.result.stage === 'R' ? el('div', { class: 'why muted small' }, why(s)) : null);
    const leftover = d.round.fcfs ? [] : d.programs.map((p) => {
      const list = d.students.filter((s) => s.result.programId === p.id && s.result.stage === 'R');
      const allFull = list.filter((s) => prefsOf(s).length && prefsOf(s).every(full)).length;
      return { p, allFull, maxN: Math.max(1, ...list.map((s) => prefsOf(s).length)), none: list.filter((s) => !prefsOf(s).length).length, other: list.length - allFull - list.filter((s) => !prefsOf(s).length).length };
    }).filter((x) => x.allFull + x.none + x.other > 0);
    const whyCard = leftover.length ? el('section', { class: 'card why-card no-print', 'aria-label': '남은 자리 배정 이유' }, el('h2', {}, `남은 자리 배정 이유 · ${stages.R}명`),
      tip('선생님 화면에만 보입니다. 학생에게는 배정된 프로그램과 장소만 보입니다.'),
      el('ul', { class: 'why-list' }, leftover.map((x) => el('li', {}, [
        x.allFull ? `${x.maxN > 1 ? `1~${x.maxN}` : '1'}지망이 모두 찬 학생 ${x.allFull}명` : null,
        x.none ? `신청하지 않은 학생 ${x.none}명` : null,
        x.other ? `참여 제한·시간 겹침으로 지망에 못 간 학생 ${x.other}명` : null].filter(Boolean).join(' · ') + ' → ', el('b', {}, `남은 자리 중 ${x.p.name}`), '에 배정')))) : null;
    // 반별 또는 프로그램별로 묶어 본다. 고르기 칸에서 한 반·한 프로그램만 볼 수도 있다.
    const classes = [...new Map(d.students.map((s) => [`${s.grade}-${s.class}`, { key: `${s.grade}-${s.class}`, grade: s.grade, class: s.class }])).values()].sort((a, b) => a.grade - b.grade || a.class - b.class);
    const byNumber = (a, b) => a.grade - b.grade || a.class - b.class || a.number - b.number;
    const filter = el('select', { 'aria-label': '묶음 고르기', 'data-view': '1', onchange: () => drawRows() });
    const head = el('tr', {});
    const body = el('tbody', {});
    const tabs = el('div', { class: 'seg', role: 'group', 'aria-label': '묶어 보기', 'data-view': '1' }, [['class', '반별'], ['program', '프로그램별']].map(([value, label]) =>
      el('button', { type: 'button', 'data-by': value, onclick: () => { listBy = value; drawFilter(); drawRows(); } }, label)));
    const drawFilter = () => {
      for (const b of tabs.children) b.classList.toggle('on', b.getAttribute('data-by') === listBy);
      filter.replaceChildren(el('option', { value: '' }, listBy === 'class' ? '모든 반' : '모든 프로그램'), ...(listBy === 'class'
        ? classes.map((c) => el('option', { value: c.key }, `${c.grade}학년 ${c.class}반`))
        : d.programs.map((p) => el('option', { value: String(p.id) }, `${p.name} · ${counts.get(p.id)}/${p.target}`))));
      if (listPick && listBy === 'program') { filter.value = listPick; }
      listPick = null;
      head.replaceChildren(...(listBy === 'class' ? ['번호', '이름', '프로그램', '단계', ''] : ['학번', '이름', '단계', '']).filter((h) => showNames() || h !== '이름').map((h) => el('th', {}, h)));
    };
    const drawRows = () => {
      const f = filter.value;
      const cols = (listBy === 'class' ? 5 : 4) - (showNames() ? 0 : 1);
      // 이름이나 학번(1-2-3 또는 10203)으로 찾는다
      const q = find.value.trim();
      const hit = (s) => sHit(s, q);
      const change = (s) => el('td', {}, el('button', { class: 'mini gray', onclick: () => editResult(s) }, '변경'));
      const groups = listBy === 'class'
        ? classes.filter((c) => !f || c.key === f).map((c) => ({ name: c.grade === 0 && c.class === 0 ? '번호순' : `${c.grade}학년 ${c.class}반`, list: d.students.filter((s) => `${s.grade}-${s.class}` === c.key && hit(s)).sort(byNumber) }))
        : d.programs.filter((p) => !f || String(p.id) === f).map((p) => ({ name: p.name, list: d.students.filter((s) => s.result.programId === p.id && hit(s)).sort(byNumber) }));
      const shown = groups.filter((g) => !q || g.list.length);
      // 학생이 많으면(60명 넘고 묶음이 둘 이상) 묶음마다 접어 둔다. 처음에는 첫 묶음만 펼치고, 찾는 중에는 모두 펼친다
      const folding = !q && !f && shown.length > 1 && shown.reduce((a, g) => a + g.list.length, 0) > 60;
      if (folding && !shown.some((g) => openGroups.has(listBy + ':' + g.name)) && !openGroups.has(listBy + ':none')) openGroups.add(listBy + ':' + shown[0].name);
      const isOpen = (g) => !folding || openGroups.has(listBy + ':' + g.name);
      const toggle = (g) => () => { const k = listBy + ':' + g.name; if (openGroups.has(k)) openGroups.delete(k); else openGroups.add(k); openGroups.add(listBy + ':none'); drawRows(); };
      body.replaceChildren(...shown.flatMap((g) => [
        el('tr', { class: 'group' }, el('td', { colspan: String(cols) }, folding
          ? el('button', { type: 'button', class: 'group-toggle', 'data-view': '1', 'aria-expanded': String(isOpen(g)), onclick: toggle(g) }, el('b', {}, g.name), ` · ${g.list.length}명`)
          : [el('b', {}, g.name), ` · ${g.list.length}명`])),
        ...(isOpen(g) ? g.list : []).map((s) => listBy === 'class'
          ? el('tr', {}, el('td', {}, String(s.number)), showNames() ? el('td', {}, vName(s)) : null, el('td', {}, pName(s.result.programId)), stageTd(s), change(s))
          : el('tr', {}, el('td', {}, sNo(s)), showNames() ? el('td', {}, vName(s)) : null, stageTd(s), change(s)))]));
    };
    const find = el('input', { type: 'search', placeholder: showNames() ? '이름·학번 찾기' : '학번 찾기', 'aria-label': '학생 찾기', 'data-view': '1', oninput: () => drawRows() });
    drawFilter(); drawRows();
    return [
      el('section', { class: 'card plain' }, el('div', { class: 'stats' }, Object.entries(STAGE).map(([k, label]) => el('div', { class: 'stat' }, el('b', {}, stages[k]), label)))),
      d.round.authMode === 'ANON' ? anonMatchCard() : null,
      d.round.authMode === 'SCHOOL' ? schoolResultCard() : null,
      el('div', {}, whyCard, el('section', { class: 'card' }, el('h2', {}, '명단'), tabs, filter,
        el('div', { class: 'row' }, el('div', { class: 'grow' }, find), d.round.authMode === 'ANON' ? null : el('button', { class: 'gray no-print', onclick: () => transferIn() }, '전입생 추가')),
        el('div', { class: 'table-wrap scroll-box' }, el('table', { class: 'grouped' }, el('thead', {}, head), body)), el('p', { class: 'scroll-hint' }, '표가 넓으면 옆으로 밀어 볼 수 있어요')))];
  }
  let listBy = 'class'; // 명단 묶어 보기: 반별 | 프로그램별
  const openGroups = new Set(); // 명단에서 펼쳐 둔 묶음(학생이 많을 때만 접는다)
  let pendShow = 'miss'; // 명단에서 먼저 보여 줄 쪽(위 숫자 칸 「제출」「미제출」을 눌러 고른다)
  let pendFind = ''; // 접수 중 명단의 학생 찾기(화면을 새로 그려도 남는다)
  let listPick = null; // 명단 탭을 열 때 미리 골라 둘 프로그램(배정 검토 표에서 이름을 눌렀을 때)
  let listSeen = null; // 명단 확인 단추를 누른 배정(그 뒤에는 「결과 공개」를 강조한다. 누르지 않아도 공개할 수 있다)

  // ───────── 학교 설정: 학교 명단 · 가정통신문 · 생활기록부 이름 검사 · 개인정보 ─────────
  async function renderSchool() {
    closePreview();
    where = 'list';
    loadCodes(); await pullCodes(); keepCodes();
    const [{ students: everyone, trial }, settings, consent, { schoolUrl, school, rounds: myRounds, groups: myGroups = [] }] = await Promise.all([api('GET', '/api/teacher/school/roster'), api('GET', '/api/teacher/school/settings'), api('GET', '/api/teacher/school/consent'), api('GET', '/api/teacher/rounds')]);
    const byGrade = new Map();
    const students = everyone.filter((x) => !x.trial); // 체험용 가짜 학번(6학년)은 학교 명단 숫자에서 뺀다
    for (const x of students) byGrade.set(x.grade, (byGrade.get(x.grade) || 0) + 1);
    const box = msgBox();
    const guide = setupGuide(school, myRounds.length + myGroups.length, 'school');
    guiding = !!guide; // 첫 설정 중에는 안내가 가리키는 단추 하나만 강조한다
    // ① 학교 명단: 학기 초에 한 번. 모집마다 "학교 명단에서 고르기"로 대상만 고른다
    // 이름 저장 잠금 서버: 올린 명단에서 이름은 떼어 이 컴퓨터에만 두고, 학년·반·번호만 서버로 보낸다
    const saveNumbers = (csv) => {
      const rows = csv.split(/\r?\n/).slice(1).filter(Boolean).map((line) => { const c = line.split(','); return { grade: Number(c[0]), class: Number(c[1]), number: Number(c[2]), name: c.slice(3).join(',').replace(/^"|"$/g, '').replace(/""/g, '"') }; });
      for (const x of rows) if (x.name) schoolNames.set(sKey(x), x.name); // 이름은 여기서 떼어 이 창에만 둔다
      return api('PUT', '/api/teacher/school/numbers', { students: rows.map((x) => ({ grade: x.grade, class: x.class, number: x.number })) });
    };
    const rosterBox = rosterCard({ school: true, title: `${teacher.codeOnly ? '전교생 학번' : '학교 명단'} · ${students.length}명`, count: students.length, save: teacher.codeOnly ? saveNumbers : (csv) => api('PUT', '/api/teacher/school/roster', { csv }), done: () => renderSchool(), onMatch: (m) => { for (const [k, v] of m.codes) schoolCodes.set(k, v); },
      current: new Set(students.map(sKey)),
      afterSave: teacher.codeOnly && teacher.admin ? async () => { const out = await api('POST', '/api/teacher/school/codes', { mode: teacher.demo && !schoolCodes.size ? 'all' : 'missing' }); if (out.codes.length) { for (const c of out.codes) schoolCodes.set(sKey(c), c.code); schoolIssued = out.codes.map((c) => ({ ...c, fresh: true })); slipsAt = 'school'; bookSaved = false; } return out.codes.length; } : null,
      // 올려서 코드가 새로 나온 직후: 이름은 이 창에만 있으므로 대조표를 지금 저장하게 한다
      afterIssued: async (n) => {
        if (await issuedDialog([], n)) { const c = document.querySelector('.print-area'); if (c) c.scrollIntoView({ block: 'start' }); await printSlips(); }
        await renderSchool();
      },
      // 같은 명단을 다시 올렸을 때: 이 창이 코드를 알면 쪽지를 바로 띄운다. 체험 학교는 모르면 새로 만들어 띄운다(가상 자료)
      afterSame: teacher.codeOnly && teacher.admin ? async () => {
        const all = students.length > 0 && students.every((x) => schoolCodes.has(sKey(x)));
        if (teacher.demo && !all) {
          const out = await api('POST', '/api/teacher/school/codes', { mode: 'all' });
          schoolCodes = new Map(out.codes.map((c) => [sKey(c), c.code])); freshCodes = new Map(schoolCodes); keepCodes();
          schoolIssued = out.codes.map((c) => ({ ...c, fresh: true })); slipsAt = 'school'; bookSaved = false;
          return out.codes.length;
        }
        if (!all) return 0;
        schoolIssued = students.map((x) => ({ grade: x.grade, class: x.class, number: x.number, code: schoolCodes.get(sKey(x)), fresh: false })); slipsAt = 'school';
        return students.length;
      } : null,
      keepNames: teacher.codeOnly ? (list) => { for (const x of list) if (x.name) schoolNames.set(sKey(x), x.name); } : null });
    if (teacher.codeOnly) rosterBox.querySelector('h2').after(brief('명렬표(엑셀)를 올리면 학번만 등록됩니다.',
      '「대조표 양식 받기」로 받은 엑셀에 학년·반·번호·이름을 적어 올립니다. 가지고 있는 명렬표를 그대로 올려도 됩니다.',
      '이름은 이 컴퓨터에서 떼어 내고 학년·반·번호만 서버로 보냅니다. 떼어 낸 이름은 대조표(엑셀)를 만들 때만 쓰고, 이 창을 닫으면 사라집니다.',
      '학기 초에 한 번 등록하고 코드를 발급해 두면, 모집마다 대상 학생만 골라 씁니다.'));
    else if (!students.length) rosterBox.querySelector('h2').after(tip('학기 초에 한 번 넣어 두면, 모집마다 대상 학생만 골라 씁니다.'));
    if (students.length) rosterBox.querySelector('h2').after(el('p', { class: 'muted small' }, [...byGrade].sort((a, b) => a[0] - b[0]).map(([g, n]) => `${g}학년 ${n}명`).join(' · ')));
    if (students.length) rosterBox.append(el('div', { class: 'row card-aux' }, el('div', { class: 'grow' }), el('button', { class: 'link', onclick: action(box, async () => {
      await askRisky('학교 명단을 지울까요?\n이미 만든 모집의 명부는 그대로 남습니다.', '지우기');
      await api('POST', '/api/teacher/school/roster/clear', {}); await renderSchool();
    }) }, '명단 지우기')));
    // ② 가정통신문
    const today = new Date();
    const inp = (ph, value = '') => el('input', { type: 'text', placeholder: ph, 'aria-label': ph, value });
    const no = inp('호수 (예: 2026-12)'), dept = inp('담당부서'), tel = inp('전화'), date = inp('날짜', `${today.getFullYear()}. ${today.getMonth() + 1}. ${today.getDate()}.`);
    const q = () => new URLSearchParams({ no: no.value, dept: dept.value, tel: tel.value, date: date.value }).toString();
    const notice = el('section', { class: 'card' }, el('h2', {}, '가정통신문'),
      el('div', { class: 'row' }, el('div', { class: 'grow' }, no), el('div', { class: 'grow' }, dept), el('div', { class: 'grow' }, tel), el('div', { class: 'grow' }, date)),
      // PDF 는 바로 인쇄, 한글(.hwpx)은 열어서 문구를 고쳐 쓴다
      el('div', { class: 'notice-row' }, el('b', { class: 'grow' }, '개인정보 수집·이용 동의서'),
        el('button', { class: 'mini', onclick: () => { location.href = `/api/teacher/notice/consent?${q()}&format=hwpx`; } }, '한글 (.hwpx)'),
        el('button', { class: 'mini gray', onclick: () => { location.href = `/api/teacher/notice/consent?${q()}`; } }, 'PDF')),
      el('div', { class: 'notice-row' }, el('b', { class: 'grow' }, '신청 안내문 · QR'),
        el('button', { class: 'mini', onclick: () => { location.href = `/api/teacher/notice/apply?${q()}&format=hwpx`; } }, '한글 (.hwpx)'),
        el('button', { class: 'mini gray', onclick: () => { location.href = `/api/teacher/notice/apply?${q()}`; } }, 'PDF')),
      tip('신청 안내문에는 학교 공통 QR과, 준비·접수 중인 모집의 신청 날짜·시간이 자동으로 들어갑니다.'));
    // ③ 생활기록부 이름 검사
    const rec = el('input', { type: 'checkbox', checked: settings.recordNames });
    const record = el('section', { class: 'card' }, el('h2', {}, '생활기록부 이름 검사'),
      el('label', { class: 'choice' }, rec, el('span', {}, el('b', {}, '프로그램 이름의 영문을 막기'))),
      brief('생활기록부 기재요령에 맞춰 영문 이름을 막습니다.', '2026 학교생활기록부 기재요령: 문자는 한글로. 영문은 CEO·PD·UCC·IT·POP·CF·TV·PAPS·SNS·PPT·AI 같은 일반화된 명사만 씁니다.', '학업성적관리위원회 심의를 거쳤다면 끕니다.'),
      el('p', {}, el('button', { class: 'gray', onclick: action(box, async () => { await api('PUT', '/api/teacher/school/settings', { recordNames: rec.checked }); await tell(rec.checked ? '검사를 켰습니다' : '검사를 껐습니다'); }) }, '저장')));
    // ④ 개인정보·계정
    const account = el('section', { class: 'card' }, el('h2', {}, '개인정보 · 계정'),
      el('div', { class: 'row' },
        el('button', { class: 'gray', onclick: () => privacyDialog().catch((e) => tell(e.message)) }, '개인정보 처리방침'),
        el('button', { class: 'gray', onclick: () => changePassword() }, '비밀번호 바꾸기'),
        el('button', { class: 'gray', onclick: () => issueRecovery().catch((e) => tell(e.message)) }, '복구 코드 새로 받기')));
    // ⑤ 개인정보 동의: 정한 학년 이상은 학생 본인 온라인 동의, 그 아래는 보호자 종이 동의서를 교사가 체크
    const recOf = new Map(consent.records.map((r) => [`${r.grade}-${r.class}-${r.number}`, r]));
    const kOf = (x) => `${x.grade}-${x.class}-${x.number}`;
    const statusOf = (x) => {
      const r = recOf.get(kOf(x));
      if (!r || r.name.replace(/s/g, '') !== x.name.replace(/s/g, '')) return '미확인';
      if (!r.agreed) return '거부';
      if (r.kind === 'PAPER') return '종이 동의';
      return consent.selfGrade > 0 && x.grade >= consent.selfGrade ? '본인 동의' : '미확인';
    };
    const on = el('input', { type: 'checkbox', checked: consent.on });
    const selfSel = el('select', { 'aria-label': '본인 동의 학년' }, [[0, '모두 보호자 종이 동의서'], [1, '1학년 이상 본인 동의'], [2, '2학년 이상 본인 동의'], [3, '3학년 이상 본인 동의']].map(([v, l]) => el('option', { value: String(v), selected: consent.selfGrade === v }, l)));
    const summary = [...new Set(students.map((x) => x.grade))].sort((a, b) => a - b).map((g) => {
      const c = { '본인 동의': 0, '종이 동의': 0, '거부': 0, '미확인': 0 };
      for (const x of students.filter((y) => y.grade === g)) c[statusOf(x)]++;
      return el('div', { class: 'notice-row' }, el('b', { class: 'grow' }, `${g}학년`), el('span', { class: 'muted' }, Object.entries(c).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(' · ')));
    });
    const consentCard = el('section', { class: 'card' }, el('h2', {}, '개인정보 동의'),
      el('label', { class: 'choice' }, on, el('span', {}, el('b', {}, '신청 전에 동의 확인'), el('span', { class: 'muted' }, '동의가 확인되지 않은 학생은 신청할 수 없습니다. 만 14세 미만은 보호자 동의가 필요합니다.'))),
      el('div', { class: 'row' }, el('div', { class: 'grow' }, selfSel), el('button', { class: 'primary', onclick: action(box, async () => { await api('PUT', '/api/teacher/school/consent/settings', { on: on.checked, selfGrade: Number(selfSel.value) }); await renderSchool(); await tell(on.checked ? '동의 확인을 켰습니다' : '동의 확인을 껐습니다'); }) }, '저장')),
      students.length ? summary : el('p', { class: 'muted small' }, '학교 명단을 넣으면 학년별 동의 현황을 볼 수 있습니다.'),
      students.length ? el('p', {}, el('button', { class: 'primary', onclick: () => pickFromSchool(async (chosen) => {
        try { await api('PUT', '/api/teacher/school/consent/paper', { keys: chosen.map(kOf) }); await renderSchool(); } catch (e) { box.replaceChildren(fail(e)); }
      }, { raw: true, allowEmpty: true, title: '종이 동의서 받은 학생', okLabel: '저장', help: '보호자가 서명한 동의서를 받은 학생을 체크합니다. 체크를 풀면 종이 동의 기록이 지워집니다.',
        preselected: consent.records.filter((r) => r.kind === 'PAPER' && r.agreed).map(kOf), note: (x) => statusOf(x) }).catch((e) => box.replaceChildren(fail(e))) }, '종이 동의서 받은 학생 체크')) : null);
    const staff = teacher.admin ? await teachersCard(box) : el('div', { class: 'banner info school-note' }, brief('학교 전체 설정은 관리자 선생님만 바꿉니다.', '학교 명단·동의·처리방침이 여기에 해당합니다. 내 모집은 내가(같은 부서 선생님과 함께) 관리합니다.'));
    const kept = students.filter((x) => x.name).length; // 예전에 올려 서버에 남아 있는 이름
    const locked = teacher.codeOnly ? el('div', { class: 'banner info school-note' }, brief('학생 이름은 서버에 저장하지 않습니다.',
      PRIVACY_FACT,
      '서버에는 학번·코드(암호화)·신청 및 배정 정보를 저장합니다. 학생 이름은 서버에 저장하지 않고, 내려받을 때 교사 PC의 대조표와 브라우저 안에서 합칩니다.',
      teacher.autoDeleteDays ? `결과를 발표한 모집은 ${teacher.autoDeleteDays}일 뒤 자동으로 지워집니다(모집 화면 아래에서 모집마다 끌 수 있습니다).` : null),
      teacher.admin ? null : matchBar(() => renderSchool().catch((e) => tell(e.message)), true)) : null; // 관리자는 아래 「③ 대조표(이 컴퓨터)」 카드에서 연다
    const have = students.filter((x) => x.hasCode).length;
    const cols = (...cards) => el('div', { class: 'school-cols' }, cards.filter(Boolean));
    const noRoster = el('section', { class: 'card' }, el('h2', {}, `${teacher.codeOnly ? '전교생 학번' : '학교 명단'} · ${students.length}명`), el('p', { class: 'muted' }, '명단은 관리자 선생님이 등록합니다.'));
    const wipe = teacher.codeOnly && kept && teacher.admin ? el('div', { class: 'banner warn' }, `예전에 올린 이름 ${kept}명이 서버의 학교 명단에 남아 있습니다. `,
      el('button', { class: 'mini', onclick: action(box, async () => {
        await askRisky(`학교 명단에 남은 이름 ${kept}명을 서버에서 지웁니다. 학번과 코드는 그대로입니다.\n이름이 필요하면 먼저 명렬표를 따로 가지고 있는지 확인해 주세요.`, '이름 지우기');
        await api('PUT', '/api/teacher/school/numbers', { students: students.map((x) => ({ grade: x.grade, class: x.class, number: x.number })) }); await renderSchool();
      }) }, '서버에서 이름 지우기')) : null;
    mount(root, topBar(true), el('div', { class: 'school-page' }, el('div', { class: 'title-row' }, el('h1', {}, '학교 설정'),
      schoolBack ? el('button', { class: 'link back-link', onclick: () => { const id = schoolBack.id; schoolBack = null; openRound(id); } }, `「${schoolBack.title}」 모집으로 돌아가기`) : null), box,
      guide, locked, wipe,
      tabs([
        { id: 'students', label: `학생 · 코드 ${have}/${students.length}`, done: true, node: el('div', {}, readyCard(students), schoolIssued && slipsAt === 'school' ? schoolSlipsCard(schoolUrl, students) : null, cols(teacher.admin ? rosterBox : noRoster, students.length ? schoolCodesCard(students) : el('section', { class: 'card' }, el('h2', {}, '학생 코드'), el('p', { class: 'muted' }, '학번을 먼저 등록하면 학생마다 코드를 발급할 수 있습니다.'))), teacher.admin && teacher.codeOnly && !teacher.demo ? trialCard(trial || { count: 0, claimed: 0, claimOn: false }, box) : null) },
        { id: 'staff', label: '선생님', done: true, node: el('div', {}, staff) },
        { id: 'papers', label: '동의 · 가정통신문', done: true, node: cols(notice, teacher.codeOnly ? null : consentCard) },
        { id: 'etc', label: '검사 · 계정', done: true, node: cols(record, account) },
      ], { key: 'school', plain: true })));
  }

  /** 관리자: 초대 코드 만들기, 선생님 목록, 부서 정하기(같은 부서끼리 모집을 함께 본다), 내보내기 */
  let inviteShown = null; // 방금 만든 초대 코드(이 화면을 벗어나면 다시 볼 수 없다)
  async function teachersCard(box) {
    const data = await api('GET', '/api/teacher/school/teachers');
    const depts = [...new Set(data.teachers.map((x) => x.dept).filter(Boolean))];
    const rows = data.teachers.map((x) => {
      const dept = el('input', { type: 'text', value: x.dept, maxlength: '20', placeholder: '부서 없음', 'aria-label': `${x.name} 선생님의 부서`, list: 'dept-list' });
      return el('tr', {}, el('td', { class: 'staff-name' }, el('b', {}, x.name), x.admin ? el('span', { class: 'state ok' }, '관리자') : null, x.me ? el('span', { class: 'muted small' }, ' (나)') : null),
        el('td', { class: 'muted staff-id', 'data-label': '아이디' }, x.loginId), el('td', { class: 'staff-rounds' }, `모집 ${x.rounds}`),
        el('td', { class: 'staff-dept', 'data-label': '부서' }, el('div', { class: 'dept-cell' }, dept, el('button', { class: 'mini gray', onclick: action(box, async () => { await api('PUT', `/api/teacher/school/teachers/${x.id}/dept`, { dept: dept.value }); await renderSchool(); }) }, '저장'))),
        el('td', { class: 'staff-out' }, x.admin || x.me || teacher.demo || x.viaFreesem ? null : el('button', { class: 'mini gray', title: '비밀번호도 복구 코드도 잊은 선생님께 임시 비밀번호를 만들어 줍니다', onclick: () => resetTeacherPassword(x).catch((e) => tell(e.message)) }, '비밀번호 초기화'), x.admin ? null : el('button', { class: 'mini danger', onclick: action(box, async () => {
          await askRisky(`${x.name} 선생님을 내보낼까요?\n이 선생님의 모집은 관리자에게 넘어오고, 바로 로그인이 끊깁니다.`, '내보내기');
          await api('POST', `/api/teacher/school/teachers/${x.id}/remove`, {}); await renderSchool();
        }) }, '내보내기')));
    });
    return el('section', { class: 'card' }, el('h2', {}, `선생님 · ${data.teachers.length}명`),
      brief('같은 학교 선생님은 모집을 함께 봅니다.', '부서를 나눠 적으면 같은 부서끼리만 봅니다(관리자는 모두 봅니다).', '선생님이 비밀번호와 복구 코드를 모두 잊었으면 「비밀번호 초기화」로 임시 비밀번호를 만들어 드립니다.'),
      el('datalist', { id: 'dept-list' }, depts.map((d) => el('option', { value: d }))),
      el('div', { class: 'table-wrap' }, el('table', { class: 'staff-table' }, el('thead', {}, el('tr', {}, ['이름', '아이디', '', '부서', ''].map((h) => el('th', {}, h)))), el('tbody', {}, rows))),
      inviteShown ? inviteCodeBox(inviteShown) : null,
      el('div', { class: 'row' },
        el('button', { class: 'primary', onclick: action(box, async () => {
          if (data.invite) await askRisky('새 초대 코드를 만들면 예전 코드는 쓸 수 없게 됩니다.\n계속할까요?');
          inviteShown = (await api('POST', '/api/teacher/school/invite', {})).code; await renderSchool();
        }) }, data.invite ? '초대 코드 새로 만들기' : '선생님 초대 코드 만들기'),
        data.invite ? el('button', { class: 'gray', onclick: action(box, async () => { await api('POST', '/api/teacher/school/invite/off', {}); inviteShown = null; await renderSchool(); }) }, '초대 끄기') : null,
        data.invite ? el('span', { class: 'muted small' }, `초대 켜짐 · ${fmtShort(data.invite.at)}에 만든 코드`) : el('span', { class: 'muted small' }, '초대 꺼짐')));
  }

  /** 방금 만든 초대 코드: 코드나 「복사」를 한 번 누르면 복사되고, 복사되었다고 알려 준다 */
  /** 글자를 클립보드에 복사한다. https 가 아니어서 막히면 예전 방법으로 한 번 더 해 본다 */
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* 아래 방법으로 */ }
    const ta = el('textarea', { class: 'copy-helper', readonly: '', 'aria-hidden': 'true' }); ta.value = text;
    document.body.append(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
  function inviteCodeBox(code) {
    const said = el('span', { class: 'copied', role: 'status', 'aria-live': 'polite' });
    const copy = async () => {
      const ok = await copyText(code);
      said.textContent = ok ? '복사되었습니다' : '복사하지 못했습니다. 코드를 길게 눌러 복사해 주세요.';
      if (ok) notice('초대 코드가 복사되었습니다');
    };
    return el('div', { class: 'pin invite-pin' }, el('span', { class: 'muted' }, '초대 코드'),
      el('button', { type: 'button', class: 'invite-code', title: '눌러서 복사', 'aria-label': `초대 코드 ${code} 복사`, onclick: copy }, code),
      el('button', { type: 'button', class: 'mini', onclick: copy }, '복사'), said,
      el('span', { class: 'muted small' }, '지금만 볼 수 있어요. 첫 화면의 「기존 학교에 합류」에 넣습니다.'));
  }

  /** 학교 명단에서 대상 학생 고르기: 학년 → 반 → 학생을 접고 펴며 체크하거나, 이름·학번으로 찾는다 */
  async function pickFromSchool(onPick, opts = {}) {
    const { students } = opts.students ? { students: opts.students } : await api('GET', '/api/teacher/school/roster'); // opts.students: 이 모집의 명부처럼 정해 준 목록에서 고른다
    if (!students.length) throw new Error(opts.students ? '명부가 비어 있습니다. 명부에서 학생을 먼저 골라 주세요.' : '학교 명단이 비어 있습니다. 위쪽 "학교 설정"에서 먼저 명단을 넣어 주세요.');
    if (teacher.codeOnly) for (const x of students) x.name = ''; // 이름은 화면에 띄우지 않는다
    const key = (x) => `${x.grade}-${x.class}-${x.number}`;
    const known = new Set(students.map(key));
    const picked = new Set((opts.preselected || []).filter((k) => known.has(k))); // 전에 골라 둔 학생은 체크된 채로 연다
    const open = new Set();
    // 일부만 고른 학년·반은 펼쳐서, 누가 체크되어 있는지 바로 보이게 한다
    for (const g of new Set(students.map((x) => x.grade))) {
      const gm = students.filter((x) => x.grade === g), gp = gm.filter((x) => picked.has(key(x))).length;
      if (!gp || gp === gm.length) continue;
      open.add(`g${g}`);
      for (const c of new Set(gm.map((x) => x.class))) { const cm = gm.filter((x) => x.class === c), cp = cm.filter((x) => picked.has(key(x))).length; if (cp && cp !== cm.length) open.add(`c${g}-${c}`); }
    }
    const grades = [...new Set(students.map((x) => x.grade))].sort((a, b) => a - b);
    const classesOf = (g) => [...new Set(students.filter((x) => x.grade === g).map((x) => x.class))].sort((a, b) => a - b);
    const inClass = (g, c) => students.filter((x) => x.grade === g && x.class === c).sort((a, b) => a.number - b.number);
    const find = el('input', { type: 'search', placeholder: showNames() ? '이름·학번 찾기' : '학번 찾기', 'aria-label': '학생 찾기' });
    const list = el('div', { class: 'tree' });
    const count = el('b', {}, '0명');
    const hit = (x) => { const v = find.value.trim(); return !v || x.name.includes(v) || key(x).includes(v) || `${x.grade}${String(x.class).padStart(2, '0')}${String(x.number).padStart(2, '0')}`.includes(v); };
    const box3 = (members, label, extra) => {
      const all = members.length && members.every((x) => picked.has(key(x)));
      const some = members.some((x) => picked.has(key(x)));
      const cb = el('input', { type: 'checkbox', checked: all, 'aria-label': label, onchange: () => { for (const x of members) cb.checked ? picked.add(key(x)) : picked.delete(key(x)); draw(); } });
      cb.indeterminate = some && !all;
      return cb;
    };
    const draw = () => {
      const searching = !!find.value.trim();
      const rows = [];
      for (const g of grades) {
        const gm = students.filter((x) => x.grade === g && hit(x));
        if (!gm.length) continue;
        const gOpen = searching || open.has(`g${g}`);
        rows.push(el('div', { class: 'tree-row lv0' }, box3(gm, `${g}학년 전체`),
          el('button', { class: 'tree-toggle', 'aria-expanded': String(gOpen), onclick: () => { open.has(`g${g}`) ? open.delete(`g${g}`) : open.add(`g${g}`); draw(); } }, `${gOpen ? '▾' : '▸'} ${g}학년`),
          el('span', { class: 'muted' }, `${gm.length}명`)));
        if (!gOpen) continue;
        for (const c of classesOf(g)) {
          const cm = inClass(g, c).filter(hit);
          if (!cm.length) continue;
          const cOpen = searching || open.has(`c${g}-${c}`);
          rows.push(el('div', { class: 'tree-row lv1' }, box3(cm, `${g}학년 ${c}반 전체`),
            el('button', { class: 'tree-toggle', 'aria-expanded': String(cOpen), onclick: () => { open.has(`c${g}-${c}`) ? open.delete(`c${g}-${c}`) : open.add(`c${g}-${c}`); draw(); } }, `${cOpen ? '▾' : '▸'} ${c}반`),
            el('span', { class: 'muted' }, `${cm.length}명`)));
          if (!cOpen) continue;
          for (const x of cm) rows.push(el('label', { class: 'tree-row lv2' }, box3([x], x.name || `${x.grade}학년 ${x.class}반 ${x.number}번`), el('span', {}, `${x.number}번 ${x.name}`), opts.note && opts.note(x) ? el('span', { class: 'muted' }, opts.note(x)) : null));
        }
      }
      list.replaceChildren(...(rows.length ? rows : [el('p', { class: 'muted' }, '찾는 학생이 없습니다')]));
      count.textContent = `${picked.size}명`;
      ok.disabled = !picked.size && !opts.allowEmpty;
    };
    find.addEventListener('input', draw);
    const close = () => { dlg.close(); dlg.remove(); };
    const ok = el('button', { class: 'primary grow', onclick: () => {
      const chosen = students.filter((x) => picked.has(key(x)));
      close();
      if (opts.raw) onPick(chosen); else onPick([['학년', '반', '번호', '이름'], ...chosen.map((x) => [x.grade, x.class, x.number, x.name])]);
    } }, opts.okLabel || '불러오기');
    const dlg = el('dialog', { class: 'confirm pick-dlg', 'aria-label': '학교 명단에서 고르기' }, el('h2', {}, opts.title || '대상 학생 고르기'), opts.help ? tip(opts.help) : null, find, list,
      el('div', { class: 'row' }, el('span', { class: 'grow muted' }, '고른 학생 ', count), el('button', { class: 'gray', onclick: close }, '취소'), ok));
    dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); close(); });
    document.body.append(dlg);
    draw();
    dlg.showModal();
  }

  /** 미리 배정: 정해 둔 학생은 그 프로그램에 확정(다른 프로그램은 고를 수 없다) */
  function preassignCard() {
    const box = msgBox();
    let items = (d.preassign || []).map((x) => ({ ...x }));
    const sName2 = (id) => { const x = d.students.find((y) => y.id === id); return x ? sName(x) : '?'; };
    const pName2 = (id) => (d.programs.find((p) => p.id === id) || {}).name || '?';
    const list = el('div', {});
    const draw = () => list.replaceChildren(...(items.length ? items.map((it, i) => el('div', { class: 'row pre-row' },
      el('span', { class: 'grow' }, `${sName2(it.studentId)} → `, el('b', {}, pName2(it.programId))),
      el('button', { class: 'mini gray', onclick: () => { items.splice(i, 1); draw(); } }, '빼기'))) : [el('p', { class: 'muted small' }, '미리 배정한 학생이 없습니다')]));
    const prog = el('select', { 'aria-label': '프로그램' }, d.programs.map((p) => el('option', { value: String(p.id) }, p.name)));
    // 프로그램을 고르고 「학생 고르기」: 명부에서 체크한 학생이 그 프로그램에 미리 배정된다(이미 넣은 학생은 체크된 채로 열려 고칠 수 있다)
    const keyOf = (x) => `${x.grade}-${x.class}-${x.number}`;
    const add = () => {
      const pid = Number(prog.value);
      if (!pid) return box.replaceChildren(el('div', { class: 'banner bad' }, '프로그램을 먼저 만들어 주세요'));
      box.replaceChildren();
      const byId = new Map(d.students.map((x) => [x.id, x]));
      const elsewhere = new Map(items.filter((it) => it.programId !== pid).map((it) => [it.studentId, pName2(it.programId)]));
      pickFromSchool((chosen) => {
        const ids = new Set(chosen.map((x) => x.id));
        items = items.filter((it) => it.programId !== pid && !ids.has(it.studentId)); // 이 프로그램은 체크한 학생으로 바꾸고, 다른 프로그램에 있던 학생은 옮긴다
        for (const x of chosen) items.push({ studentId: x.id, programId: pid });
        draw();
      }, { raw: true, allowEmpty: true, students: d.students.map((x) => ({ ...x })), title: `${pName2(pid)} · 미리 배정할 학생`, okLabel: '정하기',
        preselected: items.filter((it) => it.programId === pid && byId.has(it.studentId)).map((it) => keyOf(byId.get(it.studentId))),
        note: (x) => (elsewhere.has(x.id) ? `지금 ${elsewhere.get(x.id)}` : '') }).catch((e) => box.replaceChildren(fail(e)));
    };
    draw();
    return el('section', {}, el('h3', {}, '미리 배정'),
      tip('정해 둔 학생(예: 운동부)은 그 프로그램에 확정됩니다. 접수가 시작되면 바로 자리가 잡힙니다.'),
      list,
      el('div', { class: 'row pre-add' }, el('div', { class: 'grow' }, prog), el('button', { class: 'gray', onclick: add }, '학생 고르기')),
      box,
      el('p', {}, el('button', { class: 'primary', onclick: action(box, async () => {
        // 이미 직접 낸 학생을 미리 배정하면 그 신청이 덮어써진다. 저장 전에 한 번 더 묻는다
        const over = items.map((it) => d.students.find((x) => x.id === it.studentId)).filter((x, i) => x && x.app && x.app.kind === 'SUBMITTED' && !x.app.enteredBy && x.app.prefs[0] !== items[i].programId);
        if (over.length) await ask(`이미 직접 신청한 학생이 ${over.length}명 있습니다.\n${over.slice(0, 8).map(sName).join(', ')}${over.length > 8 ? ' …' : ''}\n\n미리 배정으로 저장하면 이 학생이 낸 신청은 지워지고 미리 배정한 프로그램으로 바뀝니다. 계속할까요?`, '덮어쓰고 저장');
        await tellReset(await api('PUT', `${base()}/preassign`, { items })); await refresh();
      }) }, '미리 배정 저장')));
  }

  /** 체험 학교의 가상 이름(학생마다 늘 같다) */
  const fakeName = (s) => { const i = (s.class - 1) * 31 + s.number; return '김이박최정강조윤장임한오서신권황안송류전'[(i * 7) % 20] + ['하늘', '바다', '서연', '민준', '지우', '도윤', '하은', '예준', '수아', '시우', '지호', '서윤', '주원'][(i * 5 + s.class) % 13]; };
  /** 자유학기 출석부: 수업마다 엑셀 한 파일. 모두 받으면 「1기/주제1/」 폴더로 묶는다. 이름은 이 컴퓨터에서만 넣는다 */
  // ── 자유학기 운영 사이트 연동 ──
  const sentAt = (iso) => new Date(iso).toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  /** 마지막 전송 결과: 됐는지, 언제, 받는 쪽이 한 말, 반영하지 못한 학생 */
  const freesemResult = (x) => [
    el('div', { class: 'banner ' + (x.ok ? 'ok' : 'bad'), role: x.ok ? 'status' : 'alert' }, x.text),
    x.preview && x.ok ? el('p', { class: 'muted small' }, '확인만 했습니다. 자유학기 사이트에는 아직 아무것도 들어가지 않았습니다.') : null,
    !x.preview && x.at ? el('p', { class: 'muted small' }, sentAt(x.at) + ' · ' + (x.auto ? '공개할 때 자동 전송' : '직접 보냄') + ' · ' + x.rows + '건') : null,
    (x.warnings || []).length ? el('ul', { class: 'link-warn' }, x.warnings.map((t) => el('li', {}, t))) : null,
    (x.notes || []).length ? el('details', { class: 'link-notes flat', open: true }, el('summary', {}, '자유학기 사이트에 이렇게 들어갑니다'), el('ul', {}, x.notes.map((t) => el('li', {}, t))), el('p', { class: 'muted small' }, '요일·교시가 자유학기 사이트 [반 · 시간표]와 다르면 그쪽 시간표가 이대로 바뀝니다.')) : null,
    x.failed.length ? el('details', { class: 'link-failed flat', open: true }, el('summary', {}, (x.ok ? '반영하지 못한 ' : '고칠 것 ') + x.failed.length + '건'), el('ul', {}, x.failed.map((t) => el('li', {}, t)))) : null];
  /** 묶음 카드 아래 한 줄: 연결했는지, 공개할 때 저절로 나간 전송이 됐는지 바로 보인다. 공개 직후에는 전송이 끝날 때까지 몇 번 다시 본다 */
  function freesemNote(key, open, published) {
    const box = el('div', { class: 'link-note' });
    const show = (d) => {
      if (!d.available) return;
      const line = (cls, text) => box.replaceChildren(el('button', { class: 'link ' + cls, onclick: open }, text));
      if (d.last) line(d.last.ok ? 'ok' : 'bad', (d.last.ok ? '자유학기 사이트로 보냄 · ' : '자유학기 사이트로 보내지 못함 · ') + sentAt(d.last.at));
      else if (!d.linked) line('', '자유학기 사이트에 아직 연결하지 않았습니다');
      else line('', published ? '자유학기 사이트로 보내는 중…' : '자유학기 사이트 연결됨');
    };
    const load = () => api('GET', '/api/teacher/groups/' + key + '/freesem').then((d) => { show(d); return d; }).catch(() => null);
    load().then((d) => {
      if (!d || !d.linked || !published) return;
      const before = d.last ? d.last.at : '';
      let n = 0; // 공개하면 몇 초 뒤 저절로 나간다: 결과가 새로 찍힐 때까지 지켜본다
      const again = () => { if (!box.isConnected || ++n > 8) return; load().then((x) => { if (!x || !x.last || x.last.at === before) setTimeout(again, 5000); }); };
      if (!d.last || Date.now() - new Date(d.last.at).getTime() < 60000) setTimeout(again, 5000);
    });
    return box;
  }
  /** 제목 옆 열쇠: 연동 키는 여기 한 곳에서만 넣는다. 연결되어 있으면 초록 */
  function freesemKeyBtn() {
    if (!teacher.freeSemester || teacher.demo) return null;
    const b = el('button', { type: 'button', id: 'fsKeyBtn', class: 'key-btn no-print', hidden: true, 'aria-label': '자유학기 사이트 연동 키', title: '자유학기 사이트 연동 키', onclick: () => freesemKeyDialog() }, el('span', { class: 'icon-key', 'aria-hidden': 'true' }));
    api('GET', '/api/teacher/freesem').then((d) => { if (!d.available) return; b.hidden = false; if (d.keySet) { b.classList.add('on'); b.title = '자유학기 사이트 연결됨'; } }, () => {});
    return b;
  }
  async function freesemKeyDialog() {
    let link;
    try { link = await api('GET', '/api/teacher/freesem'); } catch (e) { return tell(e.message); }
    if (!link.available) return tell('이 학교에서는 자유학기 사이트 연동을 쓸 수 없습니다');
    const box = msgBox(), body = el('div', {});
    const close = () => { dlg.close(); dlg.remove(); renderRounds(); };
    const url = el('input', { type: 'text', inputmode: 'url', id: 'fsUrl', value: link.url || '', placeholder: 'https://freesem.vercel.app', maxlength: '200', autocomplete: 'off' });
    const keyIn = el('input', { type: 'password', id: 'fsKey', placeholder: link.keySet ? '바꿀 때만 다시 넣습니다' : 'fs_ 로 시작하는 키', maxlength: '60', autocomplete: 'off' });
    const save = el('button', { id: 'fsSave', class: 'primary grow', onclick: action(box, async () => {
      const r = await api('PUT', '/api/teacher/freesem', { url: url.value, key: keyIn.value.trim() || undefined });
      link = { ...link, url: r.url, keySet: true };
      keyIn.value = ''; keyIn.placeholder = '바꿀 때만 다시 넣습니다';
      draw();
      box.replaceChildren(el('div', { class: 'banner ok', role: 'status' }, '연결되었습니다' + (r.school ? ' · ' + r.school : '') + (r.year ? ' ' + r.year + '학년도' : '')));
    }) }, '저장 · 연결 확인');
    const cut = el('button', { id: 'fsCut', class: 'link', onclick: action(box, async () => {
      await ask('자유학기 사이트 연결을 끊을까요?\n저장한 연동 키를 지웁니다. 이미 보낸 배정은 자유학기 사이트에 그대로 남습니다.', '연결 끊기');
      await api('POST', '/api/teacher/freesem/delete', {});
      link = { ...link, url: '', keySet: false };
      url.value = ''; keyIn.placeholder = 'fs_ 로 시작하는 키';
      draw();
    }) }, '연결 끊기');
    const draw = () => body.replaceChildren(...[
      link.keySet ? el('p', { class: 'link-on' }, el('b', {}, '연결됨'), ' ' + link.url) : null,
      !link.canEdit ? (link.keySet ? null : el('p', { class: 'banner warn' }, '학교 관리자 선생님이 먼저 연결해야 합니다.')) : [
        el('label', { for: 'fsUrl' }, '자유학기 사이트 주소'), url,
        el('label', { for: 'fsKey' }, '연동 키'), keyIn],
      box,
      el('div', { class: 'row' }, el('button', { class: 'gray', onclick: close }, '닫기'), link.canEdit ? save : null),
      link.canEdit && link.keySet ? el('div', { class: 'key-cut' }, cut) : null].flat().filter(Boolean));
    const dlg = el('dialog', { class: 'confirm stack link-dlg key-dlg', 'aria-label': '자유학기 사이트 연동 키' }, el('h2', {}, '자유학기 사이트 연동 키'), body);
    dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); close(); });
    draw(); document.body.append(dlg); dlg.showModal();
    if (link.canEdit) (link.url ? keyIn : url).focus();
  }
  async function freesemDialog(key, at = {}) {
    let info, link;
    try { [info, link] = await Promise.all([api('GET', '/api/teacher/groups/' + key + '/freesem'), api('GET', '/api/teacher/freesem')]); } catch (e) { return tell(e.message); }
    if (!info.available) return tell('이 학교에서는 자유학기 사이트 연동을 쓸 수 없습니다');
    if (!link.keySet) return freesemKeyDialog(); // 연동 키는 제목 옆 열쇠 한 곳에서만 넣는다
    const close = () => { dlg.close(); dlg.remove(); renderRounds(); };
    const box = msgBox(), result = el('div', { id: 'fsResult' }, info.last ? freesemResult(info.last) : null);
    const body = el('div', {});
    const send = (mode) => action(box, async () => {
      result.replaceChildren(el('p', { class: 'muted', role: 'status' }, mode === 'preview' ? '자유학기 사이트에 물어보는 중… (서버가 쉬고 있었다면 1분쯤 걸립니다)' : '보내는 중… (서버가 쉬고 있었다면 1분쯤 걸립니다)'));
      let r;
      try { r = await api('POST', '/api/teacher/groups/' + key + '/freesem', mode === 'preview' ? { mode } : {}); } catch (e) { result.replaceChildren(); throw e; }
      result.replaceChildren(...freesemResult({ ...r, at: new Date().toISOString() }).filter(Boolean));
    });
    const draw = () => body.replaceChildren(...[
      el('p', { class: 'link-on' }, el('b', {}, '연결됨'), ' ' + link.url),
      link.keySet ? el('div', { class: 'row link-go' },
        el('button', { id: 'fsPreview', class: 'gray', title: '자유학기 사이트에 아무것도 남기지 않고, 어떻게 들어갈지만 봅니다', onclick: send('preview') }, '미리 확인'),
        el('button', { id: 'fsSend', class: 'primary big', title: at.published ? '찜콩 기준으로 맞춥니다. 찜콩에 없는 배정은 자유학기 사이트에서 빠집니다' : '학생에게 공개하기 전에 자유학기 사이트로 보냅니다. 학생 화면에는 아직 보이지 않습니다', onclick: send('apply') }, '지금 보내기')) : null,
      box, result].filter(Boolean));
    const dlg = el('dialog', { class: 'confirm stack link-dlg', 'aria-label': '자유학기 사이트로 보내기' }, el('h2', {}, '자유학기 사이트로 보내기'),
      body, el('div', { class: 'row' }, el('button', { class: 'gray', onclick: close }, '닫기')));
    dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); close(); });
    draw(); document.body.append(dlg); dlg.showModal();
  }

  /** 배정 결과를 화면에서 본다(공개 전에도): 수업마다 몇 명이 들어갔는지, 학생마다 무엇을 받았는지. 이름은 나오지 않는다(학번만) */
  async function resultDialog(key, files) {
    let data, link;
    try { [data, link] = await Promise.all([api('GET', `/api/teacher/groups/${key}/table`), api('GET', `/api/teacher/groups/${key}/freesem`).catch(() => null)]); } catch (e) { return tell(e.message); }
    if (!data.lessons.length) return tell('아직 배정된 시간대가 없습니다');
    if (files && link && link.available && link.linked) files = files.filter((b) => b.id !== 'fsXlsx'); // 같은 일을 하는 단추를 둘 두지 않는다
    const dayAt = (t) => '월화수목금토일'.indexOf(t[0]) * 100 + parseInt(t.slice(1), 10);
    const cohorts = [...new Set(data.lessons.map((x) => x.cohort))].sort();
    const span = (c) => { const v = [...new Set(data.lessons.filter((x) => x.cohort === c).map((x) => x.class))].sort((a, b) => a - b); return v.length > 1 && v[v.length - 1] - v[0] === v.length - 1 ? `${v[0]}~${v[v.length - 1]}반` : `${v.join('·')}반`; };
    const slotKey = (x) => `${x.term}|${x.time}|${x.area}`;
    let tab = 0, cohort = cohorts[0], fCls = null, fTerm = null, q = ''; // 걸러 보기: 반 · 기 · 찾는 말(번호 또는 프로그램 이름)
    const body = el('div', { class: 'res-body' });
    const draw = () => {
      const inCohort = data.lessons.filter((x) => x.cohort === cohort);
      const classes = [...new Set(inCohort.map((x) => x.class))].sort((a, b) => a - b), terms = [...new Set(inCohort.map((x) => x.term))].sort((a, b) => a - b);
      if (fCls !== null && !classes.includes(fCls)) fCls = null;
      if (fTerm !== null && !terms.includes(fTerm)) fTerm = null;
      const pick = (label, list, cur, set, name) => (list.length > 1 ? el('div', { class: 'lf-group res-pick', role: 'group', 'aria-label': label }, [null, ...list].map((v) => el('button', { type: 'button', class: 'lf' + (v === cur ? ' on' : ''), 'aria-pressed': String(v === cur), onclick: () => { set(v); draw(); } }, v === null ? '전체' : name(v)))) : null);
      const head = el('div', { class: 'res-head' },
        el('div', { class: 'seg', role: 'group', 'aria-label': '보기' }, ['수업별 인원', '학생별 배정'].map((t, k) => el('button', { type: 'button', class: tab === k ? 'on' : '', 'aria-pressed': tab === k ? 'true' : 'false', onclick: () => { tab = k; draw(); } }, t))),
        cohorts.length > 1 ? el('div', { class: 'seg', role: 'group', 'aria-label': '반 묶음' }, cohorts.map((v) => el('button', { type: 'button', class: cohort === v ? 'on' : '', 'aria-pressed': cohort === v ? 'true' : 'false', onclick: () => { cohort = v; draw(); } }, span(v)))) : null);
      const find = el('input', { type: 'search', id: 'resFind', class: 'res-find', 'aria-label': '찾기', placeholder: tab === 1 ? '번호 · 프로그램 찾기' : '프로그램 찾기', value: q, autocomplete: 'off' });
      const filters = el('div', { class: 'res-filters' }, tab === 1 ? pick('반', classes, fCls, (v) => { fCls = v; }, (v) => `${v}반`) : null, pick('기', terms, fTerm, (v) => { fTerm = v; }, (v) => `${v}기`), find);
      const sum = el('p', { class: 'muted res-sum' }), wrap = el('div', { class: 'table-wrap res-wrap' });
      const paint = () => {
        const word = q.trim().toLowerCase(), mine = inCohort.filter((x) => fTerm === null || x.term === fTerm);
        const slots = [...new Set(mine.map(slotKey))].map((k) => { const [term, time, area] = k.split('|'); return { k, term: Number(term), time, area }; }).sort((a, b) => a.term - b.term || dayAt(a.time) - dayAt(b.time) || a.area.localeCompare(b.area));
        let table, shown;
        if (tab === 0) {
          const rows = slots.flatMap((sl) => { const by = new Map(); for (const x of mine.filter((y) => slotKey(y) === sl.k)) { if (!by.has(x.program)) by.set(x.program, { ...x, n: 0 }); by.get(x.program).n++; } return [...by.values()].filter((x) => !word || x.program.toLowerCase().includes(word)).sort((a, b) => a.program.localeCompare(b.program, 'ko')).map((x, k, all) => ({ sl, x, first: k === 0, span: all.length })); });
          shown = `수업 ${rows.length}개`;
          table = el('table', { class: 'res-table' }, el('thead', {}, el('tr', {}, ['기', '요일·교시', '영역', '프로그램', '장소', '정원', '배정'].map((t) => el('th', {}, t)))),
            el('tbody', {}, rows.map(({ sl, x, first, span: n }) => el('tr', { class: first ? 'res-first' : '' }, first ? [el('td', { rowspan: String(n) }, `${sl.term}기`), el('td', { rowspan: String(n) }, sl.time), el('td', { rowspan: String(n) }, sl.area)] : null,
              el('td', {}, x.program), el('td', {}, x.place || ''), el('td', { class: 'num' }, String(x.capacity)), el('td', { class: 'num ' + (x.n > x.capacity ? 'over' : x.n === x.capacity ? 'full' : '') }, `${x.n}명`)))));
        } else {
          const st = new Map();
          for (const x of mine) { if (fCls !== null && x.class !== fCls) continue; const k = `${x.grade}-${x.class}-${x.number}`; if (!st.has(k)) st.set(k, { x, cells: new Map() }); st.get(k).cells.set(slotKey(x), x.program); }
          const num = /^\d+$/.test(word) ? Number(word) : null; // 숫자만 적으면 번호로, 글자면 프로그램 이름으로 찾는다
          const hit = (p) => !!word && num === null && String(p || '').toLowerCase().includes(word);
          const list = [...st.values()].filter(({ x, cells }) => !word || (num !== null ? x.number === num : [...cells.values()].some(hit))).sort((a, b) => a.x.grade - b.x.grade || a.x.class - b.x.class || a.x.number - b.x.number);
          shown = `학생 ${list.length}명`;
          table = el('table', { class: 'res-table by-student' }, el('thead', {}, el('tr', {}, el('th', {}, '학번'), slots.map((sl) => el('th', {}, `${sl.term}기 ${sl.time}`, el('span', {}, sl.area))))),
            el('tbody', {}, list.map(({ x, cells }) => el('tr', {}, el('td', { class: 'res-id' }, `${x.class}반 ${x.number}번`), slots.map((sl) => el('td', { class: hit(cells.get(sl.k)) ? 'res-hit' : '' }, cells.get(sl.k) || '—'))))));
        }
        if (!table.querySelector('tbody tr')) table = el('p', { class: 'muted res-none' }, '맞는 줄이 없습니다');
        sum.textContent = `${span(cohort)}${tab === 1 && fCls !== null ? ` ${fCls}반` : ''}${fTerm !== null ? ` · ${fTerm}기` : ''} · ${shown}${data.pending.length ? ` · 아직 배정하지 않은 시간대 ${data.pending.length}개는 빠져 있습니다` : ''}`;
        wrap.replaceChildren(table);
      };
      find.addEventListener('input', () => { q = find.value; paint(); });
      paint();
      body.replaceChildren(head, filters, sum, wrap);
    };
    const close = () => { dlg.close(); dlg.remove(); };
    const dlg = el('dialog', { class: 'result-dlg', 'aria-label': '배정 결과' }, el('div', { class: 'res-top' }, el('h2', {}, `${data.title} · 배정 결과`), files && files.length ? el('div', { class: 'res-files' }, files) : null, el('button', { type: 'button', class: 'gray', id: 'resClose', onclick: close }, '닫기')), body);
    dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); close(); });
    draw();
    document.body.append(dlg);
    dlg.showModal();
  }
  async function rollDialog(key, year) {
    let data;
    try { data = await api('GET', `/api/teacher/groups/${key}/table${teacher.demo ? '?sample=1' : ''}`); } catch (e) { return tell(e.message); }
    const lessons = new Map();
    for (const x of data.lessons) {
      const id = [x.term, x.area, x.cohort, x.time, x.program].join('|');
      if (!lessons.has(id)) lessons.set(id, { term: x.term, area: x.area, cohort: x.cohort, time: x.time, program: x.program, place: x.place, students: [] });
      lessons.get(id).students.push(x);
    }
    if (!lessons.size) return tell('아직 출석부에 넣을 학생이 없습니다');
    const dayAt = (t) => '월화수목금토일'.indexOf(t[0]) * 100 + parseInt(t.slice(1), 10), all = [...lessons.values()];
    const classes = new Map(); // 반 묶음 → 「1~4반」
    for (const x of all) { const set = classes.get(x.cohort) || new Set(); x.students.forEach((s) => set.add(s.class)); classes.set(x.cohort, set); }
    const span = (c) => { const v = [...classes.get(c)].sort((a, b) => a - b); return v.length > 1 && v[v.length - 1] - v[0] === v.length - 1 ? `${v[0]}~${v[v.length - 1]}반` : `${v.join('·')}반`; };
    for (const x of all) { // 같은 영역이 여러 시간이면 주제1 · 주제2
      const times = [...new Set(all.filter((y) => y.area === x.area && y.cohort === x.cohort).map((y) => y.time))].sort((a, b) => dayAt(a) - dayAt(b));
      x.kind = x.area + (times.length > 1 ? times.indexOf(x.time) + 1 : '');
      x.folder = `${x.term}기/${x.kind.replace('주제선택', '주제').replace('진로탐색', '진탐')}`;
      x.file = `출석부_${x.term}기_${x.kind}(${span(x.cohort)})_${x.program}.xlsx`.replace(/[\\/:*?"<>|]/g, ' ');
    }
    all.sort((a, b) => a.term - b.term || a.cohort.localeCompare(b.cohort) || a.kind.localeCompare(b.kind) || a.program.localeCompare(b.program));
    const iso = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const first = new Date(year, 2, 3); while (first.getDay() !== 1) first.setDate(first.getDate() + 1); // 개학(3월 초) 뒤 첫 월요일
    const weeks = [...new Set(all.map((x) => x.term))].map((term, i) => [term, el('input', { type: 'date', value: iso(new Date(first.getFullYear(), first.getMonth(), first.getDate() + i * 70)), 'aria-label': `${term}기 첫 주` })]);
    const hours = el('input', { type: 'number', inputmode: 'numeric', min: '9', max: '40', value: '17', 'aria-label': '차시' });
    const pick = el('select', { 'aria-label': '프로그램' }, el('option', { value: '' }, `모든 프로그램 ${all.length}개 (ZIP)`), all.map((x, i) => el('option', { value: String(i) }, `${x.term}기 ${x.kind} · ${x.program}`)));
    const close = () => { dlg.close(); dlg.remove(); };
    const box = msgBox();
    const make = action(box, async () => {
      const names = teacher.demo ? null : await pickNames();
      if (names === false) return;
      const nameOf = (s) => (teacher.demo ? fakeName(s) : s.name || (names ? names.get(sKey(s)) || '' : ''));
      const total = Math.min(40, Math.max(9, Number(hours.value) || 17)), start = new Map(weeks.map(([t, input]) => [t, input.value]));
      const time = (t) => t.replace(/^([월화수목금토일])\s*(.*)$/, (m, d, p) => `${d}요일 ${p.replace(/,/g, '·')}교시`);
      const book = (x) => WorkbookForm.buildXlsx([WorkbookForm.rollSheet({ program: x.program, school: teacher.schoolName, days: WorkbookForm.lessonDates(start.get(x.term), x.time, total), blankRows: 2,
        info: [`${year}학년도 자유학기`, `${x.term}기 ${x.kind}`, span(x.cohort), time(x.time), x.place].filter(Boolean).join(' · '), students: x.students.map((s) => ({ grade: s.grade, class: s.class, number: s.number, name: nameOf(s) })) })]);
      if (pick.value) { const x = all[Number(pick.value)]; downloadBlob(x.file, xlsxBlob(book(x))); } else downloadBlob(`${data.title}_출석부.zip`.replace(/[\\/:*?"<>|]/g, ' '), new Blob([WorkbookForm.zipStore(all.map((x) => [`${x.folder}/${x.file}`, book(x)]))], { type: 'application/zip' }));
      close();
      if (names) namedNote(names, data.lessons);
    });
    const dlg = el('dialog', { class: 'confirm', 'aria-label': '출석부' }, el('h2', {}, '출석부'), pick,
      el('div', { class: 'row who-row' }, weeks.map(([term, input]) => el('label', { class: 'grow' }, `${term}기 첫 주`, input)), el('label', {}, '차시', hours)),
      tip('날짜는 매주 같은 요일로 채웁니다. 쉬는 날은 엑셀에서 고치세요.' + (teacher.demo ? '\n이름은 가상입니다.' : '')), box,
      el('div', { class: 'row' }, el('button', { class: 'gray', onclick: close }, '취소'), el('button', { class: 'primary grow', onclick: make }, '엑셀로 받기')));
    dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); close(); });
    document.body.append(dlg); dlg.showModal();
  }

  /** 출석부: 배정 뒤 프로그램마다. 시수 칸 수와 날짜(빈칸 가능)를 담당자가 정한다 */
  function attendanceCard() {
    const box = msgBox(); // 파일을 만들다 오류가 나면 여기에 알린다
    const sessions = el('input', { type: 'number', inputmode: 'numeric', min: '1', max: '80', value: '17', 'aria-label': '시수' });
    const blank = el('input', { type: 'number', inputmode: 'numeric', min: '0', max: '10', value: '3', 'aria-label': '빈 줄' });
    const who = el('input', { type: 'text', placeholder: '담당 교사(선택)', 'aria-label': '담당 교사' });
    const dates = el('textarea', { rows: '2', placeholder: '날짜 (예: 3/10, 3/17 …) — 비우면 빈칸으로 나옵니다', 'aria-label': '날짜' });
    const start = el('input', { type: 'date', 'aria-label': '첫 수업 날짜' });
    const prog = el('select', { 'aria-label': '프로그램' }, el('option', { value: '' }, '모든 프로그램'), d.programs.map((p) => el('option', { value: String(p.id) }, p.name)));
    const fillWeekly = () => {
      if (!start.value) return;
      const n = Math.min(80, Math.max(1, Number(sessions.value) || 17));
      const d0 = new Date(start.value + 'T00:00:00');
      dates.value = Array.from({ length: n }, (_, i) => { const x = new Date(d0.getTime() + i * 7 * 86400000); return `${x.getMonth() + 1}/${x.getDate()}`; }).join(', ');
    };
    const url = (fmt) => `${base()}/attendance?` + new URLSearchParams({ sessions: sessions.value || '17', blank: blank.value || '0', teacher: who.value, dates: dates.value.split(/[,\n]+/).map((x) => x.trim()).join(','), ...(prog.value ? { program: prog.value } : {}), ...(fmt === 'csv' ? { format: 'csv' } : {}) });
    // 한글·엑셀은 이 컴퓨터에서 만든다. 이름은 서버에 있으면 그것을, 없으면(이름 잠금) 열어 둔 대조표의 것을 넣는다
    const local = !d.students.some((x) => x.name); // 서버에 이름이 없다
    const pages = (names) => HwpxForm.attendancePages(model(names));
    const model = (names) => ({
      title: d.round.title, teacher: who.value.trim(), sessions: Number(sessions.value) || 17, blankRows: Math.min(10, Math.max(0, Number(blank.value) || 0)),
      dates: dates.value.split(/[,\n]+/).map((x) => x.trim()).filter(Boolean),
      groups: d.programs.filter((p) => !prog.value || String(p.id) === prog.value).map((p) => ({ name: p.name, place: p.place,
        students: d.students.filter((x) => x.result && x.result.programId === p.id).sort((a, b) => a.grade - b.grade || a.class - b.class || a.number - b.number)
          .map((x) => ({ no: WorkbookForm.studentNo(x), name: names ? names.get(sKey(x)) || '' : x.name || '' })) })) });
    const attended = () => d.students.filter((x) => x.result && (!prog.value || String(x.result.programId) === prog.value));
    const file = (ext) => `${d.round.title}_출석부${prog.value ? '_' + prog.selectedOptions[0].textContent : ''}.${ext}`;
    // PDF: 이름이 서버에 없으면 인쇄 창에서 「PDF로 저장」(이름이 서버를 거치지 않는다)
    const printOut = (names) => {
      const sheet = el('div', { class: 'print-root att-print' }, pages(names).map((pg) => el('div', { class: 'print-page' }, el('h3', {}, pg.name), el('p', {}, pg.sub),
        el('table', {}, el('thead', {}, el('tr', {}, pg.head.map((h, i) => (i >= 3 && i < pg.head.length - 1 ? el('th', { class: 'att-date' }, ...HwpxForm.dateLines(h).flatMap((x, k) => (k ? [el('br'), el('span', {}, x)] : [el('span', {}, x)]))) : el('th', {}, h))))), el('tbody', {}, pg.rows.map((r) => el('tr', {}, r.map((v) => el('td', {}, v)))))))));
      printSheet(sheet);
    };
    return el('section', { class: 'card no-print' }, el('h2', {}, '출석부'),
      prog,
      el('details', { class: 'fold flat', open: '' }, el('summary', {}, '칸 · 날짜 · 담당 교사'),
        el('div', { class: 'row' }, el('label', { class: 'grow' }, '시수 ', sessions), el('label', { class: 'grow' }, '빈 줄 ', blank)),
        who, dates,
        el('div', { class: 'row' }, el('span', { class: 'muted small' }, '매주 같은 요일로'), start, el('button', { class: 'mini gray', onclick: fillWeekly }, '채우기'))),
      el('div', { class: 'row export' },
        el('button', { class: 'grow', onclick: action(box, async () => { if (local) await ask('인쇄 창이 열립니다\n' + (teacher.codeOnly ? '먼저 대조표(엑셀)를 고르면 이름을 넣어 인쇄 창을 엽니다. ' : '') + '인쇄 창에서 「PDF로 저장」을 선택해 주세요.', '계속'); const n = await pickNames(); if (n === false) return; if (local) printOut(n); else location.href = url('pdf'); namedNote(n, attended()); }) }, local ? '출석부 인쇄하기' : '출석부 PDF 받기'),
        el('button', { class: 'grow', onclick: action(box, async () => { const n = await pickNames(); if (n === false) return; downloadBlob(file('hwpx'), new Blob([HwpxForm.buildAttendanceHwpx(model(n))], { type: 'application/hwp+zip' })); namedNote(n, attended()); }) }, '한글(hwpx)'),
        el('button', { class: 'grow', onclick: action(box, async () => { const n = await pickNames(); if (n === false) return; downloadBlob(file('xlsx'), xlsxBlob(WorkbookForm.buildAttendanceBook(pages(n)))); namedNote(n, attended()); }) }, '엑셀')),
      box);
  }

  // ───────── 파일 · 인쇄 ─────────
  function cell(v) {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // 엑셀 수식 주입 방지
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  const toCsvText = (rows) => '﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
  const download = (name, textContent) => downloadBlob(name, new Blob([textContent], { type: 'text/csv;charset=utf-8' }));
  function downloadBlob(name, blob) {
    // 카카오톡·네이버 같은 앱 안의 화면은 파일을 받지 못한다
    if (/KAKAOTALK|NAVER.inapp|Instagram|FBAN|FBAV|Line\//i.test(navigator.userAgent)) tell('이 앱 안에서는 파일이 받아지지 않을 수 있습니다. 크롬·사파리·삼성 인터넷으로 열어 주세요.');
    const a = el('a', { href: URL.createObjectURL(blob), download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000); // 느린 기기에서 받기 전에 주소가 사라지지 않게 넉넉히
    // 눌렀는데 아무 일도 없는 것처럼 보이지 않게, 받은 파일 이름과 찾을 곳을 잠깐 띄운다
    const phone = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
    notice(window.isSecureContext
      ? `「${name}」 받음 · ${phone ? '내 파일(다운로드)' : '다운로드 폴더'}에서 여세요`
      : `「${name}」 받기를 시작했습니다. 주소가 https가 아니어서 휴대전화 브라우저가 파일을 막을 수 있습니다. 안 받아지면 https 주소로 열어 주세요.`);
  }
  /** 잠깐 떴다 사라지는 알림(화면 아래). 내용을 가리지 않게 몇 초 뒤 사라진다 */
  function notice(text) {
    // 창(dialog)이 떠 있으면 그 창 안에 넣는다: 창은 맨 위 층이라 body 에 둔 알림은 창 뒤에 가려 보이지 않는다
    const open = [...document.querySelectorAll('dialog[open]')].filter((d) => d.matches(':modal')), host = open[open.length - 1] || document.body;
    let t = document.querySelector('.toast');
    if (t && t.parentNode !== host) { t.remove(); t = null; }
    if (!t) { t = el('div', { class: 'toast no-print', role: 'status', 'aria-live': 'polite' }); host.append(t); }
    t.textContent = text; t.hidden = false;
    clearTimeout(notice.timer);
    notice.timer = setTimeout(() => { t.hidden = true; }, text.length > 60 ? 9000 : 5000);
  }
  /** 종이에 이 부분만 찍는다. 휴대전화·사파리는 인쇄 창을 띄우고 바로 돌아오므로, 인쇄가 끝났다는 신호를 받은 뒤에 치운다 */
  function printSheet(sheet) {
    for (const old of document.querySelectorAll('body > .print-root')) old.remove();
    document.body.append(sheet);
    document.body.classList.add('printing-area');
    const clean = () => { window.removeEventListener('afterprint', clean); document.body.classList.remove('printing-area'); sheet.remove(); };
    window.addEventListener('afterprint', clean);
    // 카카오톡 같은 앱 안의 화면은 인쇄 창을 띄우지 못한다
    if (/KAKAOTALK|NAVER.inapp|Instagram|FBAN|FBAV|Line\//i.test(navigator.userAgent)) { tell('이 앱 안에서는 인쇄(PDF 저장)가 되지 않습니다. 크롬·사파리·삼성 인터넷으로 열어 주세요.'); clean(); return; }
    // 누른 그 순간에 바로 연다(사파리는 잠시 뒤에 열면 막는다). 인쇄용 부분은 이미 붙어 있다
    window.print();
    if (/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)) notice('인쇄 창에서 「PDF로 저장」을 고르면 파일로 받습니다');
  }
  /** 학생 시간표 인쇄: 한 명씩 잘라 주는 쪽지, 또는 반별 표(교실 게시). 학번만으로도, 명렬표로 이름을 넣어서도 뽑는다 */
  /** 배정 자료를 학생 · 반 · 기별로 묶는다(배정표 엑셀과 시간표 인쇄가 같이 쓴다) */
  function lessonBook(t, names) {
    const dayIx = (v) => '월화수목금토일'.indexOf(String(v || '').trim()[0]);
    const ord = (a, b) => a.term - b.term || dayIx(a.time) - dayIx(b.time) || String(a.time).localeCompare(String(b.time)) || String(a.area).localeCompare(String(b.area));
    const slotOf = (x) => `${x.term}|${x.time}`;
    const students = new Map();
    for (const x of t.lessons) {
      const k = sKey(x);
      if (!students.has(k)) students.set(k, { grade: x.grade, class: x.class, number: x.number, name: x.name || (names ? names.get(k) || '' : ''), rows: [], at: new Map() });
      students.get(k).rows.push(x); students.get(k).at.set(slotOf(x), x);
    }
    const list = [...students.values()].sort((a, b) => a.grade - b.grade || a.class - b.class || a.number - b.number);
    for (const s of list) s.rows.sort(ord);
    const classes = new Map();
    for (const s of list) { const k = `${s.grade}-${s.class}`; if (!classes.has(k)) classes.set(k, []); classes.get(k).push(s); }
    const cols = (rows) => [...new Map(rows.slice().sort(ord).map((r) => [slotOf(r), r])).values()].map((r) => ({ key: slotOf(r), term: r.term, time: r.time, area: r.area }));
    // 「월(2-3교시)」 · 「월 2-3교시」 → 요일과 교시
    const when = (time) => { const v = String(time || '').trim(), d = dayIx(v) >= 0 ? v[0] : ''; const p = (d ? v.slice(1) : v).replace(/^요일/, '').replace(/[()]/g, ' ').trim(); return { day: d, period: /^[\d,\-~ ]+$/.test(p) ? `${p.replace(/\s+/g, '')}교시` : p }; };
    const nice = (time) => { const w = when(time); return [w.day, w.period].filter(Boolean).join(' '); };
    return { list, classes, cols, when, nice, terms: [...new Set(t.lessons.map((x) => x.term))].sort((a, b) => a - b), named: list.some((s) => s.name) };
  }
  /** 전체 배정표(엑셀): 「전체」 한 장 + 반마다 기별로 한 장. 가운데 맞춤 · 한 줄 건너 옅은 색 · 인쇄하면 한 쪽 */
  function allocSheets(t, names) {
    const S = WorkbookForm.STYLE, B = lessonBook(t, names);
    const zebra = (i, v) => ({ v: v == null ? '' : v, s: i % 2 ? S.boxAlt : S.box });
    const zebraText = (i, v) => ({ v: v == null ? '' : v, s: i % 2 ? S.boxTextAlt : S.boxTextC }); // 이름 칸은 두 줄 모두 가운데
    const head = (v) => ({ v, s: S.boxHeadWrap });
    const label = (c) => `${c.area}\n${B.nice(c.time)}`;
    const all = B.cols(t.lessons), fixed = 4;
    const top = [head('학년'), head('반'), head('번호'), head('이름')], merges = [[0, 0, 0, fixed + all.length - 1], [1, 0, 1, fixed + all.length - 1], [2, 0, 3, 0], [2, 1, 3, 1], [2, 2, 3, 2], [2, 3, 3, 3]];
    for (const term of B.terms) { const at = fixed + all.findIndex((c) => c.term === term), n = all.filter((c) => c.term === term).length; for (let k = 0; k < n; k++) top.push(head(k ? '' : `${term}기`)); if (n > 1) merges.push([2, at, 2, at + n - 1]); }
    const blank = (n) => Array.from({ length: n }, () => '');
    const sheets = [{ name: '전체', print: true, landscape: true, freeze: 4, widths: [5, 5, 6, 10, ...all.map(() => 24)], rowHeight: 21, heights: { 0: 30, 1: 18, 2: 22, 3: 24 }, merges,
      rows: [[{ v: `${t.title} 전체 배정표`, s: S.titleC }, ...blank(fixed + all.length - 1)], [{ v: `${B.list.length}명 · ${B.classes.size}개 반`, s: S.sub }, ...blank(fixed + all.length - 1)],
        top, [head(''), head(''), head(''), head(''), ...all.map((c) => head(B.nice(c.time)))],
        ...B.list.map((s, i) => [zebra(i, s.grade), zebra(i, s.class), zebra(i, s.number), zebraText(i, s.name), ...all.map((c) => zebra(i, (s.at.get(c.key) || {}).program))])] }];
    const used = new Set(['전체']);
    for (const [k, list] of B.classes) for (const term of B.terms) {
      const cols = B.cols(list.flatMap((s) => s.rows)).filter((c) => c.term === term);
      if (!cols.length) continue;
      const [g, cl] = k.split('-'), wide = 2 + cols.length;
      sheets.push({ name: WorkbookForm.tabName(`${k} ${term}기`, used), print: true, onePage: true, landscape: cols.length > 3, freeze: 3, widths: [6, 11, ...cols.map(() => 27)], rowHeight: 22, heights: { 0: 32, 1: 18, 2: 38 },
        merges: [[0, 0, 0, wide - 1], [1, 0, 1, wide - 1]],
        rows: [[{ v: `${g}학년 ${cl}반 배정표 (${term}기)`, s: S.titleC }, ...blank(wide - 1)], [{ v: `${t.title} · ${list.length}명`, s: S.sub }, ...blank(wide - 1)],
          [head('번호'), head('이름'), ...cols.map((c) => head(label(c)))],
          ...list.map((s, i) => [zebra(i, s.number), zebraText(i, s.name), ...cols.map((c) => zebra(i, (s.at.get(c.key) || {}).program))])] });
    }
    return sheets;
  }
  /** 학생 시간표 인쇄: 기마다 따로 한 장(그 시기에 나눠 준다). 한 명씩 잘라 주는 쪽지 또는 교실에 붙이는 반별 표. 프로그램과 장소를 크게 */
  async function timetablePrint(key) {
    const t = await api('GET', `/api/teacher/groups/${key}/table`);
    if (!t.lessons.length) throw new Error('아직 배정된 시간대가 없습니다.');
    const terms = [...new Set(t.lessons.map((x) => x.term))].sort((a, b) => a - b);
    const pick = await new Promise((resolve) => {
      let term = terms[0];
      const fin = (v) => { d.close(); d.remove(); resolve(v && { kind: v, term, cls: new Set(cls) }); };
      // 출력 범위: 전체 또는 반 여러 개(누를 때마다 켜고 끈다. 학년이 하나면 반 번호만, 여럿이면 1-3 처럼)
      const keys = [...new Set(t.lessons.map((x) => `${x.grade}-${x.class}`))].sort((a, b) => { const [g1, c1] = a.split('-').map(Number), [g2, c2] = b.split('-').map(Number); return g1 - g2 || c1 - c2; });
      const oneGrade = new Set(keys.map((k) => k.split('-')[0])).size === 1;
      const cls = new Set(); // 비어 있으면 전체
      const range = el('div', { class: 'tt-cls', role: 'group', 'aria-label': '출력 범위' });
      const drawRange = () => range.replaceChildren(...['', ...keys].map((k) => el('button', { type: 'button', class: 'lf' + ((k ? cls.has(k) : !cls.size) ? ' on' : ''), 'aria-pressed': String(k ? cls.has(k) : !cls.size), 'data-cls': k, title: k ? `${k.replace('-', '학년 ')}반` : '전체', onclick: () => { if (!k) cls.clear(); else if (cls.has(k)) cls.delete(k); else cls.add(k); if (cls.size === keys.length) cls.clear(); drawRange(); } }, !k ? '전체' : oneGrade ? k.split('-')[1] : k)));
      drawRange();
      const seg = el('div', { class: 'lf-group tt-term', role: 'group', 'aria-label': '기' });
      const draw = () => seg.replaceChildren(...terms.map((x) => el('button', { type: 'button', class: 'lf' + (x === term ? ' on' : ''), 'data-term': String(x), onclick: () => { term = x; draw(); } }, `${x}기`)));
      draw();
      const d = el('dialog', { class: 'confirm names-ask', 'aria-label': '학생 시간표 인쇄' }, el('h2', {}, '학생 시간표 인쇄'),
        terms.length > 1 ? seg : null,
        keys.length > 1 ? range : null,
        el('div', { class: 'names-ask-btns' },
          el('button', { type: 'button', class: 'primary', id: 'ttSlip', autofocus: true, onclick: () => fin('slip') }, '한 명씩 쪽지'),
          el('button', { type: 'button', class: 'gray', id: 'ttClass', onclick: () => fin('class') }, '반별 표 · 교실 게시')),
        el('div', { class: 'row' }, el('span', { class: 'grow' }), el('button', { type: 'button', class: 'link', onclick: () => fin(null) }, '취소')));
      d.addEventListener('cancel', (e) => { e.preventDefault(); fin(null); });
      d.addEventListener('close', () => { d.remove(); resolve(null); }); // 다른 길로 닫혀도 창이 남지 않게(이미 고른 뒤면 아무 일도 없다)
      document.body.append(d); d.showModal();
    });
    if (!pick) return;
    const names = await pickNames();
    if (names === false) return;
    const B = lessonBook({ ...t, lessons: t.lessons.filter((x) => x.term === pick.term && (!pick.cls.size || pick.cls.has(`${x.grade}-${x.class}`))) }, names);
    if (!B.list.length) throw new Error('고른 반에는 이 기에 배정된 수업이 없습니다.');
    const whenCell = (c) => { const w = B.when(c.time); return [w.day ? el('b', { class: 'tp-day' }, w.day) : null, el('span', { class: 'tp-period' }, w.period)]; };
    const sheet = el('div', { class: 'print-root tp-sheet' }, [...B.classes].map(([k, list]) => {
      const [g, cl] = k.split('-');
      if (pick.kind === 'slip') return el('div', { class: 'tp-page' }, el('p', { class: 'tp-cut' }, `${g}학년 ${cl}반 · ${pick.term}기 · ✂ 점선을 따라 잘라 한 명씩 나눠 주세요`),
        el('div', { class: 'tp-slips' }, list.map((s) => el('div', { class: 'tp-slip' },
          el('div', { class: 'tp-top' }, el('span', { class: 'tp-term' }, `${pick.term}기`), el('span', { class: 'tp-title' }, '자유학기 시간표'), el('span', { class: 'tp-who' }, `${s.grade}-${s.class} ${s.number}번`, s.name ? el('b', {}, s.name) : null)),
          s.rows.map((r) => el('div', { class: 'tp-row' }, el('div', { class: 'tp-when' }, whenCell(r)),
            el('div', { class: 'tp-what' }, el('b', {}, r.program), el('span', {}, r.area)),
            el('div', { class: 'tp-place' }, r.place || '')))))));
      const cols = B.cols(list.flatMap((s) => s.rows));
      return el('div', { class: 'tp-page' }, el('h3', { class: 'tp-h' }, el('span', { class: 'tp-term' }, `${pick.term}기`), `${g}학년 ${cl}반 자유학기 시간표`),
        el('table', { class: 'tp-class' }, el('thead', {}, el('tr', {}, el('th', { class: 'tp-no' }, '번호'), B.named ? el('th', { class: 'tp-name' }, '이름') : null, cols.map((c) => el('th', {}, el('div', { class: 'tp-colwhen' }, whenCell(c)), el('small', {}, c.area))))),
          el('tbody', {}, list.map((s) => el('tr', {}, el('td', { class: 'tp-no' }, String(s.number)), B.named ? el('td', { class: 'tp-name' }, s.name) : null,
            cols.map((c) => { const r = s.at.get(c.key); return el('td', {}, r ? [el('b', {}, r.program), r.place ? el('small', {}, r.place) : null] : null); }))))));
    }));
    printSheet(sheet);
  }
  function printArea() {
    const src = document.querySelector('.print-area');
    if (!src) return;
    const sheet = el('div', { class: 'print-root' });
    sheet.append(src.cloneNode(true)); // 탭·칸 안에 들어 있어도 종이에는 이 부분만 나오게 맨 바깥으로 베껴 놓는다
    for (const x of sheet.querySelectorAll('.no-print')) x.remove();
    printSheet(sheet);
  }

  boot();
})();
