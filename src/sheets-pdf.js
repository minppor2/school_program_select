'use strict';
/**
 * 출석부와 가정통신문 PDF 를 직접 만든다(인쇄 창을 거치지 않는다).
 * 글꼴은 명단 PDF(roster-pdf.js)와 같은 방식으로 쓰인 글자만 추려 넣는다.
 *  - buildAttendance: 프로그램마다 출석부(가로 A4). 시수 칸 수·날짜(빈칸 가능)를 담당자가 정한다.
 *  - buildNotice: 가정통신문(세로 A4). 개인정보 수집·이용 동의서 / QR 이 박힌 신청 안내문.
 */
const path = require('node:path');
const zlib = require('node:zlib');
const QRCode = require('qrcode');
const { loadFont, subsetFont } = require('./roster-pdf');

const FONT_DIR = path.join(path.dirname(require.resolve('pretendard/package.json')), 'dist', 'public', 'static', 'alternative');
const FONT_FILES = [path.join(FONT_DIR, 'Pretendard-Regular.ttf'), path.join(FONT_DIR, 'Pretendard-Bold.ttf')];
const A4 = [595.28, 841.89];
const num = (v) => String(Math.round(v * 100) / 100);
const hex4 = (g) => g.toString(16).padStart(4, '0');
const rgb = (h) => [1, 3, 5].map((i) => num(parseInt(h.slice(i, i + 2), 16) / 255)).join(' ');
const INK = rgb('#1f2a2e');
const GRAY = rgb('#6b7774');
const LINE = rgb('#8a9592');
const PALE = rgb('#f1f5f3');
const BRAND = rgb('#0a8a66');

