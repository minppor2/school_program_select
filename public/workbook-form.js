/* 엑셀 양식: 내려받을 양식(.xlsx)을 만들고, 작성해 올린 양식을 읽는다.
   시트: [작성 방법] [학생 명단] [프로그램] [설정] [참여 제한]
   브라우저(교사 화면)와 Node(테스트) 양쪽에서 같은 코드를 쓴다. 외부 라이브러리 없음. */
(function (root, factory) {
  const RosterImport = typeof module === 'object' && module.exports ? require('./roster-import') : root.RosterImport;
  const api = factory(RosterImport);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WorkbookForm = api;
})(typeof self !== 'undefined' ? self : globalThis, function (RosterImport) {
  'use strict';

  const SHEETS = { guide: '작성 방법', roster: '학생 명단', programs: '프로그램', settings: '설정', limits: '참여 제한' };
  const clean = (v) => String(v == null ? '' : v).normalize('NFKC').replace(/\s+/g, ' ').trim();
  const squash = (v) => clean(v).replace(/\s/g, '');

  // ───────── xlsx 쓰기 (zip 무압축 + 최소 xml) ─────────
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(u8) { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

  function zipStore(entries) {
    const enc = new TextEncoder();
    const parts = [];
    const central = [];
    let offset = 0;
    for (const [name, text] of entries) {
      const nameBuf = enc.encode(name);
      const data = typeof text === 'string' ? enc.encode(text) : text; // 그림 같은 이진 파일은 그대로
      const crc = crc32(data);
      const head = new DataView(new ArrayBuffer(30));
      head.setUint32(0, 0x04034b50, true); head.setUint16(4, 20, true); head.setUint16(6, 0x0800, true); // UTF-8 이름
      head.setUint16(10, 0, true); head.setUint16(12, 0x21, true); // 시각·날짜(고정값)
      head.setUint32(14, crc, true); head.setUint32(18, data.length, true); head.setUint32(22, data.length, true); head.setUint16(26, nameBuf.length, true);
      const cd = new DataView(new ArrayBuffer(46));
      cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x0800, true);
      cd.setUint16(14, 0x21, true); cd.setUint32(16, crc, true); cd.setUint32(20, data.length, true); cd.setUint32(24, data.length, true);
      cd.setUint16(28, nameBuf.length, true); cd.setUint32(42, offset, true);
      parts.push(new Uint8Array(head.buffer), nameBuf, data);
      central.push(new Uint8Array(cd.buffer), nameBuf);
      offset += 30 + nameBuf.length + data.length;
    }
    const cdSize = central.reduce((a, b) => a + b.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    const all = [...parts, ...central, new Uint8Array(end.buffer)];
    const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
    let p = 0;
    for (const b of all) { out.set(b, p); p += b.length; }
    return out;
  }

  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  const colName = (i) => { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
  // 셀 모양 번호: 0 기본, 1 제목 줄, 2 입력 칸, 3 안내 글, 4 입력 칸(글자로 취급 — 엑셀이 날짜·숫자로 바꾸지 않게)
  const STYLE = { head: 1, input: 2, note: 3, text: 4, box: 5, boxText: 6, boxHead: 7, title: 8, boxAlt: 9, titleC: 10, boxHeadWrap: 11, sub: 12, boxTextAlt: 13, boxTextC: 14 };
  const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const border = '<border><left style="thin"><color rgb="FFD5DEDB"/></left><right style="thin"><color rgb="FFD5DEDB"/></right><top style="thin"><color rgb="FFD5DEDB"/></top><bottom style="thin"><color rgb="FFD5DEDB"/></bottom><diagonal/></border>';
  const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="${NS}">` +
    '<fonts count="5"><font><sz val="11"/><name val="맑은 고딕"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="맑은 고딕"/></font><font><sz val="10"/><color rgb="FF5F6B6D"/><name val="맑은 고딕"/></font><font><b/><sz val="14"/><name val="맑은 고딕"/></font><font><b/><sz val="11"/><name val="맑은 고딕"/></font></fonts>' +
    '<fills count="6"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF0A9F76"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF0FAF6"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEDEDED"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEEF5F2"/><bgColor indexed="64"/></patternFill></fill></fills>' +
    `<borders count="3"><border><left/><right/><top/><bottom/><diagonal/></border>${border}<border><left style="thin"><color rgb="FF000000"/></left><right style="thin"><color rgb="FF000000"/></right><top style="thin"><color rgb="FF000000"/></top><bottom style="thin"><color rgb="FF000000"/></bottom><diagonal/></border></borders>` +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="15"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>' +
    '<xf numFmtId="0" fontId="2" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>' +
    '<xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="2" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' + // 출석부 칸
    '<xf numFmtId="49" fontId="0" fillId="0" borderId="2" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>' + // 출석부 이름
    '<xf numFmtId="0" fontId="4" fillId="4" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' + // 출석부 제목 줄
    '<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
    '<xf numFmtId="0" fontId="0" fillId="5" borderId="2" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" shrinkToFit="1"/></xf>' + // 배정표: 한 줄 건너 옅은 색
    '<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' + // 가운데 제목
    '<xf numFmtId="0" fontId="4" fillId="4" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' + // 두 줄 제목 칸
    '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' + // 제목 아래 작은 글
    '<xf numFmtId="49" fontId="0" fillId="5" borderId="2" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
    '<xf numFmtId="49" fontId="0" fillId="0" borderId="2" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf></cellXfs>' + // 이름 칸(가운데, 줄무늬 없는 줄): 줄무늬 줄과 맞춤이 같아야 한다
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

  /**
   * sheets: [{ name, widths:[글자 수...], freeze:고정할 줄 수, rows:[[값 | {v, s}]...] }]
   * heights:{줄:높이} · merges:[[줄1,칸1,줄2,칸2]...] 합친 칸 · onePage 한 쪽에 맞춤
   * 값이 숫자면 숫자 칸, 아니면 글자 칸. s 는 STYLE 번호. { f } 는 수식 칸(= 없이 적는다).
   */
  function buildXlsx(sheets) {
    const sheetXml = (sh) => {
      const tall = (i) => (sh.heights && sh.heights[i] ? ` ht="${sh.heights[i]}" customHeight="1"` : ht);
      const ht = sh.rowHeight ? ` ht="${sh.rowHeight}" customHeight="1"` : '';
      const rows = sh.rows.map((r, ri) => `<row r="${ri + 1}"${tall(ri)}>` + r.map((cell, ci) => {
        const c = cell !== null && typeof cell === 'object' ? cell : { v: cell };
        const ref = `${colName(ci)}${ri + 1}`;
        const s = c.s ? ` s="${c.s}"` : '';
        if (c.f) return typeof c.v === 'number' && Number.isFinite(c.v) ? `<c r="${ref}"${s}><f>${esc(c.f)}</f><v>${c.v}</v></c>` : c.v ? `<c r="${ref}"${s} t="str"><f>${esc(c.f)}</f><v>${esc(c.v)}</v></c>` : `<c r="${ref}"${s}><f>${esc(c.f)}</f></c>`;
        if (c.v === '' || c.v == null) return c.s ? `<c r="${ref}"${s}/>` : '';
        if (typeof c.v === 'number' && Number.isFinite(c.v)) return `<c r="${ref}"${s}><v>${c.v}</v></c>`;
        return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${esc(c.v)}</t></is></c>`;
      }).join('') + '</row>').join('');
      const pane = sh.freeze ? `<pane ySplit="${sh.freeze}" topLeftCell="A${sh.freeze + 1}" activePane="bottomLeft" state="frozen"/>` : '';
      const cols = sh.widths ? '<cols>' + sh.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('') + '</cols>' : '';
      // 인쇄용 시트: A4 세로, 너비에 맞추고, 정해 둔 줄 뒤에서 쪽을 나눈다
      const fit = sh.print ? '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' : '';
      const page = sh.print ? '<printOptions horizontalCentered="1"/><pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="' + (sh.landscape ? 'landscape' : 'portrait') + '" fitToWidth="1" fitToHeight="' + (sh.onePage ? 1 : 0) + '"/>' : '';
      const merges = sh.merges && sh.merges.length ? `<mergeCells count="${sh.merges.length}">${sh.merges.map(([r1, c1, r2, c2]) => `<mergeCell ref="${colName(c1)}${r1 + 1}:${colName(c2)}${r2 + 1}"/>`).join('')}</mergeCells>` : '';
      const breaks = sh.breaks && sh.breaks.length ? `<rowBreaks count="${sh.breaks.length}" manualBreakCount="${sh.breaks.length}">${sh.breaks.map((r) => `<brk id="${r}" max="16383" man="1"/>`).join('')}</rowBreaks>` : '';
      return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="${NS}">${fit}<sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="18"/>${cols}<sheetData>${rows}</sheetData>${merges}${page}${breaks}</worksheet>`;
    };
    const entries = [
      ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
      ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
      ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${NS}" xmlns:r="${REL}"><bookViews><workbookView activeTab="${Math.min(1, sheets.length - 1)}"/></bookViews><sheets>` +
        sheets.map((sh, i) => `<sheet name="${esc(sh.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets><calcPr fullCalcOnLoad="1"/></workbook>'],
      ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
        `<Relationship Id="rId${sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`],
      ['xl/styles.xml', STYLES_XML],
      ...sheets.map((sh, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(sh)]),
    ];
    return zipStore(entries);
  }

  /** 엑셀 탭 이름: 31자까지, [ ] : * ? / \ 는 못 쓰고, 같은 이름(대소문자 무시)이 둘이면 안 된다. used 에 쓴 이름을 모은다 */
  function tabName(raw, used) {
    const base = String(raw == null ? '' : raw).replace(/[\[\]:*?/\\]/g, ' ').replace(/\s+/g, ' ').replace(/^['\s]+|['\s]+$/g, '').slice(0, 31).trim() || MATCH_SHEETS.attendance;
    let name = base;
    for (let i = 2; used.has(name.toLowerCase()); i++) { const tail = ` (${i})`; name = base.slice(0, 31 - tail.length).trim() + tail; }
    used.add(name.toLowerCase());
    return name;
  }

  /** 출석부 엑셀: pages = HwpxForm.attendancePages(…) 의 쪽들. 프로그램마다 탭 하나(탭 이름 = 프로그램 이름), 시수가 많아 쪽이 여럿이면 그 탭 안에서 쪽을 나눈다. 엑셀에서 고쳐 쓴다 */
  function buildAttendanceBook(pages) {
    const groups = new Map();
    for (const pg of pages) { const key = pg.group == null ? pg.name : pg.group; if (!groups.has(key)) groups.set(key, []); groups.get(key).push(pg); }
    const used = new Set();
    const sheets = [...groups].map(([key, list]) => {
      const rows = [], breaks = [];
      let wide = 4;
      for (const pg of list) {
        if (rows.length) breaks.push(rows.length);
        wide = Math.max(wide, pg.head.length);
        rows.push([{ v: pg.name, s: STYLE.title }]);
        rows.push([{ v: pg.sub }]);
        rows.push(pg.head.map((v) => ({ v, s: STYLE.boxHead })));
        for (const r of pg.rows) rows.push(r.map((v, i) => ({ v: i === 0 ? Number(v) : v, s: i === 2 ? STYLE.boxText : STYLE.box })));
      }
      const k = wide - 4;
      return { name: tabName(key, used), widths: [5, 8, 12, ...Array.from({ length: k }, () => (k > 12 ? 5 : 4.6)), 8], rowHeight: 21, print: true, landscape: k > 12, breaks, rows };
    });
    return buildXlsx(sheets.length ? sheets : [{ name: MATCH_SHEETS.attendance, rows: [] }]);
  }

  const DAYS = '일월화수목금토';
  /** 자유학기 수업 날짜: 첫 주(그 주 아무 날)와 「월2,3」에서 회마다 날짜와 차시 수를 만든다. 쉬는 날은 빼지 않는다 → [{ date:'3/9', full:'2026.3.9', hours }] */
  function lessonDates(firstWeek, time, total) {
    const m = /^([월화수목금토일])\s*(.*)$/.exec(clean(time));
    const per = m ? Math.max(1, (m[2].match(/\d+/g) || []).length) : 1;
    const at = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(firstWeek || ''));
    const out = [];
    for (let left = total, i = 0; left > 0; i++, left -= per) {
      let date = '', full = '';
      if (at && m) {
        const d = new Date(Date.UTC(+at[1], +at[2] - 1, +at[3]));
        d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + ((DAYS.indexOf(m[1]) + 6) % 7) + i * 7);
        date = `${d.getUTCMonth() + 1}/${d.getUTCDate()}`; full = `${d.getUTCFullYear()}.${d.getUTCMonth() + 1}.${d.getUTCDate()}`;
      }
      out.push({ date, full, hours: Math.min(per, left) });
    }
    return out;
  }
  /**
   * 자유학기 출석부(수업 하나 = 엑셀 한 장, A4 세로 한 쪽). 2026년 출석부 양식 그대로:
   * 「자유학기 ( 프로그램 ) 출석부」 · 결재란(담당 · 부장 · 교감) · 학교 / 기간 / 담당 (인) · 연번/학년/반/번호/이름 · 차시와 날짜 · 비고. 한 줄 건너 옅은 색.
   * m: { program, school, info, days:lessonDates(…), students:[{ grade, class, number, name }], blankRows }
   */
  function rollSheet(m) {
    const n = m.days.reduce((a, d) => a + d.hours, 0), all = 7 + n, last = all - 1, sign = all - 7; // 결재란은 오른쪽 7칸(「결재」 한 칸 + 세 사람 두 칸씩)
    const { box, boxTextC: boxText, boxAlt, boxTextAlt, boxHead, boxHeadWrap, titleC } = STYLE, cell = (v, st) => ({ v, s: st }), line = (st) => Array.from({ length: all }, () => cell('', st));
    const merges = [], rows = [];
    const top = Array.from({ length: all }, (_, c) => cell('', c >= sign ? boxHead : 0)), under = Array.from({ length: all }, (_, c) => cell('', c > sign ? box : c === sign ? boxHead : 0));
    top[0] = cell(`자유학기 ( ${m.program} ) 출석부`, titleC); top[sign] = cell('결\n재', boxHeadWrap);
    merges.push([0, 0, 1, sign - 1], [0, sign, 1, sign]);
    ['담당', '부장', '교감'].forEach((v, k) => { const c = sign + 1 + k * 2; top[c] = cell(v, boxHead); merges.push([0, c, 0, c + 1], [1, c, 1, c + 1]); });
    rows.push(top, under);
    const dated = m.days.filter((d) => d.full);
    const period = dated.length ? `${dated[0].full} ∼ ${dated[dated.length - 1].full}` : '';
    rows.push([cell(`학교 : ${m.school || ''}          기간 : ${period}  (${m.days.length}회 ${n}차시)`, 0)], [cell(`담당 :                         (인)          ${m.info} · ${m.students.length}명`, 0)]);
    merges.push([2, 0, 2, last], [3, 0, 3, last]);
    const h1 = line(boxHead), h2 = line(boxHead);
    ['연번', '학년', '반', '번호', '이름'].forEach((v, c) => { h1[c] = cell(v, boxHead); merges.push([4, c, 5, c]); });
    h1[5] = cell('차시', boxHead); h2[5] = cell('날짜', boxHead);
    h1[last] = cell('비고', boxHead); merges.push([4, last, 5, last]);
    let c = 6, k = 1;
    for (const d of m.days) {
      h2[c] = cell(d.date, boxHead);
      for (let q = 0; q < d.hours; q++) h1[c + q] = cell(k++, boxHead);
      if (d.hours > 1) merges.push([5, c, 5, c + d.hours - 1]);
      c += d.hours;
    }
    rows.push(h1, h2);
    const count = Math.max(25, m.students.length + (m.blankRows || 0)); // 양식처럼 적어도 25줄(전입생을 손으로 적을 자리)
    for (let r = 0; r < count; r++) {
      const x = m.students[r], alt = r % 2 === 1, row = line(alt ? boxAlt : box);
      if (x) { [r + 1, x.grade, x.class, x.number].forEach((v, q) => { row[q] = cell(v, alt ? boxAlt : box); }); row[4] = cell(x.name || '', alt ? boxTextAlt : boxText); }
      merges.push([6 + r, 4, 6 + r, 5]); // 이름은 「차시 · 날짜」 칸까지 넓게
      rows.push(row);
    }
    return { name: tabName(m.program, new Set()), widths: [4.5, 4, 3.5, 4.5, 7.5, 4.5, ...Array.from({ length: n }, () => 3.8), 7], rowHeight: 21, heights: { 0: 18, 1: 34, 2: 20, 3: 20, 4: 19, 5: 19 }, print: true, onePage: true, merges, rows };
  }

  /**
   * 내려받을 양식. 이미 입력한 명단·프로그램이 있으면 채워서 준다(고쳐서 다시 올릴 수 있게).
   * data: { title, students:[{grade,class,number,name}], programs:[{name,description,place,target,maxCapacity}], contact, deadlineText, limits:[{grade,class,number,name,program}] }
   */
  function buildTemplate(data) {
    const d = data || {};
    const head = (...names) => names.map((v) => ({ v, s: STYLE.head }));
    const pad = (rows, width, min, style) => { const out = rows.slice(); while (out.length < min) out.push(Array.from({ length: width }, () => ({ v: '', s: style }))); return out; };
    const cells = (arr, style) => arr.map((v) => ({ v: v == null ? '' : v, s: style }));
    const students = (d.students || []).map((s) => cells([s.grade, s.class, s.number, s.name], STYLE.input));
    const programs = (d.programs || []).map((p) => cells([p.name, p.description, p.place, p.target, p.maxCapacity], STYLE.input));
    const limits = (d.limits || []).map((r) => cells([r.grade, r.class, r.number, r.name, r.program], STYLE.input));
    const note = (v) => [{ v, s: STYLE.note }];
    const programSheet = { name: SHEETS.programs, widths: [20, 36, 24, 12, 12], freeze: 1, rows: [head('프로그램 이름', '설명', '장소·준비물', '배정 인원', '최대 인원'), ...pad(programs, 5, Math.max(12, programs.length + 4), STYLE.input)] };
    const settingSheet = { name: SHEETS.settings, widths: [14, 34, 52], freeze: 1, rows: [
      head('항목', '내용', '적는 법'),
      [{ v: '문의처', s: STYLE.input }, { v: d.contact || '', s: STYLE.text }, { v: '예: 체육부 ○○○ 선생님 (2층 교무실)', s: STYLE.note }],
      [{ v: '시작 시각', s: STYLE.input }, { v: d.openText || '', s: STYLE.text }, { v: '예: 2026-11-20 18:00 · 그 시각부터 자동으로 열립니다. 비워 두면 ‘접수 시작’을 누른 즉시 열립니다', s: STYLE.note }],
      [{ v: '마감 시각', s: STYLE.input }, { v: d.deadlineText || '', s: STYLE.text }, { v: '예: 2026-11-20 16:00 · 비워 두면 선생님이 직접 마감합니다', s: STYLE.note }],
    ] };
    // 코드만 쓰는 모집: 이름·학년·반을 적는 시트를 아예 넣지 않는다(서버에 올라가지 않으므로 헷갈리지 않게)
    if (d.anon) return buildXlsx([
      { name: SHEETS.guide, widths: [92], rows: [
        note(`${d.title || '찜콩'} — 엑셀 양식 (코드만 쓰는 모집)`),
        note('① [프로그램] 시트에 프로그램 이름을 적습니다. 배정 인원을 비워 두면 인원에 맞춰 고르게 나눕니다.'),
        note('② [설정] 시트는 필요할 때만 적습니다.'),
        note('③ 저장한 뒤 교사 화면에서 “양식 올리기”를 누르면 한 번에 적용됩니다.'),
        note('학생 이름·학번은 이 양식에 적지 않습니다. 코드를 발급한 뒤 받는 [코드 대조표] 엑셀에 적어 선생님 컴퓨터에만 두세요.'),
        note('시트 이름과 각 시트의 첫 줄(초록색 제목)은 바꾸지 마세요. 줄은 얼마든지 늘려도 됩니다.'),
      ] },
      programSheet, settingSheet,
    ]);
    return buildXlsx([
      { name: SHEETS.guide, widths: [92], rows: [
        note(`${d.title || '찜콩'} — 엑셀 양식`),
        note('① [학생 명단] 시트에 학년·반·번호·이름을 적습니다.'),
        note('② [프로그램] 시트에 프로그램 이름을 적습니다. 배정 인원을 비워 두면 학생 수에 맞춰 고르게 나눕니다.'),
        note('③ [설정] [참여 제한] 시트는 필요할 때만 적습니다. 참여 제한에는 안전·참여 조건만 적고 사유는 적지 않습니다.'),
        note('④ 저장한 뒤 교사 화면에서 “양식 올리기”를 누르면 한 번에 적용됩니다.'),
        note('시트 이름과 각 시트의 첫 줄(초록색 제목)은 바꾸지 마세요. 줄은 얼마든지 늘려도 됩니다.'),
      ] },
      { name: SHEETS.roster, widths: [8, 8, 8, 18], freeze: 1, rows: [head('학년', '반', '번호', '이름'), ...pad(students, 4, Math.max(40, students.length + 10), STYLE.input)] },
      programSheet, settingSheet,
      { name: SHEETS.limits, widths: [8, 8, 8, 18, 26], freeze: 1, rows: [head('학년', '반', '번호', '이름', '참여할 수 없는 프로그램'), ...pad(limits, 5, Math.max(8, limits.length + 4), STYLE.input)] },
    ]);
  }

  /**
   * 코드만 쓰는 모집의 대조표. 선생님 컴퓨터에만 두는 파일이다(서버에는 번호만 있다).
   * data: { title, codes:[{ number, code, sid, name }] }
   * [코드 대조표] 번호·신청코드·학번·이름·배정 프로그램(수식) / [결과 붙여넣기] 결과 엑셀을 통째로 붙이는 곳
   */
  const MATCH_SHEETS = { guide: '쓰는 방법', table: '코드 대조표', paste: '결과 붙여넣기', attendance: '출석부' };
  function buildCodeSheet(data) {
    const d = data || {};
    const head = (...names) => names.map((v) => ({ v, s: STYLE.head }));
    const note = (v) => [{ v, s: STYLE.note }];
    const codes = (d.codes || []).slice().sort((x, y) => x.number - y.number);
    return buildXlsx([
      { name: MATCH_SHEETS.guide, widths: [96], rows: [
        note(`${d.title || '찜콩'} — 코드 대조표 (선생님 컴퓨터에만 두는 파일)`),
        note('① [코드 대조표] 시트의 학번·이름 칸에 번호마다 학생을 적습니다. 이 파일은 찜콩에 올리지 않습니다.'),
        note('② 학생에게는 코드 쪽지만 나눠 줍니다.'),
        note('③ 배정이 끝나면 찜콩 결과 화면에서 「결과 엑셀」을 내려받아, 그 표 전체를 복사해 [결과 붙여넣기] 시트의 A1 칸에 붙입니다.'),
        note('④ [코드 대조표] 시트의 「배정 프로그램」 칸이 번호에 맞춰 저절로 채워집니다.'),
        note('신청코드는 다시 볼 수 없으니 이 파일을 잃어버리지 마세요. 잃어버리면 그 학생의 코드를 새로 발급해야 합니다.'),
      ] },
      { name: MATCH_SHEETS.table, widths: [8, 16, 12, 16, 28], freeze: 1, rows: [
        head('번호', '신청코드', '학번', '이름', '배정 프로그램'),
        ...codes.map((c, i) => [{ v: c.number, s: STYLE.input }, { v: c.code || '', s: STYLE.text }, { v: c.sid || '', s: STYLE.text }, { v: c.name || '', s: STYLE.text },
          { f: `IFERROR(VLOOKUP(A${i + 2},'${MATCH_SHEETS.paste}'!A:B,2,FALSE),"")`, s: STYLE.input }]),
      ] },
      { name: MATCH_SHEETS.paste, widths: [8, 28], freeze: 1, rows: [head('번호', '배정 프로그램')] },
    ]);
  }
  /**
   * 학생 대조표(학교 공통 코드). 선생님 컴퓨터에만 두는 파일 하나로 세 가지를 한다.
   *  ① 학년·반·번호·이름을 적어 찜콩에 올린다(브라우저가 이름을 떼고 학번만 보낸다)
   *  ② 발급한 코드가 [코드 붙여넣기] 시트에 들어 있어 이름 옆에 코드가 뜬다(수식)
   *  ③ 결과를 [결과 붙여넣기] 시트에 붙이면 이름 옆에 배정 프로그램이 뜬다(수식)
   * data: { title, codes:[{ grade, class, number, name, code }], results:[{ grade, class, number, program }], resultTitle }
   * 학번 = 학년·반(2자리)·번호(2자리)
   */
  const studentNo = (x) => x.grade * 10000 + x.class * 100 + x.number;
  const MATCH_CODES = '코드 붙여넣기';
  function buildSchoolCodeSheet(data) {
    const d = data || {};
    const head = (...names) => names.map((v) => ({ v, s: STYLE.head }));
    const note = (v) => [{ v, s: STYLE.note }];
    const list = (d.codes || []).slice().sort((x, y) => studentNo(x) - studentNo(y));
    const withCode = list.filter((c) => c.code);
    const results = (d.results || []).slice().sort((x, y) => studentNo(x) - studentNo(y));
    const codeOf = new Map(withCode.map((c) => [studentNo(c), c.code]));
    const resultOf = new Map(results.map((r) => [studentNo(r), r.program || '미배정']));
    // 숫자로 붙였든 글자로 붙였든 학번이 맞으면 찾는다
    const look = (r, sheet) => `IF(E${r}="","",IFERROR(VLOOKUP(E${r},'${sheet}'!A:B,2,FALSE),IFERROR(VLOOKUP(E${r}&"",'${sheet}'!A:B,2,FALSE),"")))`;
    const line = (c, r) => {
      const no = c ? studentNo(c) : null;
      return [
        { v: c ? c.grade : '', s: STYLE.input }, { v: c ? c.class : '', s: STYLE.input }, { v: c ? c.number : '', s: STYLE.input }, { v: c ? c.name || '' : '', s: STYLE.text },
        { f: `IF(OR(A${r}="",B${r}="",C${r}=""),"",A${r}*10000+B${r}*100+C${r})`, v: no, s: STYLE.input },
        { f: look(r, MATCH_CODES), v: no ? codeOf.get(no) || '' : '', s: STYLE.input },
        { f: look(r, MATCH_SHEETS.paste), v: no ? resultOf.get(no) || '' : '', s: STYLE.input },
      ];
    };
    const total = Math.max(list.length + 30, 60);
    // 출석부: 프로그램마다 탭 하나(연번·학번·이름·날짜 칸). 결과를 넣어 만들 때만 생긴다
    const DAYS = 12, WIDE = DAYS + 4;
    const nameOf = new Map(list.map((c) => [studentNo(c), c.name || '']));
    const groups = new Map((d.programs || []).map((p) => [p, []]));
    for (const r of results) { const p = r.program || '미배정'; if (!groups.has(p)) groups.set(p, []); groups.get(p).push(r); }
    const attendance = [], usedTabs = new Set([MATCH_SHEETS.guide, MATCH_SHEETS.table, MATCH_SHEETS.paste, MATCH_CODES].map((x) => x.toLowerCase()));
    for (const [program, members] of groups) {
      if (!members.length) continue;
      const sheetRows = [];
      sheetRows.push([{ v: `${program} 출석부`, s: STYLE.title }]);
      sheetRows.push([{ v: `${d.resultTitle || ''} · ${members.length}명 · 지도교사:`.replace(/^ · /, '') }]);
      sheetRows.push(['연번', '학번', '이름', ...Array.from({ length: DAYS }, () => '/'), '비고'].map((v) => ({ v, s: STYLE.boxHead })));
      const lines = members.map((r, i) => [i + 1, studentNo(r), nameOf.get(studentNo(r)) || '']);
      for (let i = 0; i < 3; i++) lines.push([members.length + i + 1, '', '']); // 전입생을 손으로 적을 빈 줄
      for (const [n, no, name] of lines) sheetRows.push([{ v: n, s: STYLE.box }, { v: no, s: STYLE.box }, { v: name, s: STYLE.boxText }, ...Array.from({ length: WIDE - 3 }, () => ({ v: '', s: STYLE.box }))]);
      attendance.push({ name: tabName(program, usedTabs), widths: [5, 8, 12, ...Array.from({ length: DAYS }, () => 4.3), 8], rowHeight: 21, print: true, rows: sheetRows });
    }
    return buildXlsx([
      { name: MATCH_SHEETS.guide, widths: [100], rows: [
        note(`${d.title || '찜콩'} — 학생 대조표 (선생님 컴퓨터에만 두는 파일)`),
        note('① [코드 대조표] 시트에 학년·반·번호·이름을 적습니다(명렬표에서 복사해 붙여도 됩니다). 학번은 저절로 계산됩니다.'),
        note('② 찜콩 → 학교 설정 → 「명단 올리기」에서 이 파일을 고릅니다. 이름은 선생님 컴퓨터에서 떼어 내고 학년·반·번호만 찜콩에 올라갑니다.'),
        note('③ 코드를 발급한 뒤 「대조표 저장」을 누르면 코드가 채워진 이 파일을 다시 받습니다. 받은 파일을 바탕화면에 두고 계속 씁니다.'),
        note('④ 배정이 끝나면 결과 화면에서 「대조표에 결과 넣어 받기」를 누르거나, 「결과 엑셀」의 표를 복사해 [결과 붙여넣기] 시트 A1 칸에 붙입니다. 이름 옆 「배정 프로그램」이 채워집니다.'),
        note('⑤ 찜콩에서 결과를 넣어 받은 파일에는 프로그램 이름으로 된 출석부 탭이 프로그램마다 하나씩 있습니다. 탭을 골라 그대로 인쇄해 씁니다.'),
        note('학생이 코드를 잃어버리면 학교 설정에서 그 학생만 다시 발급하고, [코드 붙여넣기] 시트에서 그 학번의 코드를 고쳐 적습니다(「대조표 저장」을 다시 받아도 됩니다).'),
        note('이 파일에는 이름과 코드가 함께 있습니다. 메신저·공유 폴더·찜콩 문의에 올리지 말고 선생님 컴퓨터에만 두세요. 다 쓴 뒤에는 지웁니다.'),
        note('시트 이름과 첫 줄(초록색 제목)은 바꾸지 마세요.'),
      ] },
      { name: MATCH_SHEETS.table, widths: [7, 7, 7, 16, 10, 16, 28], freeze: 1, rows: [
        head('학년', '반', '번호', '이름', '학번', '신청코드', d.resultTitle ? `배정 프로그램 (${d.resultTitle})` : '배정 프로그램'),
        ...Array.from({ length: total }, (_, i) => line(list[i], i + 2)),
      ] },
      { name: MATCH_CODES, widths: [10, 16], freeze: 1, rows: [head('학번', '신청코드'), ...withCode.map((c) => [{ v: studentNo(c), s: STYLE.input }, { v: c.code, s: STYLE.text }])] },
      { name: MATCH_SHEETS.paste, widths: [10, 28], freeze: 1, rows: [head('학번', '배정 프로그램'), ...results.map((r) => [{ v: studentNo(r), s: STYLE.input }, { v: r.program || '미배정', s: STYLE.text }])] },
      ...attendance,
    ]);
  }
  /**
   * 대조표(또는 그냥 명렬표)를 이 컴퓨터에서 읽는다. 서버로 보내지 않는다.
   * 돌려주는 값: { match, students:[{grade,class,number,name}], codes: Map('학년-반-번호' → 코드) } · 대조표가 아니면 match=false
   */
  function readSchoolCodeSheet(rows) {
    const sheets = splitSheets(rows);
    const table = sheets.find((x) => x.name === MATCH_SHEETS.table);
    const at = table ? table.rows.findIndex((r) => ['학년', '반', '번호', '이름'].every((h) => r.map(clean).includes(h))) : -1;
    if (at < 0) return { match: false, students: [], codes: new Map() };
    const headRow = table.rows[at].map(clean);
    const col = (h) => headRow.indexOf(h);
    const num = (v) => { const t = clean(v).replace(/\.0+$/, ''); return /^\d{1,3}$/.test(t) ? Number(t) : null; };
    const isCode = (v) => /^[A-Z0-9]{4}-?[A-Z0-9]{4}$/i.test(clean(v));
    const fmt = (v) => { const t = clean(v).toUpperCase().replace('-', ''); return t.slice(0, 4) + '-' + t.slice(4); };
    const students = [], codes = new Map(), seen = new Set();
    for (const r of table.rows.slice(at + 1)) {
      const g = num(r[col('학년')]), c = num(r[col('반')]), n = num(r[col('번호')]);
      if (!g || !c || !n || seen.has(`${g}-${c}-${n}`)) continue;
      seen.add(`${g}-${c}-${n}`);
      students.push({ grade: g, class: c, number: n, name: clean(r[col('이름')]).slice(0, 40) });
      if (col('신청코드') >= 0 && isCode(r[col('신청코드')])) codes.set(`${g}-${c}-${n}`, fmt(r[col('신청코드')])); // 엑셀이 계산해 둔 값(옛 대조표는 값 그대로)
    }
    const paste = sheets.find((x) => x.name === MATCH_CODES);
    for (const r of paste ? paste.rows : []) { // 코드 시트가 있으면 이쪽이 원본이다
      const no = Number(clean(r[0]).replace(/\.0+$/, ''));
      if (!Number.isInteger(no) || no < 10101 || !isCode(r[1])) continue;
      const k = `${Math.floor(no / 10000)}-${Math.floor(no / 100) % 100}-${no % 100}`;
      if (seen.has(k)) codes.set(k, fmt(r[1]));
    }
    return { match: true, students, codes };
  }
  /** 결과 엑셀: 번호와 배정 프로그램만. 통째로 복사해 대조표의 [결과 붙여넣기] 시트에 붙인다. rows:[{ number, program }] */
  function buildResultSheet(data) {
    const d = data || {};
    const keyName = d.keyName || '번호';
    const rows = (d.rows || []).slice().sort((x, y) => x.number - y.number);
    return buildXlsx([{ name: '배정 결과', widths: [8, 28], freeze: 1, rows: [
      [{ v: keyName, s: STYLE.head }, { v: '배정 프로그램', s: STYLE.head }],
      ...rows.map((r) => [{ v: r.number, s: STYLE.input }, { v: r.program || '미배정', s: STYLE.text }]),
    ] }]);
  }

  // ───────── 올린 양식 읽기 ─────────
  function splitSheets(rows) {
    const out = [];
    let cur = { name: '', rows: [] };
    for (const r of rows) {
      if (r[0] === RosterImport.SHEET_MARK) { if (cur.rows.length || cur.name) out.push(cur); cur = { name: clean(r[1]), rows: [] }; }
      else cur.rows.push(r);
    }
    out.push(cur);
    return out;
  }

  const toInt = (v) => { const s = clean(v).replace(/\.0+$/, '').replace(/명$/, ''); return /^\d{1,4}$/.test(s) ? Number(s) : null; };

  function readPrograms(rows) {
    const errors = [];
    const programs = [];
    let cols = null;
    rows.forEach((r, i) => {
      const cells = r.map(clean);
      if (!cells.some((c) => c !== '')) return;
      if (!cols) {
        const find = (re, not) => cells.findIndex((c) => re.test(squash(c)) && !(not && not.test(squash(c))));
        const name = find(/(이름|프로그램|동아리|종목|부서|강좌|클럽)/, /(설명|소개|장소|인원|최대)/);
        if (name === -1) return;
        cols = { name, description: find(/(설명|소개|내용|활동)/), place: find(/(장소|준비물)/), target: find(/(배정|인원|정원)/, /(최대|상한|안전)/), max: find(/(최대|상한|안전)/) };
        return;
      }
      const name = cells[cols.name];
      if (!name) return;
      const read = (col, label) => {
        if (col === -1 || !cells[col]) return null;
        const n = toInt(cells[col]);
        if (n === null || n < 1) errors.push(`프로그램 ${i + 1}번째 줄 “${name}” — ${label} “${cells[col]}”은(는) 1 이상의 숫자여야 합니다.`);
        return n;
      };
      programs.push({ name, description: cols.description === -1 ? '' : cells[cols.description] || '', place: cols.place === -1 ? '' : cells[cols.place] || '', target: read(cols.target, '배정 인원'), maxCapacity: read(cols.max, '최대 인원') });
    });
    const seen = new Set();
    for (const p of programs) { if (seen.has(p.name)) errors.push(`프로그램 “${p.name}”이(가) 두 번 적혀 있습니다.`); seen.add(p.name); }
    return { programs, errors };
  }

  /** "2026-11-20 16:00", "2026.11.20 오후 4시", 엑셀 날짜 숫자 → ISO 시각. 못 읽으면 null */
  function readDeadline(value, startOfDay) { // 시각이 없으면 마감은 23:59, 시작은 00:00 으로 본다
    const s = clean(value);
    if (!s) return undefined;
    if (/^\d+(\.\d+)?$/.test(s) && Number(s) > 30000 && Number(s) < 80000) { // 엑셀 날짜 일련번호
      const t = new Date(Math.round((Number(s) - 25569) * 86400000));
      const whole = Number.isInteger(Number(s));
      return new Date(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate(), whole ? (startOfDay ? 0 : 23) : t.getUTCHours(), whole ? (startOfDay ? 0 : 59) : t.getUTCMinutes()).toISOString();
    }
    const m = s.match(/(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})\s*[.일]?\s*(?:(오전|오후)?\s*(\d{1,2})\s*(?:[:시]\s*(\d{1,2})?\s*분?)?)?/);
    if (!m) return null;
    let hour = m[5] === undefined ? (startOfDay ? 0 : 23) : Number(m[5]);
    const minute = m[5] === undefined ? (startOfDay ? 0 : 59) : Number(m[6] || 0);
    if (m[4] === '오후' && hour < 12) hour += 12;
    if (m[4] === '오전' && hour === 12) hour = 0;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), hour, minute);
    return Number.isNaN(d.getTime()) || hour > 23 || minute > 59 ? null : d.toISOString();
  }

  function readSettings(rows) {
    const out = {};
    const errors = [];
    for (const r of rows) {
      const key = squash(r[0]);
      const value = clean(r[1]);
      if (/문의/.test(key) && value) out.contact = value; // 비워 두면 기존 문의처를 그대로 둔다
      if (/시작/.test(key)) {
        const d = readDeadline(value, true);
        if (d === null) errors.push(`설정: 시작 시각 “${value}”을(를) 읽지 못했습니다. 예: 2026-11-20 18:00`);
        else if (d !== undefined) out.openAt = d;
      }
      if (/마감/.test(key)) {
        const d = readDeadline(value);
        if (d === null) errors.push(`설정: 마감 시각 “${value}”을(를) 읽지 못했습니다. 예: 2026-11-20 16:00`);
        else if (d !== undefined) out.deadlineAt = d;
      }
    }
    return { settings: out, errors };
  }

  function readLimits(rows) {
    const errors = [];
    const limits = [];
    let cols = null;
    rows.forEach((r, i) => {
      const cells = r.map(clean);
      if (!cells.some((c) => c !== '')) return;
      if (!cols) {
        const find = (re) => cells.findIndex((c) => re.test(squash(c)));
        const program = find(/(프로그램|참여)/);
        if (program === -1) return;
        cols = { grade: find(/^학년$/), class: find(/^(반|학급)$/), number: find(/^(번호|번)$/), sid: find(/^학번$/), name: find(/^(이름|성명)$/), program };
        return;
      }
      const program = cells[cols.program];
      if (!program) return;
      const id = {};
      if (cols.sid !== -1) Object.assign(id, RosterImport.readCell(cells[cols.sid], 'sid'));
      for (const role of ['grade', 'class', 'number']) if (cols[role] !== -1) Object.assign(id, RosterImport.readCell(cells[cols[role]], role));
      if (!id.grade || !id.class || !id.number) return errors.push(`참여 제한 ${i + 1}번째 줄 — 학년·반·번호를 읽지 못했습니다.`);
      limits.push({ grade: id.grade, class: id.class, number: id.number, name: cols.name === -1 ? '' : cells[cols.name] || '', program });
    });
    return { limits, errors };
  }

  /** 학생 수에 맞춰 고르게 나눈다(최대 인원 이하). 불가능하면 null */
  function balance(count, maxes) {
    const t = maxes.map(() => 0);
    for (let left = count; left > 0; left--) {
      let best = -1;
      maxes.forEach((max, i) => { if ((max == null || t[i] < max) && (best === -1 || t[i] < t[best])) best = i; });
      if (best === -1) return null;
      t[best]++;
    }
    return t;
  }

  /**
   * 올린 파일(표)을 읽는다. currentStudents: 명단 시트가 없을 때 인원 계산에 쓸 현재 학생 수.
   * 반환: { roster|null, programs|null, settings, limits|null, errors:[...], notes:[...] }
   */
  function readForm(rows, currentStudents) {
    const sheets = splitSheets(rows);
    const pick = (re) => sheets.find((s) => re.test(squash(s.name)) && !/작성/.test(s.name));
    const errors = [];
    const notes = [];
    let rosterSheet = pick(/(명단|명부|명렬|학생)/);
    const programSheet = pick(/(프로그램|동아리|종목|부서|강좌|클럽)/);
    const settingSheet = pick(/설정/);
    const limitSheet = pick(/제한/);
    let roster = null;
    if (rosterSheet) roster = RosterImport.normalizeRoster(rosterSheet.rows);
    else if (!programSheet && !settingSheet && !limitSheet) roster = RosterImport.normalizeRoster(rows.filter((r) => !(r[0] === RosterImport.SHEET_MARK && /작성/.test(clean(r[1])))));
    // 빈 양식의 명단 시트(제목 줄만 있음)는 "명단 없음"으로 본다
    if (roster && !roster.students.length && roster.errors.length === 1 && /찾지 못했습니다/.test(roster.errors[0])) roster = null;
    if (roster) errors.push(...roster.errors.map((e) => '명단 ' + e));

    let programs = null;
    if (programSheet) {
      const p = readPrograms(programSheet.rows);
      errors.push(...p.errors);
      if (p.programs.length) {
        programs = p.programs;
        const count = roster ? roster.students.length : Number(currentStudents) || 0;
        const blanks = programs.filter((x) => x.target === null);
        if (blanks.length && !p.errors.length) {
          const fixed = programs.reduce((a, x) => a + (x.target || 0), 0);
          const t = count - fixed >= blanks.length ? balance(count - fixed, blanks.map((x) => x.maxCapacity)) : null;
          if (!t) errors.push(count ? `프로그램: 학생 ${count}명을 배정 인원이 빈 프로그램 ${blanks.length}개에 나눌 수 없습니다. 배정·최대 인원을 확인해 주세요.` : '프로그램: 학생 명단이 없어 배정 인원을 나눌 수 없습니다.');
          else { blanks.forEach((x, i) => { x.target = t[i]; }); notes.push(`배정 인원이 빈 프로그램 ${blanks.length}개는 고르게 나눴습니다.`); }
        }
        const sum = programs.reduce((a, x) => a + (x.target || 0), 0);
        if (count && !errors.length && sum !== count) notes.push(`배정 인원 합계 ${sum}명이 학생 ${count}명과 다릅니다. 적용 후 화면에서 맞춰 주세요.`);
      }
    }
    const st = settingSheet ? readSettings(settingSheet.rows) : { settings: {}, errors: [] };
    errors.push(...st.errors);
    const lm = limitSheet ? readLimits(limitSheet.rows) : { limits: [], errors: [] };
    errors.push(...lm.errors);
    if (!roster && !programs && !Object.keys(st.settings).length && !lm.limits.length && !errors.length) errors.push('적용할 내용이 없습니다. 양식의 [학생 명단]·[프로그램] 시트에 내용을 적어 주세요.');
    return { roster, programs, settings: st.settings, limits: limitSheet ? lm.limits : null, errors, notes };
  }

  return { SHEETS, MATCH_SHEETS, MATCH_CODES, STYLE, tabName, buildXlsx, buildTemplate, buildCodeSheet, buildSchoolCodeSheet, readSchoolCodeSheet, buildResultSheet, buildAttendanceBook, lessonDates, rollSheet, studentNo, readForm, readPrograms, readDeadline, balance, crc32, zipStore };
});
