// potion-art.js
// Grafika warsztatu w Forge: butelki z miksturami, szafka i ceglana sciana z podloga.
// Wszystko w pikselach 1:1 (na ekranie x3, jak kowadlo). Swiat jest 1-bitowy w kolorach motywu,
// kolor maja tylko mikstury. Ciecz w butelce zawsze trzyma poziom, takze gdy butelka jest przechylona.
//
// SKPotionArt.bottle(g, id, cx, cy, { angle, fill, t, corked, fg, bg })
// SKPotionArt.ghost(g, id, cx, cy, fg)      przerywany obrys (butelka jest w rece)
// SKPotionArt.aura(g, id, cx, cy, t, power) drobinki wokol butelki
// SKPotionArt.mouth(angle)                  wylot szyjki wzgledem srodka butelki
// SKPotionArt.cabinet(open, colors, fg, bg) -> canvas
// SKPotionArt.scene(canvas, w, h, opts)     cegly + podloga
// SKPotionArt.mini(id, fg)                  -> canvas (znaczek na klipie: sylwetka jak prawdziwa butelka)

(() => {
  const COLORS = window.SKPotions ? window.SKPotions.COLORS : {};
  const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
  const str = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;
  const B4 = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]].map((r) => r.map((v) => (v + 0.5) / 16));
  const hash = (x, y) => {
    let h = Math.imul(x + 101, 374761393) ^ Math.imul(y + 57, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };

  // ---------- butelki: polowa szerokosci wnetrza w kazdym wierszu ----------
  const CY = 14; // wiersz, wokol ktorego butelka sie obraca
  const rows = (h, fn) => Array.from({ length: h }, (_, y) => Math.round(fn(y)));
  const round = (y, cy, r, p = 2) => r * Math.pow(Math.max(0, 1 - Math.pow(Math.abs(y - cy) / r, p)), 1 / p);
  const SHAPES = {
    // okragla kolba z dluga szyjka
    blue: rows(27, (y) => (y < 1 ? 3 : y < 9 ? 2 : Math.max(2, round(y, 17.5, 10)))),
    // stozkowa kolba
    red: rows(26, (y) => (y < 1 ? 3 : y < 9 ? 2 : y === 25 ? 10 : 2 + (y - 8) * 0.55)),
    // pekaty slój z szeroka szyjka
    green: rows(26, (y) => (y < 1 ? 5 : y < 6 ? 3 : Math.max(3, round(y, 16, 10.2, 3)))),
    // smukla fiolka
    yellow: rows(28, (y) => (y < 1 ? 5 : y < 4 ? 3 : y === 4 ? 4 : y < 25 ? 5 : y === 25 ? 5 : y === 26 ? 4 : 2)),
    // ozdobny flakon na stopce
    purple: rows(28, (y) => (y < 1 ? 3 : y < 4 ? 2 : y < 7 ? 4 : y < 9 ? 2 : y < 23 ? Math.max(2, 9.6 * Math.sin(Math.PI * Math.pow((y - 8) / 15.5, 0.72))) : y === 23 ? 2 : y === 24 ? 4 : 6)),
  };
  const R = 21; // promien rysowania (butelka w dowolnym przechyle)

  function mask(id, angle) {
    const hw = SHAPES[id], n = R * 2 + 1;
    const c = Math.cos(angle), s = Math.sin(angle);
    const m = new Uint8Array(n * n); // 1 = wnetrze, 2 = korek
    const lx = new Float32Array(n * n), ly = new Float32Array(n * n);
    for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) {
      const i = (y + R) * n + x + R;
      // przechyl w lewo: szyjka idzie w lewo i w dol
      const u = x * c - y * s, v = x * s + y * c + CY;
      lx[i] = u; ly[i] = v;
      const row = Math.round(v);
      if (row >= 0 && row < hw.length && Math.abs(u) <= hw[row] + 0.3) m[i] = 1;
      else if (row < 0 && row >= -4 && Math.abs(u) <= (row < -2 ? 3 : 2) + 0.3) m[i] = 2;
    }
    return { m, lx, ly, n };
  }
  const maskCache = new Map();
  function cachedMask(id, angle) {
    const deg = Math.round((angle * 180) / Math.PI / 3) * 3; // co 3 stopnie: rowne piksele i bez liczenia od nowa
    const key = id + deg;
    if (!maskCache.has(key)) maskCache.set(key, mask(id, (deg * Math.PI) / 180));
    return maskCache.get(key);
  }

  function bottle(g, id, cx, cy, { angle = 0, fill = 0.8, t = 0, corked = true, fg = '#fff', bg = '#000' } = {}) {
    const { m, lx, ly, n } = cachedMask(id, angle);
    const col = hex(COLORS[id]), hw = SHAPES[id];
    const C = { main: str(col), lite: str(mix(col, [255, 255, 255], 0.55)), dark: str(mix(col, [0, 0, 0], 0.4)), glass: str(mix(hex6(bg), col, 0.16)) };
    cx = Math.round(cx); cy = Math.round(cy);
    // poziom cieczy: tyle pikseli od dolu, ile wynosi napelnienie (ta sama ilosc przy kazdym przechyle)
    const counts = new Int32Array(n);
    let total = 0;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (m[y * n + x] === 1) { counts[y]++; total++; }
    let need = total * Math.max(0, Math.min(1, fill)), level = n;
    while (level > 0 && need > counts[level - 1] * 0.5) { level--; need -= counts[level]; }
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const i = y * n + x, px = cx + x - R, py = cy + y - R;
      const v = m[i];
      if (v === 1) {
        const row = Math.max(0, Math.min(hw.length - 1, Math.round(ly[i])));
        const side = hw[row] ? lx[i] / hw[row] : 0;
        if (y < level) g.fillStyle = C.glass;
        else if (y === level) g.fillStyle = C.lite;
        else {
          const shade = side > 0.35 && (side > 0.78 || (px + py) % 2 === 0);
          // babelki ida do gory
          const bub = hash(px - cx, 7) < 0.3 && Math.floor((py - cy + t * (5 + 6 * hash(px - cx, 3)) + 60 * hash(px - cx, 5)) % 11) === 0;
          g.fillStyle = bub ? C.lite : shade ? C.dark : C.main;
        }
        // blik na szkle (lewa strona brzucha)
        const body = row > 8 && row < hw.length - 5;
        if (body && Math.round(lx[i]) === -Math.max(1, hw[row] - 2) && row % 7 !== 0) g.fillStyle = y >= level ? C.lite : str(mix(hex6(bg), [255, 255, 255], 0.4));
        g.fillRect(px, py, 1, 1);
      } else if (v === 2 && corked) {
        g.fillStyle = (px + py) % 2 ? fg : bg;
        g.fillRect(px, py, 1, 1);
      }
    }
    // obrys: piksele tuz obok wnetrza (zawsze 1 px, w kazdym przechyle)
    g.fillStyle = fg;
    const solid = (x, y) => x >= 0 && y >= 0 && x < n && y < n && (m[y * n + x] === 1 || (corked && m[y * n + x] === 2));
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      if (solid(x, y)) continue;
      if (!(solid(x - 1, y) || solid(x + 1, y) || solid(x, y - 1) || solid(x, y + 1))) continue;
      // otwarta butelka: wylot bez kreski
      const i = y * n + x;
      if (!corked && ly[i] < -0.4 && Math.abs(lx[i]) < hw[0] - 0.6) continue;
      g.fillRect(cx + x - R, cy + y - R, 1, 1);
    }
  }
  // kolor motywu (#rgb, #rrggbb, rgb()) -> [r, g, b]
  const probe = document.createElement('canvas').getContext('2d');
  function hex6(c) {
    probe.fillStyle = '#000';
    probe.fillStyle = c;
    const v = probe.fillStyle;
    return v[0] === '#' ? hex(v) : (v.match(/\d+/g) || [0, 0, 0]).slice(0, 3).map(Number);
  }

  function ghost(g, id, cx, cy, fg) {
    const { m, n } = cachedMask(id, 0);
    const solid = (x, y) => x >= 0 && y >= 0 && x < n && y < n && m[y * n + x] > 0;
    g.fillStyle = fg;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      if (solid(x, y) || !(solid(x - 1, y) || solid(x + 1, y) || solid(x, y - 1) || solid(x, y + 1))) continue;
      if (((x >> 1) + (y >> 1)) % 2 === 0) g.fillRect(Math.round(cx) + x - R, Math.round(cy) + y - R, 1, 1);
    }
  }

  const mouth = (angle) => ({ x: -Math.sin(angle) * (CY + 1), y: -Math.cos(angle) * (CY + 1) });

  // drobinki wokol butelki: kazdy kolor ma swoj ruch
  function aura(g, id, cx, cy, t, power = 1) {
    g.fillStyle = COLORS[id];
    const dot = (x, y) => g.fillRect(Math.round(cx + x), Math.round(cy + y), 1, 1);
    if (id === 'blue') {
      for (let i = 0; i < 5; i++) {
        const k = (t * 0.45 + i / 5) % 1;
        if (k > 0.9 * power) continue;
        const x = (i % 2 ? 1 : -1) * (6 + (i * 3) % 5) + Math.sin(t * 2 + i) * 1.2, y = -3 - k * 15;
        dot(x, y);
        if (i % 2 && k < 0.6) { dot(x + 1, y); dot(x, y + 1); dot(x + 1, y + 1); }
      }
    } else if (id === 'red') {
      for (let i = 0; i < 8; i++) {
        const k = (t * 0.9 + hash(i, 1)) % 1, a = Math.PI + (Math.PI * (i + 0.5)) / 8;
        const r = 7 + k * 8 * power;
        if (k > 0.75) continue;
        dot(Math.cos(a) * r, -5 + Math.sin(a) * r * 0.85);
        if (k < 0.35) dot(Math.cos(a) * (r - 1), -5 + Math.sin(a) * (r - 1) * 0.85);
      }
    } else if (id === 'green') {
      for (let j = 0; j < 2; j++) {
        const k = (t * 0.5 + j / 2) % 1, r = 5 + k * 7 * power;
        for (let a = -0.9; a <= 0.9; a += 0.16) if (k < 0.6 || Math.round(a * 6) % 2) for (const s of [-1, 1]) dot(s * (3 + Math.cos(a) * r), -8 + Math.sin(a) * r);
      }
    } else if (id === 'yellow') {
      for (let i = 0; i < 16; i++) {
        const a = t * 2.4 + (i / 16) * Math.PI * 1.5;
        const y = Math.sin(a) * 3;
        if (y < 0 && Math.abs(Math.cos(a)) < 0.65) continue; // za butelka
        dot(Math.cos(a) * 10, 2 + y + Math.cos(a) * 2);
      }
    } else if (id === 'purple') {
      for (const s of [-1, 1]) for (let i = 0; i < 6; i++) {
        const amp = (1 - Math.abs(i - 2.5) / 3.4) * 4 * power;
        const y = Math.sin(t * 5 + i * 2.1) * amp;
        for (let k = -Math.abs(y); k <= Math.abs(y); k++) dot(s * (6 + i), -8 + k);
        i++;
      }
    }
  }

  // ---------- szafka (30x38) ----------
  const CAB = { w: 30, h: 38 };
  function cabinet(open, fg, bg, litAll = true) {
    const c = document.createElement('canvas');
    c.width = CAB.w; c.height = CAB.h;
    const g = c.getContext('2d');
    const F = hex6(fg), B = hex6(bg);
    const grey = str(mix(B, F, 0.5)), dim = str(mix(B, F, 0.22));
    const r = (x, y, w, h, col) => { g.fillStyle = col; g.fillRect(x, y, w, h); };
    const box = (x, y, w, h, fill) => { r(x, y, w, h, fg); r(x + 1, y + 1, w - 2, h - 2, fill); };
    const vial = (x, y, id) => {
      r(x + 1, y, 1, 1, fg);
      r(x + 1, y + 1, 1, 1, grey);
      r(x, y + 2, 3, 3, COLORS[id]);
      r(x, y + 2, 1, 1, fg);
    };
    // korona i korpus
    r(1, 1, 28, 1, fg); r(0, 2, 30, 1, fg); r(1, 3, 28, 1, grey);
    box(2, 4, 26, 31, bg);
    for (let y = 5; y < 34; y++) if (y % 2) r(26, y, 1, 1, dim); // cien z boku
    // gorna polka: zawsze otwarta
    box(4, 6, 22, 12, dim);
    r(5, 7, 20, 10, bg);
    vial(7, 11, 'blue'); vial(13, 11, 'red'); vial(19, 11, 'green');
    r(5, 16, 20, 1, grey);
    if (open) {
      // wnetrze dolu i dwa skrzydla drzwi na boki
      box(4, 19, 22, 14, bg);
      vial(9, 26, 'yellow'); vial(17, 26, 'purple');
      r(5, 31, 20, 1, grey);
      box(0, 18, 5, 16, bg); r(3, 25, 1, 2, fg); r(1, 20, 2, 12, dim);
      box(25, 18, 5, 16, bg); r(26, 25, 1, 2, fg); r(27, 20, 2, 12, dim);
    } else {
      box(4, 19, 12, 14, bg); box(15, 19, 11, 14, bg);
      for (const x of [6, 17]) { // plyciny drzwi
        const w = x === 6 ? 7 : 7;
        for (let i = 0; i < w; i++) for (let y = 21; y < 31; y++) if (i === 0 || i === w - 1 || y === 21 || y === 30) r(x + i, y, 1, 1, dim);
      }
      r(13, 25, 1, 2, fg); r(17, 25, 1, 2, fg);
    }
    // nozki
    r(3, 35, 4, 2, fg); r(23, 35, 4, 2, fg);
    return c;
  }

  // ---------- znaczek na klipie (9x10): kazdy kolor ma swoja sylwetke, zeby dalo sie je odroznic bez koloru ----------
  const MINI = {
    blue: ['...###...', '...#.#...', '...#.#...', '..#...#..', '.#.....#.', '#ooooooo#', '#ooooooo#', '#ooooooo#', '.#ooooo#.', '..#####..'],
    red: ['...###...', '...#.#...', '...#.#...', '...#.#...', '..#...#..', '..#ooo#..', '.#ooooo#.', '.#ooooo#.', '#ooooooo#', '#########'],
    green: ['.#######.', '..#...#..', '.#######.', '#.......#', '#ooooooo#', '#ooooooo#', '#ooooooo#', '#ooooooo#', '#ooooooo#', '.#######.'],
    yellow: ['..#####..', '...#.#...', '..#...#..', '..#ooo#..', '..#ooo#..', '..#ooo#..', '..#ooo#..', '..#ooo#..', '..#ooo#..', '...###...'],
    purple: ['...###...', '...#.#...', '..#...#..', '.#.....#.', '#ooooooo#', '.#ooooo#.', '..#ooo#..', '...#o#...', '..#####..', '.#######.'],
  };
  function mini(id, fg) {
    const c = document.createElement('canvas');
    c.width = 9; c.height = 10;
    const g = c.getContext('2d');
    MINI[id].forEach((row, y) => [...row].forEach((ch, x) => {
      if (ch === '.') return;
      g.fillStyle = ch === '#' ? fg : COLORS[id];
      g.fillRect(x, y, 1, 1);
    }));
    return c;
  }

  // wlasna mieszanka (14x36): kolba z warstwami w takich proporcjach, w jakich sa mikstury
  const BREW = [2, 2, 2, 2, 2, 2, 3, 4, 5, 6, 6, 6, 6, 6, 6, 5, 4]; // pol szerokosci wiersza, od szyjki do dna
  function brew(g, mix, fg) {
    const top = 35 - BREW.length, cx = 7;
    g.clearRect(0, 0, 14, 36);
    g.fillStyle = fg;
    g.fillRect(cx - 3, top - 1, 6, 1);
    const sum = mix.reduce((m, p) => m + p.mix, 0) || 1;
    const fill = BREW.length - 6; // plyn siega do ramion kolby
    BREW.forEach((r, i) => {
      const y = top + i, last = i === BREW.length - 1;
      if (i >= BREW.length - fill && !last) {
        const h = (BREW.length - 1 - i) / (fill - 1); // 0 = dno
        let acc = 0, id = mix[mix.length - 1].id;
        for (const p of mix) { acc += p.mix / sum; if (h < acc) { id = p.id; break; } }
        g.fillStyle = COLORS[id];
        g.fillRect(cx - r + 1, y, r * 2 - 2, 1);
        g.fillStyle = 'rgba(255,255,255,.45)';
        if (r > 4) g.fillRect(cx - r + 2, y, 1, 1);
      }
      g.fillStyle = fg;
      if (last) return g.fillRect(cx - r, y, r * 2, 1);
      const next = BREW[i + 1], w = Math.max(1, Math.abs(next - r));
      g.fillRect(cx - r, y, w, 1);
      g.fillRect(cx + r - w, y, w, 1);
    });
  }

  // ---------- warsztat: ceglana sciana i kamienna podloga ----------
  // Tylko przygaszone szarosci motywu - narzedzia (1-bit) maja zostac na pierwszym planie.
  const FLOOR = 11; // wysokosc podlogi
  function scene(canvas, w, h, { fg, bg, shadows = [] }) {
    canvas.width = w; canvas.height = h;
    const g = canvas.getContext('2d');
    const F = hex6(fg), B = hex6(bg);
    const light = (F[0] + F[1] + F[2]) < (B[0] + B[1] + B[2]); // jasny motyw (Paper): cegly troche slabsze
    const k = light ? 0.5 : 0.55; // sciana i podloga ledwo widoczne, na pierwszym planie narzedzia
    const tone = (t) => str(mix(B, F, t * k));
    g.fillStyle = bg;
    g.fillRect(0, 0, w, h);
    const base = h - FLOOR; // pierwszy wiersz podlogi
    const BW = 13, BH = 6;
    // sciana: rzedy cegiel od podlogi w gore, u gory rozplywa sie w tlo (dithering)
    for (let row = 0; row * BH < base + BH; row++) {
      const y0 = base - 2 - (row + 1) * BH;
      const off = row % 2 ? 0 : -Math.floor(BW / 2);
      for (let i = -1; i * BW + off < w; i++) {
        const x0 = i * BW + off, rnd = hash(i + 40, row);
        const body = 0.075 + Math.floor(rnd * 3) * 0.028; // trzy odcienie cegiel
        const gone = hash(i + 9, row + 77) > 0.93; // gdzieniegdzie brak cegly
        for (let y = y0; y < y0 + BH; y++) {
          if (y < 0 || y >= base) continue;
          const keep = 1.5 - ((base - y) / base) * 1.35;
          for (let x = Math.max(0, x0); x < Math.min(w, x0 + BW); x++) {
            if (B4[y & 3][x & 3] > keep) continue;
            const dx = x - x0, dy = y - y0;
            if (dy === BH - 1 || dx === BW - 1 || gone) continue; // fuga = tlo
            let t = body;
            if (dy === 0) t += 0.075; // swiatlo z gory
            else if (dx === 0) t += 0.035;
            else if (dy === BH - 2) t -= 0.03;
            g.fillStyle = tone(t);
            g.fillRect(x, y, 1, 1);
          }
        }
      }
    }
    // cokol
    g.fillStyle = tone(0.34); g.fillRect(0, base - 2, w, 1);
    // podloga: duze kamienne plyty w perspektywie (fugi rozchodza sie od srodka)
    const cx = w / 2;
    const bands = [[0, 3], [3, FLOOR]];
    bands.forEach(([y0, y1], b) => {
      for (let y = y0; y < y1; y++) {
        const size = 30 * (0.92 + (y / FLOOR) * 0.16), below = 30 * (0.92 + ((y + 1) / FLOOR) * 0.16);
        for (let x = 0; x < w; x++) {
          const shift = b % 2 ? 0.5 : 0;
          const cell = Math.floor((x - cx) / size + shift);
          const joint = Math.floor((x - 1 - cx) / size + shift) !== cell || Math.floor((x - cx) / below + shift) !== cell || (b === 0 && y === y1 - 1);
          let t = 0.17 + Math.floor(hash(cell + 300, b + 11) * 3) * 0.025 + (y === y0 ? 0.07 : 0);
          if (joint) t = 0.03;
          for (const s of shadows) { // cien pod kowadlem i szafka
            const d = Math.hypot((x - s.x) / s.r, (y - s.y) / 4.2);
            if (d < 1 && B4[y & 3][x & 3] > d * 0.9) t = 0.03;
          }
          g.fillStyle = tone(t);
          g.fillRect(x, base + y, 1, 1);
        }
      }
    });
  }

  window.SKPotionArt = { bottle, ghost, aura, mouth, cabinet, scene, mini, brew, CAB, R, CY, mixColor: (a, b, t) => str(mix(hex6(a), hex6(b), t)), rgb: hex6 };
})();
