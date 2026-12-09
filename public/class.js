'use strict';
/* 반별 현황(읽기 전용): 담임 선생님이 받은 링크로 들어와 자기 반의 제출률과 미제출 학번만 본다.
   로그인이 없고, 다른 반·이름·신청 내용은 서버가 주지 않는다. */
(function () {
  const root = document.getElementById('app');
  const [, , slug, gc, sig] = location.pathname.split('/');
  async function start() {
    try {
      const v = await api('GET', `/api/public/class/${encodeURIComponent(slug)}/${encodeURIComponent(gc)}/${encodeURIComponent(sig)}`);
      const head = el('header', { class: 'class-head' }, el('p', { class: 'muted small' }, v.schoolName), el('h1', {}, v.title), el('p', { class: 'class-who' }, `${v.grade}학년 ${v.class}반 · 제출 현황`));
      if (v.status !== 'open' && v.status !== 'closed') {
        return mount(root, head, el('div', { class: 'banner info' }, v.status === 'prep' ? '아직 접수를 시작하지 않았습니다.' : '접수와 배정이 끝났습니다. 결과는 담당 선생님께 확인해 주세요.'));
      }
      const pct = v.total ? Math.round((v.submitted / v.total) * 100) : 0;
      const bar = el('i', {}); bar.style.width = pct + '%';
      mount(root, head,
        el('section', { class: 'card' },
          el('div', { class: 'row' }, el('h2', { class: 'grow' }, `제출 ${v.submitted} / ${v.total}`, el('span', { class: 'pct' }, `${pct}%`)),
            el('button', { class: 'mini', onclick: start }, '새로 고침')),
          el('div', { class: 'meter', role: 'progressbar', 'aria-label': '제출 현황', 'aria-valuemin': '0', 'aria-valuemax': String(v.total), 'aria-valuenow': String(v.submitted) }, bar),
          el('p', { class: 'muted small' }, v.status === 'closed' ? '접수가 마감되었습니다' : v.deadlineAt ? `마감 ${fmtShort(v.deadlineAt)}` : '접수 중')),
        el('section', { class: 'card' }, el('h2', {}, v.missing.length ? `아직 내지 않은 학생 ${v.missing.length}명` : '모두 냈습니다'),
          v.missing.length ? el('ul', { class: 'class-miss' }, v.missing.map((n) => el('li', {}, `${n}번`))) : null),
        el('p', { class: 'muted small class-foot' }, '이 화면은 보기 전용입니다 · 학번만 보이고 이름과 신청 내용은 나오지 않습니다'));
    } catch (e) {
      mount(root, el('div', { class: 'banner bad', role: 'alert' }, e.message));
    }
  }
  start();
})();
