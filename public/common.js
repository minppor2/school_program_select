'use strict';
/* 공통 도구. 화면 내용은 항상 textContent 로 넣어 입력값이 스크립트로 실행되지 않게 한다. */
function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'value') node.value = v;
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

class ApiError extends Error {
  constructor(status, error) {
    super((error && error.message) || '요청을 처리하지 못했습니다.');
    this.status = status;
    this.code = error && error.code;
    this.data = error || {};
  }
}

/** network: true 이면 서버에 닿지 못했거나 응답을 받지 못한 경우(저장 여부를 모름) */
async function api(method, url, body) {
  let res;
  const send = () => fetch(url, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  // 두 번 가도 결과가 같은 요청만 다시 보낸다: 조회, 요청 식별자(requestId)가 붙은 신청·수정, 학생 로그인·동의
  const safe = method === 'GET' || (body && body.requestId) || /^\/api\/student\/(login|consent)$/.test(url);
  try {
    res = await send();
  } catch (e) {
    // 많은 학생이 한꺼번에 누를 때 연결이 잠깐 끊길 수 있어 한 번만 다시 보낸다.
    try {
      if (!safe) throw e;
      await new Promise((r) => setTimeout(r, 400 + Math.floor(Math.random() * 600)));
      res = await send();
    } catch (e2) {
      const err = new ApiError(0, { code: 'NETWORK', message: '서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.' });
      err.network = true;
      throw err;
    }
  }
  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    data = null;
  }
  if (!res.ok) throw new ApiError(res.status, data && data.error);
  return data;
}

