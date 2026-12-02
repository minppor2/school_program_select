'use strict';
/* 첫 화면 무대: 작은 큐브들이 QR → 섞기 → 체크 모양으로 모였다 흩어진다(신청 → 배정 → 완료).
   그림만 그린다. 서버와 주고받는 것도, 저장하는 것도 없다. '동작 줄이기'를 켠 기기에서는 멈춘 그림 한 장만 보인다. */
const Front = (() => {
  const N = 260, G = 21, HOLD = 3.6, MOVE = 1.9, TAU = Math.PI * 2;
  const COLORS = [[196, 216, 207], [25, 211, 154], [12, 128, 96]]; // 밝은 회색, 강조색(민트), 짙은 민트
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const R = Array.from({ length: N }, () => [rnd(), rnd(), rnd(), rnd()]);
  const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
  const clamp = (x) => Math.min(1, Math.max(0, x));
  const dust = (i) => ({ x: (R[i][0] - 0.5) * 46, y: (R[i][1] - 0.5) * 30, z: -6 - R[i][2] * 16, s: 0.16 + R[i][3] * 0.22, c: R[i][3] < 0.3 ? 1 : 2 });

  // 칸(가로 G × 세로 G)에서 채워진 곳마다 큐브를 하나씩 놓는다. 남는 큐브는 멀리 흩어 둔다
  function place(cells, color) {
    const order = cells.map((c, k) => [c, c[0] + ((k * 7919) % 13) / 13]).sort((a, b) => a[1] - b[1]).map((e) => e[0]);
    return R.map((_, i) => {
      if (i >= order.length) return dust(i);
      const [x, y] = order[i];
      return { x: x - (G - 1) / 2, y: (G - 1) / 2 - y, z: 0, s: 0.88, c: color(x, y) };
    });
  }
  // 실제 주소가 들어 있지 않은, 모양만 QR인 무늬
  function qrCells() {
    const eye = (x, y, ox, oy) => { const a = x - ox, b = y - oy; if (a < 0 || b < 0 || a > 7 || b > 7) return null; if (a > 6 || b > 6) return false; return a === 0 || b === 0 || a === 6 || b === 6 || (a > 1 && a < 5 && b > 1 && b < 5); };
    let s = 91; const q = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
    const out = [];
    for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) {
      const r = q() < 0.42; let v = eye(x, y, 0, 0);
      if (v === null) v = eye(x, y, G - 7, 0); if (v === null) v = eye(x, y, 0, G - 7); if (v === null) v = r;
      if (v) out.push([x, y]);
    }
    return out;
  }
  // 선으로 그린 그림을 칸으로 나눈다
  function drawnCells(paths, width) {
    const k = 6, c = document.createElement('canvas'); c.width = c.height = G * k;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.scale((G * k) / 24, (G * k) / 24); g.lineWidth = width; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#fff';
    for (const p of paths) g.stroke(new Path2D(p));
    const d = g.getImageData(0, 0, G * k, G * k).data, out = [];
    for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) { let a = 0; for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) a += d[((y * k + j) * G * k + x * k + i) * 4 + 3]; if (a / (k * k) > 110) out.push([x, y]); }
    return out;
  }
  const inEye = (x, y) => (x < 7 && y < 7) || (x > G - 8 && y < 7) || (x < 7 && y > G - 8);
  let shapes = null;
  const build = () => [
    place(qrCells(), (x, y) => (inEye(x, y) ? 1 : 0)),
    place(drawnCells(['M2 6h4c5 0 6 12 11 12h4M2 18h4c5 0 6-12 11-12h4', 'M18 3l3 3l-3 3M18 15l3 3l-3 3'], 2.5), () => 1),
    place(drawnCells(['M3 12.500l6 6L21.500 5.500'], 3.6), () => 1),
  ];

  let canvas = null, ctx = null, raf = 0, t0 = 0, onStep = null, last = -1, tiltX = 0, tiltY = 0, aimX = 0, aimY = 0, ro = null;
  const still = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const FACES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  const CORNERS = [ // 면마다 네 모서리(±1)
    [[1, -1, -1], [1, 1, -1], [1, 1, 1], [1, -1, 1]], [[-1, -1, 1], [-1, 1, 1], [-1, 1, -1], [-1, -1, -1]],
    [[-1, 1, -1], [-1, 1, 1], [1, 1, 1], [1, 1, -1]], [[-1, -1, 1], [-1, -1, -1], [1, -1, -1], [1, -1, 1]],
    [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]], [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]],
  ];
  const LIGHT = [-0.42, 0.72, 0.55];
  const items = Array.from({ length: N }, () => ({ x: 0, y: 0, z: 0, s: 0, r: 0, g: 0, b: 0, d: 0 }));

  function frame(now) {
    raf = 0;
    if (!canvas || !canvas.isConnected) return stop();
    const w = canvas.clientWidth, h = canvas.clientHeight, dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (!w || !h) { raf = requestAnimationFrame(frame); return; }
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    const fixed = still(), t = fixed ? 2.4 : (now - t0) / 1000;
    // 처음 2.2초: 흩어진 데서 QR로. 그 뒤로는 머물렀다(HOLD) 다음 모양으로(MOVE)
    let from, to, p, step;
    if (t < 2.2) { from = null; to = shapes[0]; p = t / 2.2; step = 0; } else {
      const u = (t - 2.2) / (HOLD + MOVE), k = Math.floor(u), f = (u - k) * (HOLD + MOVE);
      from = shapes[k % 3]; to = shapes[(k + 1) % 3]; p = clamp((f - HOLD) / MOVE); step = p > 0.5 ? (k + 1) % 3 : k % 3;
    }
    if (step !== last) { last = step; if (onStep) onStep(step); }
    tiltX += (aimX - tiltX) * 0.05; tiltY += (aimY - tiltY) * 0.05;
    // 넓은 화면: 글과 로그인 칸 사이의 빈 곳 한가운데에. 좁은 화면: 오른쪽 위에 작고 흐리게
    const wide = w >= 900, box = canvas.getBoundingClientRect();
    const head = wide && canvas.parentNode.querySelector('h1'), side = wide && canvas.parentNode.querySelector('.front-side');
    const left = head ? head.getBoundingClientRect().right - box.left : w * 0.36, right = side ? side.getBoundingClientRect().left - box.left : w * 0.64;
    const u = wide ? Math.max(8, Math.min((right - left) / 27, h * 0.022, 19)) : Math.min(w * 0.017, 9);
    const cx = wide ? (left + right) / 2 : w * 0.8, cy = wide ? h * 0.5 : 114;
    const yaw = -0.5 + (fixed ? 0 : Math.sin(t * 0.35) * 0.14) + tiltX * 0.25, pitch = 0.26 + tiltY * 0.18;
    const cyw = Math.cos(yaw), syw = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), D = 70;
    const rot = (x, y, z) => { const x1 = x * cyw + z * syw, z1 = -x * syw + z * cyw; return [x1, y * cp - z1 * sp, y * sp + z1 * cp]; };
    for (let i = 0; i < N; i++) {
      const a = from ? from[i] : dust(i), b = to[i], q = ease(clamp((p - (i / N) * 0.3 - R[i][3] * 0.12) / 0.58)), sw = Math.sin(Math.PI * q);
      const ang = R[i][0] * TAU + q * 3, am = sw * (1 + R[i][1] * 3), it = items[i];
      const bob = fixed ? 0 : Math.sin(t * 0.8 + R[i][2] * TAU) * 0.08;
      const v = rot(a.x + (b.x - a.x) * q + Math.cos(ang) * am, a.y + (b.y - a.y) * q + Math.sin(ang) * am + bob, a.z + (b.z - a.z) * q + sw * (R[i][2] - 0.3) * 9);
      it.x = v[0]; it.y = v[1]; it.z = v[2]; it.s = (a.s + (b.s - a.s) * q) / 2;
      const ca = COLORS[a.c], cb = COLORS[b.c]; it.r = ca[0] + (cb[0] - ca[0]) * q; it.g = ca[1] + (cb[1] - ca[1]) * q; it.b = ca[2] + (cb[2] - ca[2]) * q;
    }
    items.sort((a, b) => a.z - b.z);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
    const normals = FACES.map((n) => rot(n[0], n[1], n[2]));
    for (const it of items) {
      const fade = clamp((it.z + 26) / 20) * (wide ? 1 : 0.42);
      if (fade <= 0.02) continue;
      for (let f = 0; f < 6; f++) {
        const n = normals[f];
        if (n[0] * -it.x + n[1] * -it.y + n[2] * (D - it.z) <= 0) continue; // 뒤를 본 면은 그리지 않는다
        const lit = 0.34 + 0.66 * Math.max(0, n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2]);
        ctx.fillStyle = `rgba(${Math.round(it.r * lit)},${Math.round(it.g * lit)},${Math.round(it.b * lit)},${fade.toFixed(2)})`;
        ctx.beginPath();
        for (let k = 0; k < 4; k++) {
          const c = CORNERS[f][k], o = rot(c[0] * it.s, c[1] * it.s, c[2] * it.s), z = it.z + o[2], m = (D / (D - z)) * u;
          const px = cx + (it.x + o[0]) * m, py = cy - (it.y + o[1]) * m;
          if (k) ctx.lineTo(px, py); else ctx.moveTo(px, py);
        }
        ctx.closePath(); ctx.fill();
      }
    }
    if (!fixed) raf = requestAnimationFrame(frame);
  }
  const kick = () => { if (!raf && canvas && !document.hidden) raf = requestAnimationFrame(frame); };
  const onMove = (e) => { aimX = e.clientX / window.innerWidth - 0.5; aimY = e.clientY / window.innerHeight - 0.5; };

  function start(node, stepFn) {
    onStep = stepFn || null; last = -1;
    if (canvas === node && raf) return;
    stop();
    canvas = node; ctx = node.getContext('2d');
    if (!ctx) return;
    if (!shapes) shapes = build();
    t0 = performance.now();
    window.addEventListener('pointermove', onMove, { passive: true });
    document.addEventListener('visibilitychange', kick);
    if (window.ResizeObserver) { ro = new ResizeObserver(kick); ro.observe(node); }
    kick();
  }
  function stop() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0; canvas = null; ctx = null;
    window.removeEventListener('pointermove', onMove);
    document.removeEventListener('visibilitychange', kick);
    if (ro) { ro.disconnect(); ro = null; }
  }
  return { start, stop };
})();