/** 쪽 여러 장짜리 PDF 하나. 쪽마다 글·선·칸을 그리고 finish() 로 파일을 만든다 */
function makePdf(title) {
  const fonts = FONT_FILES.map((file) => ({ font: loadFont(file), used: new Map() }));
  const pages = [];
  const glyphs = (t, f) => [...String(t)].map((ch) => {
    const g = fonts[f].font.gid(ch.codePointAt(0));
    if (g && !fonts[f].used.has(g)) fonts[f].used.set(g, ch);
    return g;
  });
  const widthOf = (t, size, bold) => { const f = bold ? 1 : 0; return glyphs(t, f).reduce((a, g) => a + fonts[f].font.advance(g), 0) * size / fonts[f].font.unitsPerEm; };

  function page(w, h) {
    const p = { w, h, s: '' };
    /** 글 한 줄. o: { bold, color, align:'center'|'right', max } — 너비를 넘으면 뒤를 … 로 줄인다 */
    p.text = (t, x, y, size, o = {}) => {
      let s = String(t == null ? '' : t);
      if (o.max) while (s.length > 1 && widthOf(s, size, o.bold) > o.max) s = [...s.replace(/…$/, '')].slice(0, -1).join('') + '…';
      const f = o.bold ? 1 : 0;
      const gs = glyphs(s, f);
      const tw = widthOf(s, size, o.bold);
      const tx = o.align === 'center' ? x - tw / 2 : o.align === 'right' ? x - tw : x;
      p.s += `${o.color || INK} rg BT /F${f + 1} ${num(size)} Tf ${num(tx)} ${num(y)} Td <${gs.map(hex4).join('')}> Tj ET\n`;
      return tw;
    };
    /** 너비 안에서 줄을 나눠 쓴다. 반환: 다음 줄의 y */
    p.para = (t, x, y, size, maxW, o = {}) => {
      const lh = o.lh || size * 1.65;
      for (const block of String(t).split('\n')) {
        let line = '';
        for (const word of block.split(/(\s+)/)) {
          if (!word) continue;
          const cand = line + word;
          if (widthOf(cand, size, o.bold) <= maxW) { line = cand; continue; }
          if (line.trim()) { p.text(line.trimEnd(), x, y, size, o); y -= lh; line = word.trimStart(); }
          // 한 낱말이 너무 길면 글자 단위로 자른다
          while (widthOf(line, size, o.bold) > maxW) {
            let k = line.length;
            while (k > 1 && widthOf(line.slice(0, k), size, o.bold) > maxW) k--;
            p.text(line.slice(0, k), x, y, size, o); y -= lh; line = line.slice(k);
          }
        }
        if (line.trim()) { p.text(line.trimEnd(), x, y, size, o); }
        y -= lh;
      }
      return y;
    };
    p.fill = (x, y, w2, h2, color) => { p.s += `${color} rg ${num(x)} ${num(y)} ${num(w2)} ${num(h2)} re f\n`; };
    p.box = (x, y, w2, h2, o = {}) => { p.s += `${num(o.width || 0.8)} w ${o.color || LINE} RG ${o.dash ? '[3 2] 0 d ' : '[] 0 d '}${num(x)} ${num(y)} ${num(w2)} ${num(h2)} re S\n`; };
    p.line = (x1, y1, x2, y2, o = {}) => { p.s += `${num(o.width || 0.6)} w ${o.color || LINE} RG ${o.dash ? '[3 2] 0 d ' : '[] 0 d '}${num(x1)} ${num(y1)} m ${num(x2)} ${num(y2)} l S\n`; };
    /** QR 을 검은 칸으로 그린다(벡터라 인쇄해도 또렷하다) */
    p.qr = (url, x, y, size) => {
      const q = QRCode.create(url, { errorCorrectionLevel: 'M' });
      const n = q.modules.size;
      const cell = size / (n + 8); // 둘레 4칸 여백
      p.fill(x, y, size, size, rgb('#ffffff'));
      let path2 = '';
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
        if (q.modules.get(r, c)) path2 += `${num(x + (c + 4) * cell)} ${num(y + size - (r + 5) * cell)} ${num(cell + 0.05)} ${num(cell + 0.05)} re `;
      }
      p.s += `${INK} rg ${path2}f\n`;
    };
    pages.push(p);
    return p;
  }

  function finish() {
    const utf16hex = (t) => [...Buffer.from(String(t), 'utf16le').swap16()].map((x) => x.toString(16).padStart(2, '0')).join('');
    const objs = [];
    const add = (dict, stream) => {
      if (stream == null) { objs.push(Buffer.from(`${dict}\n`, 'latin1')); return objs.length; }
      const z = zlib.deflateSync(Buffer.isBuffer(stream) ? stream : Buffer.from(stream, 'latin1'));
      objs.push(Buffer.concat([Buffer.from(`<< ${dict} /Filter /FlateDecode /Length ${z.length} >>\nstream\n`, 'latin1'), z, Buffer.from('\nendstream\n', 'latin1')]));
      return objs.length;
    };
    if (!pages.length) page(A4[0], A4[1]);
    const firstPage = 3 + fonts.length * 5;
    add('<< /Type /Catalog /Pages 2 0 R >>');
    add(`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${firstPage + i * 2} 0 R`).join(' ')}] >>`);
    fonts.forEach(({ font, used }, f) => {
      const o = 3 + f * 5;
      if (!used.size) { const g = font.gid(32); if (g) used.set(g, ' '); }
      const name = `AAAAA${'CD'[f]}+Pretendard-${f ? 'Bold' : 'Regular'}`;
      const k = 1000 / font.unitsPerEm;
      const sorted = [...used.keys()].sort((a, b) => a - b);
      const toUni = [...used].map(([g, ch]) => `<${hex4(g)}> <${utf16hex(ch)}>`);
      const parts = [];
      for (let i = 0; i < toUni.length; i += 100) { const c = toUni.slice(i, i + 100); parts.push(`${c.length} beginbfchar\n${c.join('\n')}\nendbfchar`); }
      const toUnicode = `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${parts.join('\n')}\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`;
      const fontData = subsetFont(font, used.keys());
      add(`<< /Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /Identity-H /DescendantFonts [${o + 1} 0 R] /ToUnicode ${o + 4} 0 R >>`);
      add(`<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${o + 2} 0 R /DW 1000 /CIDToGIDMap /Identity /W [${sorted.map((g) => `${g} [${Math.round(font.advance(g) * k)}]`).join(' ')}] >>`);
      add(`<< /Type /FontDescriptor /FontName /${name} /Flags 4 /FontBBox [${font.bbox.map((v) => Math.round(v * k)).join(' ')}] /ItalicAngle 0 /Ascent ${Math.round(font.ascent * k)} /Descent ${Math.round(font.descent * k)} /CapHeight ${Math.round(font.ascent * k * 0.75)} /StemV ${f ? 140 : 80} /FontFile2 ${o + 3} 0 R >>`);
      add(`/Length1 ${fontData.length}`, fontData);
      add('', toUnicode);
    });
    const fontRefs = fonts.map((_, f) => `/F${f + 1} ${3 + f * 5} 0 R`).join(' ');
    pages.forEach((p, i) => {
      add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(p.w)} ${num(p.h)}] /Resources << /Font << ${fontRefs} >> >> /Contents ${firstPage + i * 2 + 1} 0 R >>`);
      add('', p.s);
    });
    const info = add(`<< /Title <feff${utf16hex(title)}> /Producer (school_program_select) >>`);
    const out = [Buffer.from('%PDF-1.5\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
    const offsets = [];
    let at = out[0].length;
    objs.forEach((o, i) => {
      const full = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, 'latin1'), o, Buffer.from('endobj\n', 'latin1')]);
      offsets.push(at); out.push(full); at += full.length;
    });
    out.push(Buffer.from(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info ${info} 0 R >>\nstartxref\n${at}\n%%EOF\n`, 'latin1'));
    return Buffer.concat(out);
  }
  return { page, finish, widthOf };
}

/**
 * 출석부(가로 A4). doc: { school, roundTitle, teacher, sessions, dates:[...], blankRows, groups:[{ name, place, students:[{grade,class,number,name}] }] }
 * 프로그램마다 새 쪽에서 시작하고, 학생이 많으면 다음 쪽에 머리줄을 다시 그린다. 시수가 많으면 칸을 다음 쪽으로 넘긴다.
 */
function buildAttendance(doc) {
  const pdf = makePdf(`${doc.roundTitle} 출석부`);
  const W = A4[1], H = A4[0]; // 가로
  const M = 26;
  const inner = W - M * 2;
  const fixed = [20, 52, 74]; // 번호, 학번, 이름(번호 칸은 조금 좁혀 날짜 칸에 나눠 준다)
  const fixedW = fixed.reduce((a, b) => a + b, 0);
  const minCol = 15;
  const perPage = Math.max(1, Math.floor((inner - fixedW) / minCol));
  const sessions = Math.max(1, doc.sessions);
  const chunks = [];
  for (let i = 0; i < sessions; i += perPage) chunks.push([i, Math.min(sessions, i + perPage)]);
  const HEAD = 54; // 제목 칸
  const HROW = 26; // 머리줄
  const ROW = 17.5;
  const rowsPerPage = Math.floor((H - M * 2 - HEAD - HROW - 18) / ROW);
  const groups = doc.groups.length ? doc.groups : [{ name: '명단 없음', place: '', students: [] }];
  for (const g of groups) {
    const rows = [...g.students, ...Array.from({ length: Math.max(0, doc.blankRows || 0) }, () => null)];
    const rowPages = Math.max(1, Math.ceil(rows.length / rowsPerPage));
    for (let rp = 0; rp < rowPages; rp++) {
      for (const [c0, c1] of chunks) {
        const p = pdf.page(W, H);
        const top = H - M;
        // 제목: 가운데 크게("○○ 출석부"), 왼쪽 위 학교·모집, 오른쪽 위 담당·장소
        p.text(`${g.name}  출 석 부`, W / 2, top - 26, 19, { bold: true, align: 'center', max: inner - 260 });
        p.text([doc.school, doc.roundTitle].filter(Boolean).join(' · '), M, top - 10, 8.5, { color: GRAY, max: 240 });
        p.text([doc.teacher ? `담당 ${doc.teacher}` : '', g.place].filter(Boolean).join(' · ') || ' ', W - M, top - 10, 8.5, { color: GRAY, align: 'right', max: 240 });
        p.text(`${g.students.length}명${rowPages > 1 ? ` · ${rp + 1}/${rowPages}쪽` : ''}${chunks.length > 1 ? ` · ${c0 + 1}~${c1}차시` : ''}`, W - M, top - 34, 9, { align: 'right', color: GRAY });
        const tableTop = top - HEAD;
        const n = c1 - c0;
        const colW = (inner - fixedW) / n;
        const xs = [M];
        for (const w of fixed) xs.push(xs[xs.length - 1] + w);
        // 머리줄(옅은 바탕)
        p.fill(M, tableTop - HROW, inner, HROW, PALE);
        p.text('번호', M + fixed[0] / 2, tableTop - 16.5, 8.5, { bold: true, align: 'center' });
        p.text('학번', xs[1] + fixed[1] / 2, tableTop - 16.5, 8.5, { bold: true, align: 'center' });
        p.text('이름', xs[2] + fixed[2] / 2, tableTop - 16.5, 8.5, { bold: true, align: 'center' });
        for (let k = 0; k < n; k++) {
          const cx = xs[3] + colW * k + colW / 2;
          const date = (doc.dates[c0 + k] || '').trim();
          p.text(String(c0 + k + 1), cx, tableTop - 8, 5.5, { color: GRAY, align: 'center' }); // 차시 번호(작게)
          // 날짜는 「월/」 위, 「일」 아래 두 줄로 고정(좁은 칸에서도 숫자 가운데가 끊기지 않게)
          const dm = /^(\d{1,2})\s*[/.]\s*(\d{1,2})$/.exec(date);
          const fs2 = colW < 20 ? 6.3 : 7.2;
          if (dm) { p.text(`${dm[1]}/`, cx, tableTop - 15.5, fs2, { align: 'center', max: colW - 1.5 }); p.text(dm[2], cx, tableTop - 22.5, fs2, { align: 'center', max: colW - 1.5 }); }
          else if (date) p.text(date, cx, tableTop - 20.5, fs2, { align: 'center', max: colW - 1.5 });
        }
        const slice = rows.slice(rp * rowsPerPage, (rp + 1) * rowsPerPage);
        const bodyRows = Math.max(slice.length, 1);
        slice.forEach((s, r) => {
          const y = tableTop - HROW - ROW * (r + 1) + 5.5;
          p.text(String(rp * rowsPerPage + r + 1), M + fixed[0] / 2, y, 8.5, { align: 'center', color: GRAY });
          if (s) {
            p.text(`${s.grade}-${s.class}-${s.number}`, xs[1] + fixed[1] / 2, y, 8.5, { align: 'center' });
            p.text(s.name, xs[2] + 5, y, 9.5, { max: fixed[2] - 8 });
          }
        });
        // 칸 선
        const bottom = tableTop - HROW - ROW * bodyRows;
        p.box(M, bottom, inner, tableTop - bottom, { width: 1, color: INK });
        p.line(M, tableTop - HROW, M + inner, tableTop - HROW, { width: 0.9, color: INK });
        for (let r = 1; r < bodyRows; r++) p.line(M, tableTop - HROW - ROW * r, M + inner, tableTop - HROW - ROW * r, { width: 0.4 });
        for (let i2 = 1; i2 <= 3; i2++) p.line(xs[i2], bottom, xs[i2], tableTop, { width: i2 === 3 ? 0.9 : 0.5, color: i2 === 3 ? INK : LINE });
        for (let k = 1; k < n; k++) p.line(xs[3] + colW * k, bottom, xs[3] + colW * k, tableTop, { width: 0.4 });
        p.text('출석 ○ · 결석 / · 지각 △ · 조퇴 ◁ (학교 표기에 맞춰 써 주세요)', M, M - 12, 7.5, { color: GRAY });
        p.text('찜콩에서 만든 출석부', W - M, M - 12, 7.5, { color: GRAY, align: 'right' });
      }
    }
  }
  return pdf.finish();
}

/** 가정통신문 머리(서울시교육청 가정통신 양식을 본뜬 세 칸: 호수 · 큰 제목 · 담당 부서) */
function noticeHead(p, n) {
  const M = 40, W = A4[0] - M * 2, top = A4[1] - 40, H = 92;
  p.box(M, top - H, W, H, { width: 1.2, color: INK });
  const left = 112, right = 150;
  p.line(M + left, top - H, M + left, top, { width: 1, color: INK });
  p.line(M + W - right, top - H, M + W - right, top, { width: 1, color: INK });
  p.text(n.no ? `제${n.no}호` : '제     호', M + left / 2, top - H / 2 - 4, 11, { bold: true, align: 'center', max: left - 10 });
  p.text('가 정 통 신', M + left + (W - left - right) / 2, top - 46, 34, { bold: true, align: 'center' });
  p.text(`(${n.school || '학교 이름'})`, M + left + (W - left - right) / 2, top - 74, 13, { bold: true, align: 'center', max: W - left - right - 16 });
  p.fill(M + W - right, top - 26, right, 26, PALE);
  p.line(M + W - right, top - 26, M + W, top - 26, { width: 0.8, color: INK });
  p.text('담당부서', M + W - right / 2, top - 17.5, 10.5, { bold: true, align: 'center' });
  p.text(n.dept || ' ', M + W - right / 2, top - 50, 10.5, { align: 'center', max: right - 12 });
  p.text(n.tel ? `전화 ${n.tel}` : ' ', M + W - right / 2, top - 70, 10, { align: 'center', max: right - 12 });
  return top - H - 26;
}
function noticeFoot(p, n, y) {
  const cx = A4[0] / 2;
  p.text(n.date || ' ', cx, y, 11.5, { align: 'center' });
  p.text(`${n.school || '학교 이름'}장`, cx, y - 30, 16, { bold: true, align: 'center' });
}

/**
 * 가정통신문. n: { kind:'consent'|'apply', school, no, dept, tel, date, title, privacy:{retention,officer,alternative}, schedule:[{title,target,when}], qrUrl, privacyUrl }
 */
function buildNotice(n) {
  const pdf = makePdf(n.kind === 'consent' ? '개인정보 수집·이용 동의서' : '신청 안내');
  const p = pdf.page(A4[0], A4[1]);
  const M = 40, W = A4[0] - M * 2;
  let y = noticeHead(p, n);
  const title = n.title || (n.kind === 'consent' ? '프로그램 신청을 위한 개인정보 수집·이용 동의 안내' : '동아리·스포츠클럽·자유학기 프로그램 신청 안내');
  p.text(`『${title}』`, A4[0] / 2, y, 15, { bold: true, align: 'center', max: W });
  y -= 30;
  const body = (t, size = 10.5) => { y = p.para(t, M + 6, y, size, W - 12); };
  body('학부모님, 안녕하십니까?');
  if (n.kind === 'consent') {
    const ret = (n.privacy && n.privacy.retention) || '해당 학년도가 끝날 때';
    const alt = (n.privacy && n.privacy.alternative) || '종이 신청서';
    body(`본교는 동아리·스포츠클럽·자유학기 등 학교 교육과정 프로그램의 신청과 배정을 학생이 휴대전화로 직접 할 수 있도록 신청 서비스 "찜콩"을 사용하고자 합니다. 「개인정보 보호법」 제15조 및 제22조의2에 따라 아래와 같이 개인정보 수집·이용에 대한 동의를 받고자 하오니, 내용을 읽으신 뒤 동의 여부를 표시하여 담임 선생님께 내 주시기 바랍니다.`);
    y -= 4;
    const rows = [
      ['수집·이용 목적', '프로그램 신청 접수와 본인 확인, 정원에 따른 배정, 배정 결과 안내, 신청 관련 문의 응대'],
      ['수집하는 항목', '학년, 반, 번호, 이름, 신청한 프로그램, 배정 결과 (주민등록번호·연락처·주소·사진은 수집하지 않습니다)'],
      ['보유·이용 기간', `${ret}까지 보유한 뒤 지체 없이 삭제합니다.`],
      ['제3자 제공·위탁', '외부에 제공하거나 처리를 맡기지 않습니다.'],
      ['동의를 거부할 권리', `동의하지 않을 수 있으며, 이 경우 ${alt}로 같은 기간에 신청할 수 있고 배정에서 불이익은 없습니다.`],
    ];
    const kw = 104;
    for (const [k, v] of rows) {
      const lines = Math.max(1, Math.ceil(pdf.widthOf(v, 10, false) / (W - kw - 18)));
      const h = 12 + lines * 15;
      p.fill(M, y - h + 10, kw, h, PALE);
      p.box(M, y - h + 10, W, h, { width: 0.6 });
      p.line(M + kw, y - h + 10, M + kw, y + 10, { width: 0.6 });
      p.text(k, M + kw / 2, y - h / 2 + 6.5, 10, { bold: true, align: 'center', max: kw - 8 });
      p.para(v, M + kw + 9, y - 6, 10, W - kw - 18, { lh: 15 });
      y -= h;
    }
    y -= 14;
    const off = n.privacy && n.privacy.officer ? ` 개인정보 보호책임자: ${n.privacy.officer}.` : '';
    body(`학생과 학부모님은 언제든지 개인정보의 열람·정정·삭제·처리정지를 요구하거나 동의를 철회할 수 있습니다.${off}${n.privacyUrl ? ` 처리방침: ${n.privacyUrl}` : ''}`, 9.5);
    y -= 2;
    noticeFoot(p, n, y - 4);
    y -= 70;
    // 절취선 아래 회신서
    p.line(M, y, M + W, y, { dash: true });
    p.text('자르는 선', M + W / 2, y + 4, 8, { color: GRAY, align: 'center' });
    y -= 28;
    p.text('개인정보 수집·이용 동의서', A4[0] / 2, y, 14, { bold: true, align: 'center' });
    y -= 26;
    p.box(M, y - 56, W, 64, { width: 0.8 });
    p.line(M, y - 24, M + W, y - 24, { width: 0.6 });
    p.text('학생:          학년          반          번     이름:                              ', M + 12, y - 12, 11);
    p.text('개인정보 수집·이용에      □ 동의합니다          □ 동의하지 않습니다', M + 12, y - 44, 11);
    y -= 80;
    p.text('※ 만 14세 미만 학생은 법정대리인(보호자)의 동의가 필요합니다.', M, y, 9, { color: GRAY });
    y -= 26;
    p.text('          년          월          일', A4[0] / 2, y, 11, { align: 'center' }); // 회신 날짜는 보호자가 쓴다
    y -= 26;
    p.text('학생:                         (서명)          보호자:                         (서명)', A4[0] / 2, y, 11, { align: 'center' });
    y -= 26;
    p.text(`${n.school || '학교 이름'}장 귀하`, A4[0] / 2, y, 12, { bold: true, align: 'center' });
  } else {
    body(`새 학기를 맞아 동아리·스포츠클럽·자유학기 등 프로그램 신청을 학생이 휴대전화로 직접 하게 되었습니다. 아래 QR 코드 하나로 정해진 날짜와 시간에 그날 열린 신청을 할 수 있습니다. 가정에서도 자녀가 시간에 맞춰 신청할 수 있도록 안내해 주시기 바랍니다.`);
    y -= 6;
    // QR(왼쪽) + 순서(오른쪽)
    const Q = 150;
    p.box(M, y - Q - 30, W, Q + 34, { width: 0.8 });
    p.qr(n.qrUrl, M + 12, y - Q - 8, Q);
    p.text('휴대전화 카메라로 찍으세요', M + 12 + Q / 2, y - Q - 22, 8.5, { color: GRAY, align: 'center' });
    const sx = M + Q + 34;
    let sy = y - 22;
    p.text('신청하는 법', sx, sy, 12.5, { bold: true, color: BRAND });
    sy -= 24;
    for (const [i, t] of ['QR을 찍고, 오늘 열린 신청을 누릅니다.', (n.codeOnly ? '선생님께 받은 신청코드만 넣고 시작합니다.' : '학년·반·번호와 이름(또는 받은 신청코드)을 넣고 시작합니다.'), '프로그램을 고르고 제출합니다. 마감 전에는 다시 고칠 수 있습니다.', '결과가 나오면 같은 QR로 들어가 배정 결과를 확인합니다.'].entries()) {
      p.text(`${i + 1}.`, sx, sy, 10.5, { bold: true });
      sy = p.para(t, sx + 16, sy, 10.5, W - Q - 64, { lh: 15 }) - 6;
    }
    p.text(n.qrUrl, sx, y - Q - 20, 8.5, { color: GRAY, max: W - Q - 50 });
    y -= Q + 56;
    // 신청 일정
    p.text('신청 일정', M, y, 12.5, { bold: true });
    y -= 12;
    const cols = [W * 0.42, W * 0.18, W * 0.40];
    const RH = 22;
    p.fill(M, y - RH, W, RH, PALE);
    ['신청', '대상', '신청 날짜·시간'].forEach((h, i) => p.text(h, M + cols.slice(0, i).reduce((a, b) => a + b, 0) + 9, y - 15, 10, { bold: true }));
    const list = n.schedule.length ? n.schedule : [{ title: '선생님이 따로 안내합니다', target: '', when: '' }];
    list.slice(0, 12).forEach((s, i) => {
      const ry = y - RH * (i + 2) + 7;
      p.text(s.title, M + 9, ry, 10, { max: cols[0] - 16 });
      p.text(s.target, M + cols[0] + 9, ry, 10, { max: cols[1] - 16 });
      p.text(s.when, M + cols[0] + cols[1] + 9, ry, 10, { max: cols[2] - 16 });
    });
    const rowsN = Math.min(list.length, 12) + 1;
    p.box(M, y - RH * rowsN, W, RH * rowsN, { width: 0.8 });
    for (let r = 1; r < rowsN; r++) p.line(M, y - RH * r, M + W, y - RH * r, { width: 0.4 });
    p.line(M + cols[0], y - RH * rowsN, M + cols[0], y, { width: 0.4 });
    p.line(M + cols[0] + cols[1], y - RH * rowsN, M + cols[0] + cols[1], y, { width: 0.4 });
    y -= RH * rowsN + 22;
    body((n.codeOnly ? '※ 개인정보는 학년·반·번호(학번)만 쓰고 이름은 받지 않으며,' : '※ 개인정보는 학년·반·번호·이름만 쓰며,') + ' 신청과 배정에만 사용합니다. 궁금한 점은 신청 화면 아래 "선생님께 문의"로 물어보거나 담당 부서로 연락해 주세요.', 9.5);
    noticeFoot(p, n, Math.max(y - 10, 120));
  }
  return pdf.finish();
}

module.exports = { buildAttendance, buildNotice, makePdf };