/** 요청 식별자. 보안 연결이 아닌 교내망(http)에서도 동작하도록 getRandomValues 를 쓴다. */
function newRequestId() {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

function fmtTime(isoString) {
  if (!isoString) return '';
  const d = new Date(isoString);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** 짧은 시각: 11/12 15:00 */
function fmtShort(isoString) {
  if (!isoString) return '';
  const d = new Date(isoString);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * 화면을 바꿔 그린다. 새 화면은 CSS 모션(차례로 올라오기)과 함께 나타난다.
 * 같은 화면을 값만 바꿔 다시 그릴 때는 직전에 mount.still = true 로 두면 모션과 스크롤 이동을 건너뛴다.
 */
function mount(root, ...nodes) {
  const still = mount.still === true;
  mount.still = false;
  root.classList.toggle('still', still);
  root.replaceChildren(...nodes.flat(Infinity).filter(Boolean));
  if (still) return;
  window.scrollTo(0, 0);
  countUp(root);
}

/** data-count 가 붙은 숫자를 0부터 올린다(카운터). '동작 줄이기' 설정이면 바로 최종값. */
function countUp(root) {
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  for (const node of root.querySelectorAll('[data-count]')) {
    const target = Number(node.getAttribute('data-count'));
    if (!Number.isFinite(target) || target === 0) continue;
    const started = performance.now() + 250;
    const duration = 700;
    node.textContent = '0';
    const tick = (now) => {
      const t = Math.min(1, Math.max(0, (now - started) / duration));
      node.textContent = String(Math.round(target * (1 - Math.pow(1 - t, 3))));
      if (t < 1 && node.isConnected) requestAnimationFrame(tick);
      else node.textContent = String(target);
    };
    requestAnimationFrame(tick);
  }
}

/** 학생: 선생님께 문의 남기기(작은 링크를 누르면 창이 뜬다). 교사 화면의 미리보기에서는 보내지 않는다 */
function inquiryButton(isPreview, about) {
  return el('button', { class: 'link inquiry', onclick: () => {
    const box = el('div', {});
    const area = el('textarea', { rows: '4', maxlength: '500', 'aria-label': '문의 내용', placeholder: '궁금한 점을 적어 주세요' });
    const close = () => { dlg.close(); dlg.remove(); };
    const send = el('button', { class: 'primary grow', onclick: async () => {
      if (!area.value.trim()) return;
      send.disabled = true;
      try {
        if (isPreview) {
          // 미리보기: 교사 문의함에 '테스트' 쪽지로 들어간다
          await api('POST', '/api/teacher/inquiries/test', { text: area.value, ...(about ? about() : {}) });
          window.parent.postMessage({ previewInquiry: true }, location.origin);
        } else await api('POST', '/api/student/inquiry', { text: area.value });
        dlg.replaceChildren(el('h2', {}, '문의를 보냈습니다'), isPreview ? el('p', { class: 'muted small' }, '미리보기 · 문의함에 테스트 쪽지로 들어갑니다') : null, el('div', { class: 'row' }, el('button', { class: 'primary grow', onclick: close }, '확인')));
      } catch (e) {
        box.replaceChildren(el('div', { class: 'banner bad', role: 'alert' }, e.message));
        send.disabled = false;
      }
    } }, '보내기');
    const dlg = el('dialog', { class: 'confirm', 'aria-label': '선생님께 문의' }, el('h2', {}, '선생님께 문의'), area, el('p', { class: 'muted small' }, '개인적인 사정은 적지 말고 선생님께 직접 말해 주세요'), box,
      el('div', { class: 'row' }, el('button', { class: 'gray', onclick: close }, '취소'), send));
    document.body.append(dlg);
    dlg.showModal();
  } }, '선생님께 문의');
}

/* 미리보기 기록: 교사 화면의 미리보기에서 한 신청을 이 브라우저 탭에만 적어 둔다(서버에는 저장하지 않는다).
   목록을 오가거나 교사가 마감·발표로 넘겨도, 미리보기에서 신청한 학생의 화면이 이어서 보인다. */
const previewStore = {
  read(key) { try { return JSON.parse(sessionStorage.getItem('preview:' + key)) || {}; } catch (e) { return {}; } },
  write(key, who, value) {
    const all = this.read(key);
    all[who] = value;
    try { sessionStorage.setItem('preview:' + key, JSON.stringify(all)); } catch (e) { /* 기억하지 못해도 미리보기는 된다 */ }
  },
  as() { try { return JSON.parse(sessionStorage.getItem('preview:as')); } catch (e) { return null; } },
  setAs(v) { try { sessionStorage.setItem('preview:as', JSON.stringify(v)); } catch (e) { /* 무시 */ } },
};

/* 개인정보 수집·이용 동의(학교가 켠 경우). self: 학생 본인 동의 학년 · 아니면 보호자 종이 동의서 안내.
   onAnswer(agree) 는 본인 동의 학년에서만 부른다. */
function consentScreen(c, onAnswer) {
  if (!c.self) {
    return el('section', { class: 'card consent' },
      el('h2', {}, '보호자 동의가 필요해요'),
      el('p', {}, '만 14세 미만 학생은 보호자의 개인정보 수집·이용 동의가 있어야 신청할 수 있습니다.'),
      el('div', { class: 'banner warn' }, '가정통신문 동의서에 보호자 서명을 받아 담임 선생님께 내 주세요. 선생님이 확인하면 바로 신청할 수 있습니다.'),
      el('p', { class: 'muted small' }, `동의하지 않는 경우 ${c.alternative}로 신청합니다.`));
  }
  const row = (k, v) => el('tr', {}, el('th', {}, k), el('td', {}, v));
  const msg = el('div', {});
  const answer = (agree) => async (ev) => {
    const b = ev.currentTarget; b.disabled = true;
    try { await onAnswer(agree); } catch (e) { msg.replaceChildren(el('div', { class: 'banner bad', role: 'alert' }, e.message)); b.disabled = false; }
  };
  return el('section', { class: 'card consent' },
    el('h2', {}, '개인정보 수집·이용 동의'),
    c.refused ? el('div', { class: 'banner warn' }, `동의하지 않았습니다. 신청은 ${c.alternative}로 해 주세요. 마음이 바뀌면 아래에서 다시 고를 수 있습니다.`) : null,
    el('table', { class: 'consent-table' }, el('tbody', {},
      row('목적', '프로그램 신청·본인 확인·배정·결과 안내'),
      row('항목', '학년, 반, 번호, 이름, 신청 내용, 배정 결과'),
      row('기간', `${c.retention}까지, 그 뒤 삭제`),
      row('거부할 때', `동의하지 않아도 되며, 그때는 ${c.alternative}로 신청합니다`))),
    msg,
    el('div', { class: 'row' },
      el('button', { class: 'gray', onclick: answer(false) }, '동의하지 않습니다'),
      el('button', { class: 'primary grow', onclick: answer(true) }, '동의합니다')));
}

/**
 * 작은 설명 글은 화면에 늘어놓지 않고 작은 「?」 단추 뒤에 둔다. 궁금할 때만 눌러서 본다.
 * tip('설명', ...) 로 만든 문단은 바로 앞 제목·문장(또는 줄) 끝에 「?」가 붙고, 누르면 그 자리에서 펼쳐진다(가리지 않음).
 * 같은 자리에 tip 이 여러 개면 「?」 하나로 함께 펼친다.
 */
function tip(...texts) {
  const list = texts.flat().filter(Boolean);
  if (!list.length) return null;
  return list.length === 1 ? el('p', { class: 'tip' }, list[0]) : list.map((t) => el('p', { class: 'tip' }, t));
}
function attachTip(p) {
  if (p.dataset.q) return;
  p.dataset.q = '1';
  p.hidden = true;
  let prev = p.previousElementSibling;
  while (prev && prev.classList.contains('tip')) prev = prev.previousElementSibling;
  let host = null;
  if (prev && !prev.classList.contains('q-solo')) {
    if (/^(H1|H2|H3|H4|P|LABEL|B)$/.test(prev.tagName)) host = prev;
    else if (prev.matches('.row, .title-row, .brief')) host = prev.querySelector('h1, h2, h3, p:not(.tip)') || (prev.matches('.row') ? prev : null);
  }
  let btn = host ? host.querySelector(':scope > button.q') : (prev && prev.classList.contains('q-solo') ? prev.querySelector('button.q') : null);
  if (!btn) {
    btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'q';
    btn.textContent = '?';
    btn.setAttribute('aria-label', '설명 보기');
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('data-view', '');
    btn._pops = [];
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const open = btn.getAttribute('aria-expanded') !== 'true';
      btn.setAttribute('aria-expanded', String(open));
      btn.setAttribute('aria-label', open ? '설명 닫기' : '설명 보기');
      for (const x of btn._pops) x.hidden = !open;
    });
    if (host) host.append(btn);
    else { const solo = document.createElement('div'); solo.className = 'q-solo'; solo.append(btn); p.before(solo); }
  }
  btn._pops.push(p);
  if (btn.getAttribute('aria-expanded') === 'true') p.hidden = false;
}
function attachTips(root) {
  if (root.nodeType !== 1) return;
  if (root.matches('p.tip')) attachTip(root);
  for (const p of root.querySelectorAll('p.tip:not([data-q])')) attachTip(p);
}
new MutationObserver((records) => {
  for (const r of records) for (const n of r.addedNodes) attachTips(n);
}).observe(document.documentElement, { childList: true, subtree: true });

/**
 * 학생 화면 머리 아래: 같은 학교에 내가 아직 내지 않은 다른 신청이 열려 있으면 알려 준다.
 * (한 신청의 화면에 머물러 있으면 새로 고쳐도 다음 신청이 보이지 않기 때문)
 */
const otherOpenNote = (() => {
  let got = null, at = 0;
  return (slug) => {
    const box = el('div', { class: 'banner info other-open', hidden: true });
    if (!slug) return box;
    if (!got || Date.now() - at > 15000) { at = Date.now(); got = api('GET', '/api/public/schools/' + encodeURIComponent(slug)).catch(() => null); }
    got.then((school) => {
      if (!school || !school.me) return;
      const todo = school.items.filter((it) => it.status === 'open' && !it.submitted && it.url !== location.pathname && it.alt !== location.pathname);
      if (!todo.length) return;
      const go = () => { location.href = todo.length === 1 ? todo[0].url : '/s/' + slug; };
      box.append(el('span', {}, todo.length === 1 ? '다른 신청이 열려 있습니다 · ' + todo[0].title : '다른 신청 ' + todo.length + '개가 열려 있습니다'),
        el('button', { class: 'mini', onclick: go }, todo.length === 1 ? '신청 화면으로' : '목록 보기'));
      box.hidden = false;
    });
    return box;
  };
})();
