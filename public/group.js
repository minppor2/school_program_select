'use strict';
/* 자유학기 묶음의 학생 화면.
   선착순 묶음: 본인 확인 한 번 → 한 화면에서 시간대마다 프로그램 하나씩 고르고 한 번에 신청.
   자리는 먼저 신청한 순서로 잡히고, 찬 곳은 고를 수 없다. 못 잡은 시간대는 마감 뒤 남은 자리에 무작위로 배정된다. */
(function () {
  const root = document.getElementById('app');
  const key = location.pathname.split('/')[2];
  const TRIAL = location.pathname.startsWith('/try/'); // 신입생 연습: 서버가 준 자료로 이 기기 안에서만 신청해 본다(저장하지 않는다)
  const PREVIEW = TRIAL || location.pathname.startsWith('/preview/'); // 교사 화면의 미리보기: 교사 화면이 넣어 준 자료로 그린다
  const DRY = TRIAL ? '연습 · 실제로 신청되지 않습니다' : '미리보기 · 실제로 신청되지 않습니다';
  const STATUS = { before: '시작 전', scheduled: '시작 예정', open: '신청 중', paused: '잠시 멈춤', closed: '마감', published: '결과 발표', ended: '열람 종료' };
  const norm = (v) => String(v || '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

  let info = null; // 누구나 보는 묶음 정보
  let view = null; // 들어온 학생의 신청 상태
  let picks = new Map(); // 고르는 중: 시간대 → 프로그램
  let outcomes = []; // 방금 신청의 시간대별 결과
  let pending = null; // 결과를 확인하지 못한 신청(같은 요청으로 다시 보낸다)
  let timer = null;
  let focused = null; // 미리보기에서 지금 보여 주는 시간대

  const fail = (e) => el('div', { class: 'banner bad', role: 'alert' }, e.message);
  /** 모집 목록(학생 공통 화면)으로. 교사 화면의 미리보기에서는 교사 화면을 모집 목록으로 돌린다 */
  const aboutMe = () => ({ title: info.title, who: `${view.student.grade}-${view.student.class}-${view.student.number} ${view.student.name}` }); // 테스트 쪽지에 적을 모집·학생
  // 미리보기: 학생마다 기록을 따로 둔다. 다른 학생으로 들어가면 아무것도 하지 않은 처음 화면, 같은 학생으로 다시 들어가면 하던 그대로.
  let previewFresh = null; // 교사 화면이 넣어 준 처음 상태
  let previewKey = null; // 이 모집의 미리보기 기록 이름
  const whoKey = (s) => `${s.grade}-${s.class}-${s.number} ${s.name}`;
  let previewAs = PREVIEW ? previewStore.as() : null; // 미리보기의 본인 확인 화면에 적은 학생(적은 칸만)
  const typedStudent = (f) => {
    const n = (v) => (/^[0-9]+$/.test(v.value.trim()) ? Number(v.value.trim()) : null);
    const t = { grade: n(f.grade), class: n(f.cls), number: n(f.number), name: f.name.value.trim() || null };
    previewAs = Object.values(t).some((v) => v) ? t : previewAs;
    previewStore.setAs(previewAs);
  };
  const wear = (student) => { if (previewAs) for (const k of Object.keys(previewAs)) if (previewAs[k]) student[k] = previewAs[k]; };
  /** 미리보기: 지금 학생을 정하고, 미리보기에서 잡은 자리를 이어서 보여 준다. 다른 학생이 잡은 자리만큼 남은 자리도 줄어든다 */
  const settle = () => {
    const all = previewKey ? previewStore.read(previewKey) : {};
    const sample = { ...view.student }; // 교사 화면이 골라 준 예시 학생
    if (previewAs) wear(view.student); else if (all._last) Object.assign(view.student, all._last);
    // 미리보기에서 신청한 적이 없는 학생: 이미 들어 있는 신청·결과는 예시 학생의 것이므로 그 학생 이름 그대로 보여 준다
    if (!all[whoKey(view.student)] && view.slots.some((s) => s.claim || s.result)) Object.assign(view.student, sample);
    const mine = whoKey(view.student);
    for (const slot of view.slots) {
      for (const [who, rec] of Object.entries(all)) {
        const p = who !== '_last' && rec.claims ? slot.programs.find((x) => x.id === rec.claims[slot.slug]) : null;
        if (!p) continue;
        p.left = Math.max(0, p.left - 1);
        if (who !== mine) continue;
        slot.claim = p.id;
        slot.byTeacher = false;
        if (slot.status === 'published') slot.result = { programName: p.name, place: p.place, picked: true };
      }
    }
  };
  const remember = () => {
    if (!previewKey) return;
    const claims = {};
    for (const s of view.slots) if (s.claim) claims[s.slug] = s.claim;
    previewStore.write(previewKey, whoKey(view.student), { claims });
    previewStore.write(previewKey, '_last', view.student);
  };
  let previewPortal = null; // 미리보기에서 '목록'이 갈 곳
  const toList = () => { if (!PREVIEW) location.href = '/s/' + info.schoolSlug; else if (previewPortal) location.href = previewPortal; };
  const appbar = (withLogout) => [el('header', { class: 'appbar' },
    el('div', { class: 'row' }, PREVIEW || info.schoolSlug ? el('button', { class: 'mini gray', 'aria-label': '모집 목록으로', onclick: () => leave(toList) }, '목록') : null, el('div', { class: 'appbar-title' }, info.title)),
    withLogout ? el('button', { class: 'mini gray', onclick: () => leave(logout) }, TRIAL ? '연습 끝내기' : '나가기') : null),
    withLogout && !PREVIEW ? otherOpenNote(info.schoolSlug) : null];
  const foot = () => (info.contact ? el('footer', { class: 'foot' }, `문의 · ${info.contact}`) : null);
  const actionBar = (...buttons) => [el('div', { class: 'actionbar-space' }), el('div', { class: 'actionbar' }, el('div', { class: 'actionbar-in' }, buttons))];

  /** 화면 위의 학생 줄. 연습에서는 어느 반으로 연습하는지와 「처음부터 다시」 */
  const whoLine = () => (TRIAL
    ? el('div', { class: 'who trial-who' }, el('span', {}, el('b', {}, '연습'), view.trial ? ` · ${view.trial}` : ''),
      el('button', { type: 'button', class: 'mini gray', onclick: () => { try { sessionStorage.removeItem('preview:' + previewKey); } catch (e) { /* 무시 */ } location.reload(); } }, '처음부터 다시'))
    : el('div', { class: 'who' }, `${view.student.grade}학년 ${view.student.class}반 ${view.student.number}번 ${view.student.name}`.trim()));

  async function start() {
    if (TRIAL) {
      try {
        const data = await api('GET', `/api/public/groups/${encodeURIComponent(key)}/trial?cohort=${encodeURIComponent(location.pathname.split('/')[3])}${/^\?as=[0-2]$/.test(location.search) ? '&' + location.search.slice(1) : ''}`);
        info = data.info; view = data.view; previewPortal = data.portal;
        previewFresh = JSON.stringify(view); previewKey = data.pkey;
        settle();
        renderForm();
      } catch (e) {
        mount(root, el('div', { class: 'hero' }, el('h1', {}, '연습해 보기')), fail(e), el('p', {}, el('button', { class: 'gray', onclick: () => history.back() }, '돌아가기')));
      }
      return;
    }
    if (PREVIEW) {
      window.addEventListener('message', (ev) => {
        if (ev.origin !== location.origin || !ev.data || !ev.data.view) return;
        const y = window.scrollY;
        const again = !!view;
        info = ev.data.info; view = ev.data.view; outcomes = []; flash = null; ranks = [null, null, null]; editing = false; repick.clear(); at = null; drafts.clear(); lost.clear(); refused.clear(); told = '';
        previewPortal = ev.data.portal || previewPortal;
        previewFresh = JSON.stringify(view); previewKey = ev.data.pkey || null;
        settle();
        if (ev.data.focus && isBundle()) at = EDIT; // 교사가 고치는 시간대를 그대로 펼쳐 보인다
        mount.still = again;
        renderForm();
        if (again) window.scrollTo(0, y);
        // 교사가 연 시간대가 바뀌면 그 시간대가 보이게 옮기고 테두리로 표시한다
        const card = ev.data.focus ? [...document.querySelectorAll('[data-slug]')].find((n) => n.getAttribute('data-slug') === ev.data.focus) : null;
        if (card) {
          card.classList.add('focus');
          if (focused !== ev.data.focus) window.scrollTo(0, card.getBoundingClientRect().top + window.scrollY - 70); // 틀 밖(교사 화면)까지 스크롤하지 않게 이 화면만 옮긴다
        }
        focused = ev.data.focus || null;
      });
      window.parent.postMessage({ previewAt: location.pathname + location.search }, location.origin);
      // 미리보기 안에서 공통 화면의 모집을 눌러 온 경우: 그 모집의 화면을 스스로 읽어 보여 준다
      const open = new URLSearchParams(location.search).get('url');
      if (open) {
        try {
          const data = await api('GET', '/api/teacher/preview?url=' + encodeURIComponent(open));
          if (data.kind !== 'group') return location.replace('/preview/student?url=' + encodeURIComponent(open));
          info = data.info; view = data.view; previewPortal = data.portal;
          previewFresh = JSON.stringify(view); previewKey = data.pkey || null;
          settle();
          renderForm();
        } catch (e) {
          mount(root, el('div', { class: 'hero' }, el('h1', {}, '찜콩')), fail(e));
        }
        return; // 스스로 읽은 화면: 교사 화면의 자료를 받지 않는다
      }
      return window.parent.postMessage({ previewReady: 'group' }, location.origin);
    }
    try {
      info = await api('GET', `/api/public/groups/${encodeURIComponent(key)}`);
      if (info.mode !== 'FCFS') return renderList();
      try {
        view = await api('GET', `/api/student/group/${encodeURIComponent(key)}`);
        return renderForm();
      } catch (e) {
        if (e.status !== 401) throw e;
      }
      // 공통 화면에 코드로 이미 들어와 있으면 다시 묻지 않는다
      if (info.codeOnly) {
        try {
          await api('POST', '/api/student/enter', { slug: info.loginSlug });
          view = await api('GET', `/api/student/group/${encodeURIComponent(key)}`);
          return renderForm();
        } catch (e) {
          if (e.status !== 401) return mount(root, appbar(false), fail(e));
        }
      }
      if (info.trialClaim && info.schoolSlug) return location.replace('/s/' + info.schoolSlug); // 체험: 공통 화면에서 번호를 받고 이 화면으로 돌아온다
      renderLogin();
    } catch (e) {
      mount(root, el('div', { class: 'hero' }, el('h1', {}, '신청하기')), fail(e));
    }
  }

  async function logout() {
    if (TRIAL) return toList(); // 연습: 학교 공통 화면으로 돌아간다
    if (PREVIEW) return renderLogin(); // 미리보기: 본인 확인 화면으로 나간다
    clearInterval(timer);
    if (view) { drafts.clear(); refused.clear(); saveDrafts(); } // 같은 기기의 다음 학생에게 남기지 않는다
    try { await api('POST', '/api/student/logout', {}); } catch (e) { /* 화면은 어쨌든 비운다 */ }
    location.replace(location.pathname);
  }

  // ── 본인 확인(한 번) ──
  function renderLogin() {
    const first = (info.slots && info.slots[0]) || (view && view.slots[0]) || { status: 'open' };
    const num = (label, max) => el('input', { type: 'text', inputmode: 'numeric', pattern: '[0-9]*', autocomplete: 'off', maxlength: String(max), 'aria-label': label, placeholder: label, enterkeyhint: 'next' });
    const f = { grade: num('학년', 2), cls: num('반', 2), number: num('번호', 3) };
    const only = !!info.codeOnly && !PREVIEW; // 학교 공통 코드: 학년·반·번호 없이 코드만
    f.code = el('input', { type: 'text', class: 'code-input', id: 'code', autocomplete: 'off', autocapitalize: 'characters', autocorrect: 'off', spellcheck: 'false', maxlength: '9', placeholder: 'XXXX-XXXX', enterkeyhint: 'go' });
    f.name = el('input', { type: 'text', id: 'name', autocomplete: 'off', autocorrect: 'off', spellcheck: 'false', maxlength: '40', placeholder: '이름', enterkeyhint: info.auth === 'PIN' ? 'next' : 'go' });
    f.pin = el('input', { type: 'text', class: 'code-input', id: 'pin', inputmode: 'numeric', pattern: '[0-9]*', autocomplete: 'off', maxlength: '4', placeholder: '0000', enterkeyhint: 'go' });
    const btn = el('button', { class: 'primary big', type: 'submit' }, '시작');
    const msg = el('div', {});
    const form = el('form', { autocomplete: 'off', onsubmit: async (ev) => {
      ev.preventDefault();
      btn.disabled = true;
      try {
        if (PREVIEW) {
          typedStudent(f);
          if (previewFresh) view = JSON.parse(previewFresh);
          settle();
          outcomes = []; flash = null; ranks = [null, null, null]; editing = false; repick.clear(); at = null; drafts.clear(); lost.clear(); refused.clear(); told = '';
          return renderForm();
        } // 미리보기: 적은 학생으로 들어간다
        await api('POST', '/api/student/login', only ? { slug: info.loginSlug, code: f.code.value } : { slug: info.loginSlug, grade: Number(f.grade.value), class: Number(f.cls.value), number: Number(f.number.value), name: f.name.value, code: f.code.value, pin: f.pin.value });
        view = await api('GET', `/api/student/group/${encodeURIComponent(key)}`);
        renderForm();
      } catch (e) {
        msg.replaceChildren(fail(e));
        btn.disabled = false;
      }
    } },
      only ? null : el('div', { class: 'three' }, f.grade, f.cls, f.number),
      info.auth === 'CODE' ? [el('label', { for: 'code' }, '신청코드'), f.code, only ? el('p', { class: 'field-hint enter-hint' }, '선생님께 받은 신청코드만 입력하세요') : null] : [el('label', { for: 'name' }, info.auth === 'OPEN' ? '이름(별명)' : '이름'), f.name],
      info.auth === 'PIN' ? [el('label', { for: 'pin' }, '입장 번호'), f.pin] : null,
      msg, btn);
    const headline = { published: '배정 결과 확인', ended: '열람 기간 종료', closed: '신청 마감' }[first.status] || (info.solo ? '신청하기' : '자유학기 신청');
    mount(root, appbar(false), el('div', { class: 'hero' }, el('h1', {}, headline)),
      first.status === 'before' ? el('div', { class: 'banner warn' }, '아직 시작 전') : null,
      first.status === 'paused' ? el('div', { class: 'banner warn' }, '잠시 멈춤 · 들어가서 낸 신청을 볼 수 있습니다') : null,
      first.status === 'closed' ? el('div', { class: 'banner info' }, '신청이 마감되었습니다 · 들어가서 낸 신청을 볼 수 있습니다') : null,
      first.status === 'published' ? el('div', { class: 'banner ok' }, '결과가 나왔습니다 · 들어가서 확인하세요') : null,
      first.status === 'open' ? el('div', { class: 'banner info' }, '먼저 신청한 순서로 자리가 정해집니다') : null,
      info.auth === 'OPEN' && first.status === 'open' ? el('div', { class: 'banner warn' }, '체험용 · 학년·반·번호와 이름을 직접 정해 들어옵니다. 실명 대신 별명을 써 주세요') : null,
      el('section', { class: 'card' }, form),
      el('p', { class: 'muted small privacy' }, info.codeOnly ? '학번은 이 신청과 배정에만 씁니다' : '학년·반·번호·이름은 이 신청과 배정에만 씁니다', info.schoolSlug ? [' · ', el('a', { href: '/privacy/' + info.schoolSlug, target: '_blank', rel: 'noopener' }, '처리방침')] : null),
      info.notice ? el('p', { class: 'notice-text' }, info.notice) : null,
      foot());
  }

  // ── 신청(예매처럼): 프로그램을 누르면 바로 자리를 잡는다. 지망을 적지 않는다 ──
  let busy = false; // 신청을 보내는 중
  let flash = null; // 방금 신청의 결과 { ok, text }
  /** 겹침 기준 값: 같으면 중복해서 들을 수 없다(중복 불가 묶음이 같거나, 같은 영역에서 이름이 같거나) */
  const dkOf = (slot, p) => p.dk || `n:${slot.area}:${norm(p.name)}`;
  /** 다른 시간에 이미 신청한 프로그램: 겹침 기준 값 → 그 프로그램 이름 */
  function usedElsewhere(slot) {
    const names = new Map();
    for (const other of view.slots) {
      if (other.slug === slot.slug) continue;
      const p = other.programs.find((x) => x.id === other.claim);
      if (p) names.set(dkOf(other, p), p.name);
    }
    return names;
  }
  /** 이 프로그램과 중복해서 들을 수 없는, 이름이 다른 프로그램들 */
  function clashNames(slot, p) {
    const k = dkOf(slot, p), out = new Set();
    for (const other of view.slots) if (other.slug !== slot.slug) for (const x of other.programs) if (dkOf(other, x) === k && norm(x.name) !== norm(p.name)) out.add(x.name);
    return [...out];
  }

  const repick = new Set(); // 신청한 뒤 다시 고르는 중인 시간대
  /** 다시 고르기 전 경고: 옮기면 지금 자리는 다른 학생에게 넘어가고, 그사이 차면 옮기지 못한다 */
  function askRepick(go) {
    const done = (ok) => { dlg.close(); dlg.remove(); if (ok) go(); };
    const dlg = el('dialog', { class: 'confirm', 'aria-label': '다시 고르기' },
      el('h2', {}, '다시 고를까요?'),
      el('p', { class: 'confirm-text' }, '옮기면 지금 자리는 되찾지 못할 수 있습니다.\n그사이 자리가 차면 옮기지 못합니다.'),
      el('div', { class: 'row' }, el('button', { class: 'gray', autofocus: true, onclick: () => done(false) }, '취소'),
        el('button', { class: 'primary grow', onclick: () => done(true) }, '다시 고르기')));
    dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); done(false); });
    document.body.append(dlg);
    dlg.showModal();
  }

  /** 신청 전 확인 팝업 */
  function askClaim(slot, p) {
    const mine = slot.programs.find((x) => x.id === slot.claim);
    const done = (ok) => { dlg.close(); dlg.remove(); if (ok) claim(slot, p); };
    const dlg = el('dialog', { class: 'confirm', 'aria-label': '신청 확인' },
      el('h2', {}, `${p.name} 신청`),
      el('p', { class: 'confirm-text' }, [view.slots.length > 1 ? slot.label : null, [p.description, p.place].filter(Boolean).join(' · ') || null,
        mine ? `지금 신청한 ‘${mine.name}’ 자리는 취소됩니다.` : null].filter(Boolean).join('\n')),
      el('div', { class: 'row' }, el('button', { class: 'gray', onclick: () => done(false) }, '취소'),
        el('button', { class: 'primary grow', autofocus: true, onclick: () => done(true) }, '신청')));
    dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); done(false); });
    document.body.append(dlg);
    dlg.showModal();
  }

  /** 자리 잡기: 성공하면 바로 확정, 그사이 찼으면 마감이라고 알려 준다 */
  async function claim(slot, p) {
    if (busy) return;
    busy = true;
    flash = null;
    redraw();
    if (PREVIEW) {
      // 미리보기: 실제로 신청하지 않고, 성공한 뒤의 화면만 보여 준다
      const before = slot.programs.find((x) => x.id === slot.claim);
      if (before) before.left++;
      p.left = Math.max(0, p.left - 1);
      slot.claim = p.id;
      flash = { ok: true, text: `신청에 성공하였습니다 · ${p.name}`, note: DRY };
      repick.delete(slot.slug);
      remember();
    } else {
      try {
        const res = await api('POST', `/api/student/group/${encodeURIComponent(key)}/apply`, { requestId: newRequestId(), picks: [{ slug: slot.slug, programId: p.id }] });
        view = res.group;
        const o = res.outcomes[0];
        flash = o && o.ok ? { ok: true, text: `신청에 성공하였습니다 · ${p.name}` } : { ok: false, text: o ? o.message : '신청하지 못했습니다. 다시 눌러 주세요.' };
        if (o && o.ok) repick.delete(slot.slug);
      } catch (e) {
        if (e.status === 401) { busy = false; return start(); }
        // 결과를 받지 못했으면 지금 상태를 다시 읽어, 들어갔는지 그대로 보여 준다
        let ok = false;
        try { view = await api('GET', `/api/student/group/${encodeURIComponent(key)}`); ok = view.slots.some((s) => s.slug === slot.slug && s.claim === p.id); } catch (e2) { /* 아래 안내로 충분 */ }
        if (ok) repick.delete(slot.slug);
        flash = ok ? { ok: true, text: `신청에 성공하였습니다 · ${p.name}` } : { ok: false, text: e.network || e.status >= 500 ? '연결이 불안정해 신청되지 않았습니다. 다시 눌러 주세요.' : e.message };
      }
    }
    busy = false;
    redraw();
  }

  // ── 선착순 · 1~3지망: 적어 내는 순간 1지망부터 자리가 있는 곳으로 바로 신청된다 ──
  let ranks = [null, null, null]; // 고르는 중인 지망
  let editing = false; // 신청한 뒤 다시 고르는 중
  const RANKS = ['1지망', '2지망', '3지망'];

  function rankedCard(slot) {
    const mine = slot.programs.find((p) => p.id === slot.claim);
    if (mine && !editing) {
      return el('section', { class: 'card ok', 'data-slug': slot.slug },
        el('div', { class: 'muted small' }, '신청 완료'),
        el('div', { class: 'result-name' }, mine.name),
        mine.place ? el('p', {}, mine.place) : null,
        el('button', { class: 'gray', disabled: busy, onclick: () => askRepick(() => { editing = true; ranks = [null, null, null]; flash = null; redraw(); }) }, '다시 고르기'));
    }
    const n = Math.min(3, slot.programs.length);
    // 꼭 골라야 하는 지망 수: 아직 자리가 남은 프로그램(과 지금 내 자리)이 모자라면 그만큼만
    const need = Math.max(1, Math.min(view.minPrefs || 1, slot.programs.filter((p) => p.left > 0 || p.id === slot.claim).length));
    const rows = [];
    for (let i = 0; i < n; i++) {
      const sel = el('select', { 'aria-label': RANKS[i], disabled: busy, onchange: () => { ranks[i] = sel.value ? Number(sel.value) : null; redraw(); } },
        el('option', { value: '' }, i < need ? '선택' : '선택 안 함'),
        slot.programs.map((p) => {
          const full = p.left <= 0 && p.id !== slot.claim;
          const taken = ranks.some((v, j) => j !== i && v === p.id);
          return el('option', { value: String(p.id), disabled: full || taken, selected: ranks[i] === p.id }, full ? `${p.name} · 마감` : `${p.name} · ${p.left}자리`);
        }));
      rows.push(el('div', { class: 'rank plain' }, el('span', { class: 'tag' }, RANKS[i], i < need ? el('small', {}, '필수') : null), sel));
    }
    return el('section', { class: 'card', 'data-slug': slot.slug }, need > 1 ? el('div', { class: 'banner info' }, `${need}지망까지 모두 골라야 신청할 수 있습니다`) : null, rows,
      el('p', {}, el('button', { class: 'primary big', disabled: busy || ranks.filter((v) => v).length < need, onclick: () => askRanked(slot) }, '신청')),
      mine ? el('button', { class: 'link', onclick: () => { editing = false; redraw(); } }, '취소 · 지금 신청 그대로 두기') : null);
  }

  function askRanked(slot) {
    const prefs = ranks.filter((v) => v);
    const nameOf = (id) => (slot.programs.find((p) => p.id === id) || { name: '?' }).name;
    const mine = slot.programs.find((p) => p.id === slot.claim);
    const done = (ok) => { dlg.close(); dlg.remove(); if (ok) claimRanked(slot, prefs); };
    const dlg = el('dialog', { class: 'confirm', 'aria-label': '신청 확인' },
      el('h2', {}, '이대로 신청할까요?'),
      el('ol', { class: 'plain' }, prefs.map((id, i) => el('li', {}, el('b', {}, RANKS[i]), nameOf(id)))),
      el('p', { class: 'confirm-text' }, '1지망부터 자리가 있는 곳으로 바로 신청됩니다.' + (mine ? `\n지금 신청한 ‘${mine.name}’ 자리는 취소됩니다.` : '')),
      el('div', { class: 'row' }, el('button', { class: 'gray', onclick: () => done(false) }, '수정'),
        el('button', { class: 'primary grow', autofocus: true, onclick: () => done(true) }, '신청')));
    dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); done(false); });
    document.body.append(dlg);
    dlg.showModal();
  }

  async function claimRanked(slot, prefs) {
    if (busy) return;
    busy = true;
    flash = null;
    redraw();
    const nameOf = (id) => (slot.programs.find((p) => p.id === id) || { name: '' }).name;
    const won = (rank, id) => {
      flash = { ok: true, text: rank === 1 ? `신청 완료 · ${nameOf(id)}` : `신청 완료 · ${rank}지망 ${nameOf(id)} (앞 지망은 마감)` };
      editing = false;
      ranks = [null, null, null];
    };
    const lost = { ok: false, text: '고른 곳이 모두 마감되었습니다. 남은 곳에서 다시 골라 주세요.' };
    if (PREVIEW) {
      // 미리보기: 실제로 신청하지 않고, 신청한 뒤의 화면만 보여 준다
      const i = prefs.findIndex((id) => { const p = slot.programs.find((x) => x.id === id); return p && (p.left > 0 || p.id === slot.claim); });
      if (i < 0) flash = lost;
      else {
        const before = slot.programs.find((x) => x.id === slot.claim);
        const p = slot.programs.find((x) => x.id === prefs[i]);
        if (before) before.left++;
        p.left = Math.max(0, p.left - 1);
        slot.claim = p.id;
        won(i + 1, p.id);
      }
      flash.note = DRY;
      remember();
    } else {
      try {
        const res = await api('POST', `/api/student/group/${encodeURIComponent(key)}/apply-ranked`, { requestId: newRequestId(), slug: slot.slug, prefs });
        view = res.group;
        if (res.ok) won(res.rank, res.programId);
        else flash = res.message ? { ok: false, text: res.message } : lost;
      } catch (e) {
        if (e.status === 401) { busy = false; return start(); }
        let claimed = null;
        try { view = await api('GET', `/api/student/group/${encodeURIComponent(key)}`); claimed = (view.slots.find((s) => s.slug === slot.slug) || {}).claim; } catch (e2) { /* 아래 안내로 충분 */ }
        if (claimed && prefs.includes(claimed)) won(prefs.indexOf(claimed) + 1, claimed);
        else flash = { ok: false, text: e.network || e.status >= 500 ? '연결이 불안정해 신청되지 않았습니다. 다시 눌러 주세요.' : e.message };
      }
    }
    busy = false;
    redraw();
    window.scrollTo(0, 0);
  }

  function slotCard(slot) {
    const mine = slot.programs.find((p) => p.id === slot.claim);
    const head = (chip) => el('div', { class: 'row slot-head' }, el('h2', { class: 'grow' }, slot.label), chip);
    if (slot.status !== 'open') {
      return el('section', { class: 'card', 'data-slug': slot.slug }, head(el('span', { class: 'state' }, STATUS[slot.status] || '')),
        mine ? el('p', {}, el('b', {}, mine.name), slot.byTeacher ? ' · 선생님 입력' : '') : el('p', { class: 'muted' }, slot.status === 'closed' ? '신청하지 않음 · 남은 자리에 배정됩니다' : '아직 신청하지 않음'));
    }
    if (view.ranked) return rankedCard(slot);
    if (mine && !repick.has(slot.slug)) {
      // 신청을 마친 시간대: 내 자리만 보여 주고, 바꾸려면 경고 창을 거친다
      return el('section', { class: 'card ok', 'data-slug': slot.slug }, head(el('span', { class: 'state ok' }, '신청 완료')),
        el('div', { class: 'result-name' }, mine.name),
        [mine.description, mine.place].filter(Boolean).length ? el('p', {}, [mine.description, mine.place].filter(Boolean).join(' · ')) : null,
        el('button', { class: 'gray', disabled: busy, onclick: () => askRepick(() => { repick.add(slot.slug); flash = null; redraw(); }) }, '다시 고르기'));
    }
    const used = usedElsewhere(slot);
    return el('section', { class: 'card', 'data-slug': slot.slug },
      head(mine ? el('span', { class: 'state ok' }, '다시 고르는 중') : el('span', { class: 'state todo' }, '신청 전')),
      slot.programs.map((p) => {
        const isMine = p.id === slot.claim;
        const full = p.left <= 0 && !isMine;
        const dup = !isMine && used.has(dkOf(slot, p));
        const clash = clashNames(slot, p);
        return el('button', {
          type: 'button', class: 'pick' + (isMine ? ' on' : '') + (full ? ' full' : ''), disabled: isMine || full || dup || busy,
          onclick: () => askClaim(slot, p),
        },
          el('span', { class: 'grow' }, el('b', {}, p.name), [p.description, p.place].filter(Boolean).length ? el('small', {}, [p.description, p.place].filter(Boolean).join(' · ')) : null,
            clash.length ? el('small', { class: 'clash' }, `중복 신청 불가 · ${clash.join(', ')}`) : null),
          el('span', { class: 'left' }, isMine ? '신청 완료 ✓' : dup ? (norm(used.get(dkOf(slot, p))) === norm(p.name) ? '다른 시간에 신청함' : '중복 신청 불가') : full ? '마감' : `신청 가능 · ${p.left}자리`));
      }),
      mine ? el('button', { class: 'link', onclick: () => { repick.delete(slot.slug); redraw(); } }, '취소 · 지금 신청 그대로 두기') : null);
  }

  // ── 자유학기(시간이 여럿): 요일과 프로그램을 한 장에 펼쳐 놓고 시간마다 하나씩 누른다 → 최종 확인 → 신청 ──
  const REVIEW = 'review', EDIT = 'edit';
  let at = null; // 최종 확인(REVIEW) · 다 신청한 뒤 다시 펼쳐 봄(EDIT) · 없으면 상황에 맞는 첫 화면
  const isBundle = () => !info.solo && !view.ranked && view.slots.length > 1;
  const DAYS = '월화수목금토일';
  /** "1기 주제선택 월2,3" → 기 · 요일 · 교시. 다르게 적은 시간은 적은 그대로 보여 준다 */
  function when(slot) {
    const m = /^(\d+기)\s+(.+)$/.exec(slot.label);
    const rest = m ? m[2] : slot.label;
    const time = slot.area && rest.startsWith(slot.area) ? rest.slice(slot.area.length).trim() : rest;
    const t = /^([월화수목금토일])(?:요일)?\s*(\d+(?:\s*[,·~-]\s*\d+)*)\s*(?:교시)?$/.exec(time);
    const hours = t ? t[2].replace(/\s/g, '').replace(/,/g, '·') + '교시' : '';
    return { term: m ? m[1] : '', day: t ? t[1] + '요일' : time, hours, time: t ? `${t[1]}요일 ${hours}` : time, short: t ? `${t[1]} ${hours}` : time,
      sort: [m ? parseInt(m[1], 10) : 0, t ? DAYS.indexOf(t[1]) : 9, t ? parseInt(t[2], 10) : 0] };
  }
  /** 시간표 순서: 기 → 요일 → 교시 */
  const inOrder = () => view.slots.map((slot, i) => ({ slot, i, w: when(slot) })).sort((a, b) => a.w.sort[0] - b.w.sort[0] || a.w.sort[1] - b.w.sort[1] || a.w.sort[2] - b.w.sort[2] || a.i - b.i);
  /** 학생에게 보이는 영역 이름: 「주제 선택」「진로 탐색」 */
  const areaName = (a) => ({ 주제선택: '주제 선택', 진로탐색: '진로 탐색' })[a] || a || '';
  const fullName = (w, slot) => [w.term, w.time, areaName(slot.area)].filter(Boolean).join(' · ');
  // 고른 것은 「최종 확인」에서 신청하기를 누를 때까지 이 창에만 담아 둔다(자리는 신청할 때 잡힌다)
  const drafts = new Map(); // 칸 → 고른 프로그램
  const lost = new Map(); // 칸 → 다시 골라야 하는 까닭(고르는 사이 자리가 찼거나 신청이 거절됨)
  const refused = new Set(); // 자리는 보이지만 다른 학생 몫이라 서버가 받지 않은 프로그램
  let told = ''; // 「고르지 못한 칸은 랜덤 배정」을 이미 알려 준 칸들(같은 상황에서 창을 또 띄우지 않게)
  let draftOwner = null;
  const draftKey = () => `free-draft:${key}:${view.student.grade}-${view.student.class}-${view.student.number}`;
  function saveDrafts() {
    if (PREVIEW) return;
    try { if (drafts.size) sessionStorage.setItem(draftKey(), JSON.stringify([...drafts])); else sessionStorage.removeItem(draftKey()); } catch (e) { /* 새로 고치면 다시 고르면 된다 */ }
  }
  /** 화면을 새로 고쳐도 고르던 것이 남게 불러오고, 그사이 못 고르게 된 것은 빼고 까닭을 남긴다 */
  function tidyDrafts() {
    if (!PREVIEW && draftOwner !== draftKey()) {
      draftOwner = draftKey(); drafts.clear(); lost.clear(); refused.clear(); told = '';
      try { for (const [slug, id] of JSON.parse(sessionStorage.getItem(draftKey()) || '[]')) if (id) drafts.set(slug, id); } catch (e) { /* 없는 것으로 본다 */ }
    }
    for (const [slug, id] of [...drafts]) {
      const slot = view.slots.find((x) => x.slug === slug), p = slot && slot.programs.find((x) => x.id === id);
      if (!p || slot.status !== 'open' || slot.claim === id) { drafts.delete(slug); continue; }
      if (p.left <= 0) { drafts.delete(slug); lost.set(slug, `‘${p.name}’ 자리가 찼습니다`); }
    }
    for (const slug of [...lost.keys()]) if (drafts.has(slug)) lost.delete(slug);
    saveDrafts();
  }
  const picked = (slot) => slot.programs.find((p) => p.id === (drafts.get(slot.slug) || slot.claim)) || null;

  /** 다른 칸에서 고른(또는 이미 신청한) 것과 겹쳐 들을 수 없는 프로그램: 겹침 기준 값 → { 이름, 칸, 신청했는지 } */
  function takenBy(slot) {
    const out = new Map();
    for (const other of view.slots) {
      if (other.slug === slot.slug) continue;
      for (const id of [other.claim, drafts.get(other.slug)]) {
        const p = id && other.programs.find((x) => x.id === id);
        if (p) out.set(dkOf(other, p), { name: p.name, w: when(other), claimed: id === other.claim, slug: other.slug });
      }
    }
    return out;
  }
  const canTake = (slot) => { const taken = takenBy(slot); return slot.programs.some((p) => p.left > 0 && !refused.has(p.id) && !taken.has(dkOf(slot, p))); };
  /**
   * 남은 자리가 모두 다른 칸에 고른 것과 겹칠 때: 그 까닭이 된 칸.
   * 그 칸을 바꾸면 이 칸도 고를 수 있다. 바꾸지 않으면 고른 것까지만 신청하고, 이 칸은 랜덤 배정된다.
   */
  function blocker(slot) {
    if (canTake(slot)) return null;
    const taken = takenBy(slot);
    const src = slot.programs.filter((p) => p.left > 0).map((p) => taken.get(dkOf(slot, p))).filter((x) => x && !x.claimed).pop();
    if (!src) return null;
    const other = view.slots.find((x) => x.slug === src.slug), used = takenBy(other);
    return { ...src, canChange: other.programs.some((p) => p.left > 0 && p.id !== drafts.get(other.slug) && !used.has(dkOf(other, p))) };
  }
  /** 아직 고를 수 있는데 안 고른 칸 · 고를 자리가 없어 비워 두는 칸 */
  const unpicked = () => inOrder().filter((x) => x.slot.status === 'open' && !picked(x.slot) && canTake(x.slot));
  const noSeat = () => inOrder().filter((x) => x.slot.status === 'open' && !picked(x.slot) && !canTake(x.slot));
  /** 화면에 보이는 칸으로 옮긴다(틀 밖까지 스크롤하지 않게 이 화면만) */
  function goTo(slug) {
    const n = [...document.querySelectorAll('[data-slug]')].find((x) => x.getAttribute('data-slug') === slug);
    if (n) window.scrollTo({ top: n.getBoundingClientRect().top + window.scrollY - 80, behavior: 'smooth' });
  }
  // 휴대전화의 「뒤로」는 신청 화면을 벗어나지 않고 앞 화면으로 돌아온다
  function openAt(where, slug) {
    if (!PREVIEW) history[history.state && history.state.pick ? 'replaceState' : 'pushState']({ pick: true }, ''); // 쌓지 않고 한 자리만 쓴다
    at = where; flash = null; renderForm();
    if (slug) goTo(slug);
  }
  function toBoard() { at = null; renderForm(); }
  window.addEventListener('popstate', () => { if (!view || !at || busy) return; document.querySelectorAll('dialog[open]').forEach((x) => { x.close(); x.remove(); }); flash = null; toBoard(); });

  const flashBar = () => (flash ? [el('div', { class: 'banner ' + (flash.ok ? 'ok' : 'bad') + ' flash', role: flash.ok ? 'status' : 'alert' }, flash.text), flash.note ? el('p', { class: 'muted small' }, flash.note) : null] : null);
  const whenCell = (w) => el('span', { class: 'bd-when' }, el('b', {}, w.day), w.hours ? el('span', {}, w.hours) : null);

  function renderBoard(note) {
    const list = inOrder(), open = list.filter((x) => x.slot.status === 'open'), all = list.length;
    const done = list.filter((x) => picked(x.slot)).length, blank = noSeat().length;
    const terms = [...new Set(list.map((x) => x.w.term))];
    const row = ({ slot, w }) => {
      const p = picked(slot), draft = drafts.has(slot.slug), on = slot.status === 'open', why = on && !p ? lost.get(slot.slug) : null;
      const inside = [whenCell(w),
        el('span', { class: 'bd-main' }, el('small', {}, areaName(slot.area)), p ? el('b', {}, p.name) : el('span', { class: 'bd-empty' }, why || (on ? (canTake(slot) ? '아직 안 골랐습니다' : '랜덤 배정 예정') : slot.status === 'closed' ? '남은 자리에 랜덤 배정됩니다' : '비어 있음')),
          p ? el('small', { class: draft ? 'bd-draft' : 'bd-done' }, [on ? (draft ? '선택됨 · 신청 전' : '신청 완료') : null, p.place, !draft && slot.byTeacher ? '선생님 입력' : null].filter(Boolean).join(' · ')) : null),
        on ? el('span', { class: 'bd-go' + (p ? '' : ' todo') }, p ? '바꾸기' : '고르기') : el('span', { class: 'state' }, STATUS[slot.status] || '')];
      return on ? el('button', { type: 'button', class: 'bd-row', 'data-slug': slot.slug, disabled: busy, 'aria-label': [fullName(w, slot), p ? p.name : null, p ? '바꾸기' : '고르기'].filter(Boolean).join(' · '), onclick: () => openAt(EDIT, slot.slug) }, inside)
        : el('div', { class: 'bd-row', 'data-slug': slot.slug }, inside);
    };
    mount(root, appbar(true),
      whoLine(),
      el('h1', {}, '내 자유학기 시간표'),
      note || null, flashBar(),
      open.length ? el('section', { class: 'card bd-sum ok' },
        el('div', { class: 'bd-count' }, el('b', {}, blank ? `활동 ${done}개` : `활동 ${all}개 모두`), ' 신청했습니다'),
        blank ? el('p', {}, `고르지 못한 ${blank}개는 랜덤 배정됩니다.`) : null,
        el('p', { class: 'muted' }, '이제 나가도 됩니다. 마감 전까지 바꿀 수 있습니다.')) : null,
      terms.map((term) => el('section', { class: 'card board' }, term ? el('h2', {}, term) : null, list.filter((x) => x.w.term === term).map(row))),
      open.length ? el('p', { class: 'muted' }, '먼저 신청한 순서로 자리가 정해집니다. 고르지 않은 시간은 마감 뒤 랜덤 배정됩니다.') : null,
      (TRIAL ? null : inquiryButton(PREVIEW, aboutMe)), foot());
  }

  const seats = new Map(); // 프로그램 → { label, text }: 자리 수만 바뀌면 그 글자만 고친다
  function setSeat(g, p) {
    g.label.textContent = g.text(p);
    g.label.classList.toggle('few', p.left > 0 && p.left <= 3);
  }
  function seatLabel(p, text) {
    const g = { label: el('span', { class: 'tile-state' }), text };
    seats.set(p.id, g);
    setSeat(g, p);
    return g.label;
  }
  // 「새로고침」: 누르면 바로 읽고, 잠깐 「확인함」으로 알려 준다(연달아 눌러 서버에 몰리지 않게 그동안 잠근다)
  let fresh = '새로고침', freshButton = null;
  function setFresh(text) {
    fresh = text;
    if (freshButton) { freshButton.textContent = text; freshButton.disabled = text === '확인 중…' || text === '확인함'; }
  }
  async function refreshNow() {
    if (busy || fresh === '확인 중…' || fresh === '확인함') return;
    setFresh('확인 중…');
    refused.clear(); // 그사이 자리가 풀렸을 수 있으니 다시 눌러 볼 수 있게
    const ok = PREVIEW || await pull();
    setFresh(ok ? '확인함' : '다시 누르기');
    if (ok) setTimeout(() => setFresh('새로고침'), 2000);
  }
  function refreshButton() {
    freshButton = el('button', { type: 'button', class: 'sp-fresh', onclick: refreshNow });
    setFresh(fresh);
    return freshButton;
  }
  // 남은 인원을 읽지 못하고 있으면(연결 끊김 · 서버 지연) 화면의 숫자가 예전 것임을 알려 준다. 다시 읽히면 저절로 돌아온다
  let stale = false, liveEl = null;
  function paintLive() {
    if (!liveEl) return;
    liveEl.classList.toggle('stale', stale);
    liveEl.replaceChildren(...(stale ? [el('b', {}, '연결이 끊겼습니다'), ' 남은 인원이 예전 숫자입니다 · 새로고침을 눌러 주세요'] : [el('b', {}, '남은 인원을 확인하고 선택하세요'), ' 5초마다 바뀝니다']));
  }
  function setStale(on) { if (stale !== on) { stale = on; paintLive(); } }
  function liveLine() { liveEl = el('p', { class: 'sp-live', role: 'status' }); paintLive(); return liveEl; }
  /** 자리 수 말고 달라진 것이 있는가(마감됨 · 내 신청 · 접수 상태 · 프로그램): 있으면 다시 그린다 */
  const shape = (v) => JSON.stringify(v.slots.map((x) => [x.slug, x.status, x.claim, !!x.result, x.byTeacher, x.programs.map((p) => [p.id, p.name, p.description, p.place, p.capacity, p.left > 0])]));
  function refresh(before) {
    if (!root.classList.contains('spread') || flash || shape(before) !== shape(view)) return redraw();
    for (const slot of view.slots) for (const p of slot.programs) { const g = seats.get(p.id); if (g) setSeat(g, p); }
  }

  /** 몇 개를 고르는지 줄여서: 총 6개 · 기마다 「1기 주제2 진탐1」, 그 오른쪽에 작은 새로고침 */
  const AREAS = ['주제선택', '진로탐색'], SHORT = { 주제선택: '주제', 진로탐색: '진탐' };
  function howMany(list, terms) {
    const lines = terms.map((term) => {
      const n = new Map();
      for (const x of list) if (x.w.term === term && x.slot.area) n.set(x.slot.area, (n.get(x.slot.area) || 0) + 1);
      const areas = [...n].sort((a, b) => (AREAS.indexOf(a[0]) + 1 || 9) - (AREAS.indexOf(b[0]) + 1 || 9)).map(([area, c]) => `${SHORT[area] || area}${c}`);
      const jump = () => { const t = [...document.querySelectorAll('.sp-term')].find((x) => x.dataset.term === term); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
      return areas.length ? el('li', {}, terms.length > 1 && term ? el('button', { type: 'button', class: 'sp-jump', 'aria-label': `${term}로 내려가기`, onclick: jump }, el('b', {}, term), areas.join(' ')) : [term ? el('b', {}, term) : null, areas.join(' ')]) : null;
    }).filter(Boolean);
    return [el('h1', {}, `총 활동 ${list.length}개 선택`), el('div', { class: 'sp-plan' }, el('ul', {}, lines), refreshButton()),
      liveLine()];
  }

  /** 펼친 화면: 기마다 요일이 나란히(휴대전화는 위아래로), 그 안에 프로그램이 모두 보인다. 누르면 바로 골라진다 */
  function renderSpread(note) {
    const list = inOrder(), terms = [...new Set(list.map((x) => x.w.term))], left = unpicked();
    const block = ({ slot, w }) => {
      const on = slot.status === 'open', now = picked(slot), taken = takenBy(slot);
      const mine = slot.programs.find((p) => p.id === slot.claim), stuck = on && !mine && !canTake(slot), b = stuck ? blocker(slot) : null;
      const tile = (p) => {
        const isMine = p === mine, sel = p === now, dup = !isMine && taken.get(dkOf(slot, p)), full = !isMine && p.left <= 0;
        const state = (q) => isMine ? (sel ? '신청 완료' : '지금 신청한 곳') : sel ? `선택됨 · ${q.left}명 가능` : full ? '마감' : dup ? `${[dup.w.term, dup.w.day].filter(Boolean).join(' ')}과 중복` : `${q.left}명 신청 가능`;
        return el('button', { type: 'button', role: 'radio', class: 'tile' + (sel ? ' on' : ''), 'aria-checked': sel ? 'true' : 'false', disabled: busy || ((full || !!dup) && !sel), onclick: () => choose(slot, p) },
          el('b', {}, p.name), seatLabel(p, state));
      };
      return el('section', { class: 'sp-slot' + (now ? ' done' : ''), 'data-slug': slot.slug },
        el('div', { class: 'sp-head' }, el('h3', {}, w.time || slot.label), el('span', {}, areaName(slot.area))),
        lost.has(slot.slug) && !now ? el('p', { class: 'sp-lost', role: 'alert' }, lost.get(slot.slug)) : null,
        !on ? el('p', { class: 'muted' }, now ? `${now.name} · 신청 완료` : STATUS[slot.status] || '')
          : [stuck ? el('div', { class: 'sp-note' }, el('p', {}, el('b', {}, b ? '겹치는 프로그램만 남았습니다.' : '고를 자리가 없습니다.'), ' 이 시간은 랜덤 배정됩니다.'),
              b && b.canChange ? el('button', { class: 'mini', onclick: () => goTo(b.slug) }, `‘${b.name}’ 바꾸기`) : null) : null,
            el('div', { class: 'tiles', role: 'radiogroup', 'aria-label': fullName(w, slot) }, slot.programs.map(tile))]);
    };
    const done = list.filter((x) => picked(x.slot)).length;
    mount(root, appbar(true),
      at === EDIT && !left.length && !drafts.size ? el('button', { class: 'link pk-back', onclick: () => { flash = null; toBoard(); } }, '← 내 시간표로') : null,
      whoLine(),
      howMany(list, terms),
      note || null, flashBar(),
      terms.map((term) => el('section', { class: 'sp-term', 'data-term': term || '' }, term ? el('h2', {}, term) : null, el('div', { class: 'sp-days' }, list.filter((x) => x.w.term === term).map(block)))),
      (TRIAL ? null : inquiryButton(PREVIEW, aboutMe)), foot(),
      drafts.size || left.length ? [el('div', { class: 'actionbar-space' }), el('div', { class: 'actionbar sp-bar' }, el('div', { class: 'actionbar-in' },
        el('div', { class: 'sp-count', role: 'status' }, el('b', {}, `${done}/${list.length}개 선택`), el('div', { class: 'bd-bar', 'aria-hidden': 'true' }, list.map((x) => el('i', { class: picked(x.slot) ? 'on' : '' })))),
        left.length ? el('button', { class: 'primary big', disabled: busy, onclick: () => goTo(left[0].slot.slug) }, done ? `활동 ${left.length}개 더 선택하기` : `활동 ${left.length}개 선택하기`)
          : el('button', { class: 'primary big', disabled: busy, onclick: () => openAt(REVIEW) }, '최종 확인하기')))] : null);
  }
  /** 고를 수 있는 칸은 다 골랐고 남은 칸은 모두 막혔을 때: 고른 것만 신청하고 나머지는 랜덤 배정된다고 한 번 알려 준다 */
  function tellRandom() {
    const blank = noSeat();
    if (!drafts.size || !blank.length || unpicked().length) { told = ''; return; }
    const now = blank.map((x) => x.slot.slug).join();
    if (told === now || document.querySelector('dialog[open]')) return;
    told = now;
    const close = (go) => { dlg.close(); dlg.remove(); if (go && drafts.size) openAt(REVIEW); };
    const dlg = el('dialog', { class: 'confirm stack', 'aria-label': '랜덤 배정 안내' }, el('h2', {}, '더 고를 수 있는 자리가 없습니다'),
      el('p', { class: 'confirm-text' }, `지금 고른 ${drafts.size}개로 신청하고,\n고르지 못한 ${blank.length}개는 랜덤 배정됩니다.`),
      el('ul', { class: 'rand-list' }, blank.map(({ slot, w }) => el('li', {}, fullName(w, slot)))),
      el('div', { class: 'row' }, el('button', { class: 'primary', autofocus: true, onclick: () => close(true) }, '최종 확인하기'), el('button', { class: 'gray', onclick: () => close(false) }, '다시 고르기')));
    dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); close(false); });
    document.body.append(dlg);
    dlg.showModal();
  }
  /** 타일을 누름: 고르기 · 한 번 더 누르면 취소 · 이미 신청한 것을 누르면 원래대로 */
  function choose(slot, p) {
    if (p.id === slot.claim || drafts.get(slot.slug) === p.id) drafts.delete(slot.slug); else drafts.set(slot.slug, p.id);
    lost.delete(slot.slug); flash = null; saveDrafts(); redraw();
    const t = [...document.querySelectorAll('[data-slug]')].find((x) => x.getAttribute('data-slug') === slot.slug), i = slot.programs.indexOf(p);
    if (t) t.querySelectorAll('button.tile')[i].focus({ preventScroll: true }); // 글쇠판으로 고르는 학생의 자리를 잃지 않게
  }

  /** 최종 확인: 고른 것을 시간표 순서로 한 장에 보여 주고, 여기서만 신청한다 */
  function renderReview() {
    const list = inOrder(), n = drafts.size, terms = [...new Set(list.map((x) => x.w.term))];
    const empty = list.filter((x) => x.slot.status === 'open' && !picked(x.slot)).length;
    const row = ({ slot, w }) => {
      const p = picked(slot), draft = drafts.has(slot.slug), was = draft && slot.programs.find((x) => x.id === slot.claim);
      return el('div', { class: 'bd-row' }, whenCell(w),
        el('span', { class: 'bd-main' }, el('small', {}, areaName(slot.area)), p ? el('b', {}, p.name) : el('span', { class: 'bd-empty' }, lost.get(slot.slug) || (canTake(slot) ? '고르지 않음' : '랜덤 배정 예정')),
          was ? el('small', {}, `지금 신청한 ‘${was.name}’ 자리는 취소됩니다`) : p && !draft ? el('small', { class: 'bd-done' }, '이미 신청함') : p && p.place ? el('small', {}, p.place) : null),
        slot.status === 'open' ? el('button', { type: 'button', class: 'mini gray', disabled: busy, 'aria-label': fullName(w, slot) + ' 고치기', onclick: () => openAt(null, slot.slug) }, '고치기') : null);
    };
    mount(root, appbar(true),
      el('button', { class: 'link pk-back', disabled: busy, onclick: () => { flash = null; toBoard(); } }, '← 더 고르기'),
      flashBar(),
      el('div', { class: 'pk-head' }, el('h1', {}, '최종 확인'), el('p', { class: 'bd-warn' }, '아직 신청 전입니다. 맞으면 아래 「신청하기」를 누르세요.')),
      terms.map((term) => el('section', { class: 'card board' }, term ? el('h2', {}, term) : null, list.filter((x) => x.w.term === term).map(row))),
      empty ? el('p', { class: 'muted' }, `고르지 못한 ${empty}개는 마감 뒤 랜덤 배정됩니다.`) : null,
      // 화면 아래에 붙여 두면 목록을 가린다: 여섯 칸을 다 보고 누르게 맨 끝에 둔다
      el('div', { class: 'actionbar flat' }, el('div', { class: 'actionbar-in' }, el('button', { class: 'primary big', disabled: !n || busy, onclick: submitAll }, busy ? '신청하는 중…' : n === list.length ? `활동 ${n}개 모두 신청하기` : `활동 ${n}개 신청하기`))));
  }

  /** 고른 칸을 한 번에 신청한다. 칸마다 따로 판정하므로, 잡힌 칸은 확정되고 못 잡은 칸만 다시 고르게 한다 */
  async function submitAll() {
    if (busy || !drafts.size) return;
    const sent = [...drafts];
    busy = true; flash = null; redraw();
    const failed = new Map(); // 칸 → 까닭
    let trouble = null; // 결과를 받지 못함
    if (PREVIEW) {
      for (const [slug, id] of sent) {
        const slot = view.slots.find((x) => x.slug === slug), before = slot.programs.find((x) => x.id === slot.claim), p = slot.programs.find((x) => x.id === id);
        if (before) before.left++;
        p.left = Math.max(0, p.left - 1);
        slot.claim = id;
      }
      remember();
    } else {
      try {
        const res = await api('POST', `/api/student/group/${encodeURIComponent(key)}/apply`, { requestId: newRequestId(), picks: sent.map(([slug, programId]) => ({ slug, programId })) });
        view = res.group;
        for (const o of res.outcomes) if (!o.ok) failed.set(o.slug, o.message);
      } catch (e) {
        if (e.status === 401) { busy = false; return start(); }
        trouble = e.network || e.status >= 500 ? '연결이 불안정합니다. 아래 「신청하기」를 다시 눌러 주세요.' : e.message;
        try { view = await api('GET', `/api/student/group/${encodeURIComponent(key)}`); } catch (e2) { /* 아래 안내로 충분 */ }
      }
    }
    busy = false;
    const got = sent.filter(([slug, id]) => view.slots.some((x) => x.slug === slug && x.claim === id));
    for (const [slug] of got) drafts.delete(slug);
    if (trouble && got.length < sent.length) { saveDrafts(); flash = { ok: false, text: trouble }; redraw(); return window.scrollTo(0, 0); }
    for (const [slug] of sent) if (drafts.has(slug)) {
      const slot = view.slots.find((x) => x.slug === slug), p = slot && slot.programs.find((x) => x.id === drafts.get(slug));
      if (p && p.left > 0 && failed.has(slug)) refused.add(p.id);
      lost.set(slug, p && p.left <= 0 ? `‘${p.name}’ 자리가 찼습니다` : failed.get(slug) || '신청하지 못했습니다');
      drafts.delete(slug);
    }
    saveDrafts();
    const miss = sent.length - got.length;
    const why = sent.filter(([slug]) => lost.has(slug)).map(([slug]) => { const slot = view.slots.find((x) => x.slug === slug), w = slot && when(slot); return slot ? `${[w.term, w.time].filter(Boolean).join(' ')} · ${lost.get(slug)}` : ''; });
    flash = miss ? { ok: false, text: [got.length ? `${got.length}개는 신청되었고, ${miss}개는 신청하지 못했습니다. 그 시간만 다시 골라 주세요.` : '신청하지 못했습니다. 다시 골라 주세요.', ...why, '고를 자리가 없는 시간은 랜덤 배정됩니다. 신청된 활동은 그대로입니다.'].join('\n') }
      : PREVIEW ? { ok: true, text: DRY } : null; // 신청 결과는 바로 아래 큰 글씨가 알려 준다
    toBoard();
  }
  /** 고르기만 하고 나가려 할 때: 신청한 줄 알고 나가지 않게 한 번 알려 준다 */
  function leave(go) {
    if (PREVIEW || !view || !drafts.size) return go();
    const done = (ok) => { dlg.close(); dlg.remove(); if (ok) go(); };
    const dlg = el('dialog', { class: 'confirm', 'aria-label': '나가기 확인' }, el('h2', {}, '아직 신청하지 않았습니다'),
      el('p', { class: 'confirm-text' }, `고른 활동 ${drafts.size}개는 신청 전입니다.\n지금 나가면 자리가 잡히지 않습니다.`),
      el('div', { class: 'row' }, el('button', { class: 'gray', onclick: () => done(true) }, '나가기'), el('button', { class: 'primary grow', autofocus: true, onclick: () => done(false) }, '계속 신청하기')));
    dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); done(false); });
    document.body.append(dlg);
    dlg.showModal();
  }

  const redraw = () => { const y = window.scrollY; mount.still = true; renderForm(); window.scrollTo(0, y); };

  function renderForm(note) {
    const open = view.slots.filter((s) => s.status === 'open');
    const todo = open.filter((s) => !s.claim).length;
    if (view.slots.some((s) => s.result)) { root.classList.remove('spread'); return renderResult(); }
    if (!PREVIEW && view.consent && !view.consent.agreed) { // 학교가 켠 온라인 동의
      return mount(root, appbar(true), el('div', { class: 'who' }, `${view.student.grade}-${view.student.class}-${view.student.number} ${view.student.name}`),
        consentScreen(view.consent, async (agree) => { view.consent = (await api('POST', '/api/student/consent', { agree })).consent; renderForm(); }));
    }
    if (isBundle()) {
      tidyDrafts();
      if (at === REVIEW && (drafts.size || busy)) { root.classList.remove('spread'); renderReview(); return watch(true); }
      if (at === REVIEW) at = null;
      const spread = open.length > 0 && (at === EDIT || drafts.size > 0 || unpicked().length > 0);
      root.classList.toggle('spread', spread);
      if (spread) { renderSpread(note); tellRandom(); } else renderBoard(note);
      return watch(open.length > 0 || view.slots.some((s) => ['scheduled', 'closed', 'paused', 'before'].includes(s.status)));
    }
    mount(root, appbar(true),
      el('div', { class: 'who' }, `${view.student.grade}-${view.student.class}-${view.student.number} ${view.student.name}`),
      el('h1', {}, open.length ? '신청하기' : '내 신청'),
      note || null,
      flash ? el('div', { class: 'banner ' + (flash.ok ? 'ok' : 'bad') + ' flash', role: flash.ok ? 'status' : 'alert' }, flash.text) : null,
      flash && flash.note ? el('div', { class: 'banner info' }, flash.note) : null,
      open.length && view.slots.length > 1 ? el('div', { class: todo ? 'banner warn' : 'banner ok' }, todo ? `아직 신청하지 않은 시간 ${todo}개` : '모두 신청했습니다') : null,
      view.slots.map(slotCard),
      open.length && view.slots.length > 1 ? el('p', { class: 'muted' }, '같은 프로그램은 한 번만 들을 수 있습니다. 이름이 같거나 ‘중복 신청 불가’로 적힌 프로그램은 중복해서 신청할 수 없습니다.') : null,
      open.length ? el('p', { class: 'muted' }, '먼저 신청한 순서로 자리가 정해집니다. 신청하지 않으면 마감 뒤 남은 자리에 배정됩니다.') : null,
      (TRIAL ? null : inquiryButton(PREVIEW, aboutMe)), foot());
    watch(open.length > 0 || view.slots.some((s) => ['scheduled', 'closed', 'paused', 'before'].includes(s.status)));
  }

  /**
   * 배정 결과: 기별로 묶은 시간표 한 장. 시간대마다 어디에 가는지와 장소를 한눈에 본다.
   * 직접 잡은 곳과 남은 자리로 들어간 곳은 작은 꼬리표로만 구분한다.
   */
  function renderResult() {
    const terms = [];
    for (const { slot: s, w } of inOrder()) {
      const term = w.term;
      let t = terms.find((x) => x.term === term);
      if (!t) terms.push((t = { term, slots: [] }));
      t.slots.push({ ...s, short: s.area && isBundle() ? `${w.short} ${s.area}` : s.label });
    }
    const done = view.slots.filter((s) => s.result).length;
    const row = (s) => el('div', { class: 'tt-row' },
      view.slots.length > 1 ? el('span', { class: 'tt-slot' + (s.area === '진로탐색' ? ' career' : '') }, s.short) : null,
      s.result
        ? el('div', { class: 'tt-main' }, el('b', {}, s.result.programName), s.result.place ? el('span', {}, s.result.place) : null)
        : el('div', { class: 'tt-main wait' }, el('b', {}, '발표 전'), el('span', {}, STATUS[s.status] || '')),
      s.result ? el('span', { class: 'tt-how' + (s.result.picked ? ' picked' : '') }, s.result.picked ? '내가 고름' : '남은 자리') : null);
    mount(root, appbar(true),
      el('div', { class: 'hero result-hero' }, el('div', { class: 'hero-sub' }, `${view.student.grade}학년 ${view.student.class}반 ${view.student.number}번`),
        el('h1', {}, view.student.name), el('div', { class: 'hero-sub' }, view.slots.length > 1 ? `배정 결과 · 시간대 ${done}개` : '배정 결과')),
      terms.map((t) => el('section', { class: 'card timetable' }, t.term ? el('h2', {}, t.term) : null, t.slots.map(row))),
      (TRIAL ? null : inquiryButton(PREVIEW, aboutMe)), foot());
    watch(view.slots.some((s) => !s.result));
  }

  /** 남은 자리와 단계가 바뀌는 것을 따라간다 */
  /** 남은 자리와 접수 상태를 새로 읽는다(5초마다 저절로, 또는 「새로고침」). 읽지 못하면 false */
  async function pull() {
    const before = view, wasOpen = view.slots.some((s) => s.status === 'open');
    let got;
    try { got = await api('GET', `/api/student/group/${encodeURIComponent(key)}`); } catch (e) { if (e.status === 401) { clearInterval(timer); start(); } else setStale(true); return false; }
    setStale(false);
    if (busy || view !== before) return true; // 읽는 사이에 신청했으면 그 결과가 더 새것이다
    view = got;
    if (wasOpen && !view.slots.some((s) => s.status === 'open') && !view.slots.some((s) => s.result)) flash = { ok: false, text: '접수가 마감되었습니다 · 지금은 신청하거나 바꿀 수 없습니다' };
    if (isBundle()) refresh(before); else redraw();
    return true;
  }
  let watching = false;
  const idle = () => !(document.hidden || busy || document.querySelector('dialog[open]') || (document.activeElement && document.activeElement.tagName === 'SELECT'));
  function watch(on) {
    clearInterval(timer);
    watching = !!on && !PREVIEW;
    if (!watching) return;
    timer = setInterval(() => {
      if (idle()) pull();
    }, 5000);
  }
  // 화면을 껐다 켜거나 다른 앱에 다녀오면 5초를 기다리지 않고 바로 다시 읽는다. 연결이 돌아왔을 때도 같다
  const wake = () => { if (watching && idle()) pull(); };
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);
  window.addEventListener('offline', () => { if (watching) setStale(true); });

  // ── 선착순이 아닌(예전 방식) 묶음: 시간대 목록 ──
  function renderList() {
    const g = info;
    const open = g.slots.filter((s) => s.status === 'open');
    const left = open.filter((s) => s.submitted === false).length;
    const state = (s) => {
      if (s.result) return el('span', { class: 'state ok' }, '배정');
      if (s.submitted) return el('span', { class: 'state ok' }, '제출함');
      if (s.submitted === false && s.status === 'open') return el('span', { class: 'state todo' }, '아직 안 냄');
      return el('span', { class: 'state' }, STATUS[s.status] || '');
    };
    mount(root, appbar(false),
      el('div', { class: 'hero' }, el('h1', {}, g.slots.some((s) => s.result) ? '배정 결과' : '시간대별 신청')),
      g.student ? el('div', { class: 'who' }, `${g.student.grade}-${g.student.class}-${g.student.number} ${g.student.name}`) : el('div', { class: 'banner info' }, '시간대를 눌러 들어가세요 · 본인 확인은 한 번만 합니다'),
      g.student && open.length ? el('div', { class: left ? 'banner warn' : 'banner ok' }, left ? `아직 내지 않은 시간대 ${left}개` : '모든 시간대를 냈습니다') : null,
      el('section', { class: 'card' }, g.slots.map((s) => el('a', { class: 'prog row slot', href: `/r/${s.slug}` },
        el('div', { class: 'grow' }, el('b', {}, s.label), s.result ? el('span', { class: 'slot-result' }, s.result.programName + (s.result.place ? ` · ${s.result.place}` : '')) : null),
        state(s)))),
      foot());
  }

  // 뒤로가기 캐시로 이전 학생 화면이 되살아나지 않게 한다.
  window.addEventListener('pageshow', (ev) => { if (ev.persisted) location.reload(); });
  start();
})();
