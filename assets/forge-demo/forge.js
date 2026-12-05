// forge.js
// Kuznia: skladanie wlasnego dzwieku z kilku sampli.
// Po prawej lista SAMPLES (drzewko + Local), po lewej 4 sciezki z klipami.
// Klip: przesuwanie (czas + sciezka), przyciecie brzegow, fade'y za gorne rogi,
// glosnosc kolkiem myszy. Przeciagniecie po linijce = zakres (odsluch i zapis tylko z niego).
// FORGE!: mlotek uderza w kowadlo, klipy sklejaja sie w jeden dzwiek (zapis robi main.js).
//
// SKForge.create(container, deps) -> { show, hide, refreshPalette, onKey, refreshSources, clipCount }
// deps: {
//   sources()          -> [{ name, sub, group, path }]  (tylko pelne .wav)
//   categories()       -> [{ id, label, leaves: [{ id, label }] }]
//   save(req)          -> Promise<{ ok, error?, sound?, seconds? }>
//   onSaved(res)       po udanym zapisie (dodanie do drzewka, toast)
//   toast(text, isError, action?)
//   sinkId()           -> id wyjscia audio ('' = domyslne)
//   onChange()         zmiana liczby klipow (naglowek)
//   brand              element logo w pasku bocznym (kowadlo z dymem na czas Forge)
//   audioUrl(path)     -> adres pliku do fetch (domyslnie skaudio://; demo na stronie: zwykly URL)
//   noVoice            true = bez zakladki VOICE (demo na stronie)
// }

(() => {
  const LANES = 4;
  const EDGE = 8; // px: strefa przyciecia na brzegu klipu
  const CORNER = 12; // px: strefa fade'u w gornym rogu
  const MIN_LEN = 0.02; // s
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const css = (name) => getComputedStyle(document.body).getPropertyValue(name).trim();
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const dbToLin = (db) => Math.pow(10, db / 20);
  const fmt = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}`;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // kolor CSS -> [r, g, b]
  const rgbCanvas = document.createElement('canvas').getContext('2d');
  function rgb(color) {
    rgbCanvas.fillStyle = '#000';
    rgbCanvas.fillStyle = color;
    const hex = rgbCanvas.fillStyle;
    if (hex[0] === '#') return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const m = hex.match(/\d+/g);
    return m ? m.slice(0, 3).map(Number) : [255, 255, 255];
  }

  // Bayer 8x8 (0..1) do ditheringu
  const BAYER = (() => {
    let m = [[0]];
    for (let n = 1; n < 8; n *= 2) {
      const next = [];
      for (let y = 0; y < n * 2; y++) {
        next.push([]);
        for (let x = 0; x < n * 2; x++) {
          const q = (y < n ? 0 : 2) + (x < n ? 0 : 1);
          next[y].push(4 * m[y % n][x % n] + [0, 2, 3, 1][q]);
        }
      }
      m = next;
    }
    return m.map((row) => row.map((v) => (v + 0.5) / 64));
  })();

  // Rysunek w odcieniach szarosci -> 1 bit w kolorach motywu:
  // jasne = tekst, ciemne = tlo, dokladnie 128 = szachownica (polcien), przezroczyste zostaje.
  function oneBit(w, h, draw, fg, bg) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    g.lineJoin = 'round';
    g.lineCap = 'round';
    draw(g);
    const img = g.getImageData(0, 0, w, h), d = img.data;
    const F = rgb(fg), B = rgb(bg);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (d[i + 3] < 110) { d[i + 3] = 0; continue; }
      const v = d[i];
      const on = Math.abs(v - 128) <= 3 ? (x + y) % 2 === 0 : v >= 107;
      const col = on ? F : B;
      d[i] = col[0]; d[i + 1] = col[1]; d[i + 2] = col[2]; d[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  // siatka znakow -> canvas ('#' tekst, 'o' tlo, '+' szachownica)
  function gridSprite(rows, fg, bg) {
    const c = document.createElement('canvas');
    c.width = Math.max(...rows.map((r) => r.length));
    c.height = rows.length;
    const g = c.getContext('2d');
    rows.forEach((row, y) => [...row].forEach((ch, x) => {
      if (ch === '#') g.fillStyle = fg;
      else if (ch === 'o') g.fillStyle = bg;
      else if (ch === '+') g.fillStyle = (x + y) % 2 ? bg : fg;
      else return;
      g.fillRect(x, y, 1, 1);
    }));
    return c;
  }

  function paintInto(canvas, src) {
    canvas.width = src.width;
    canvas.height = src.height;
    canvas.getContext('2d').drawImage(src, 0, 0);
  }

  // ---------- kowadlo ----------
  // 84x40 px (x3 na ekranie). Gorna plyta (30..82, 2..18) to ramka na napis FORGE!
  const AW = 84, AH = 40;
  const FACE = { x: 30, y: 2, w: 52, h: 16 };
  function drawAnvil(g, hot) {
    const W = '#fff', B = '#000', M = 'rgb(128,128,128)';
    const shape = (path, fill) => {
      g.beginPath(); path();
      g.fillStyle = fill; g.fill();
      g.strokeStyle = W; g.lineWidth = 1; g.stroke();
    };
    // rog: dlugi, zwezajacy sie w lewo
    shape(() => {
      g.moveTo(30.5, 4.5);
      g.lineTo(4.5, 7.5);
      g.quadraticCurveTo(1.5, 8.5, 4.5, 9.5);
      g.quadraticCurveTo(20, 11, 30.5, 17.5);
    }, B);
    // polcien pod rogiem
    g.beginPath();
    g.moveTo(9, 10.5); g.quadraticCurveTo(21, 12, 29.5, 16.5); g.lineTo(29.5, 13); g.quadraticCurveTo(20, 10, 9, 9.8);
    g.fillStyle = M; g.fill();
    // gorna plyta (ramka na napis)
    g.fillStyle = hot ? W : B;
    g.fillRect(FACE.x, FACE.y, FACE.w, FACE.h);
    g.strokeStyle = W; g.lineWidth = 1;
    g.strokeRect(FACE.x + 0.5, FACE.y + 0.5, FACE.w - 1, FACE.h - 1);
    // talia i podstawa ze stopkami
    shape(() => {
      const pts = [[36, 18], [76, 18], [76, 20], [68, 23], [68, 28], [76, 31], [78, 31], [78, 38], [34, 38], [34, 31], [36, 31], [44, 28], [44, 23], [36, 20]];
      pts.forEach(([x, y], i) => (i ? g.lineTo(x + 0.5, y + 0.5) : g.moveTo(x + 0.5, y + 0.5)));
      g.closePath();
    }, B);
    g.fillStyle = M;
    g.fillRect(40, 34, 33, 3); // polcien na podstawie
    g.fillRect(64, 23, 3, 5); // cien talii
    g.fillRect(36, 19, 40, 1); // cien pod plyta
  }

  // ---------- mlotek (30x30, os obrotu na koncu trzonka) ----------
  function drawHammer(g) {
    const W = '#fff', B = '#000', M = 'rgb(128,128,128)';
    g.beginPath(); g.moveTo(10, 9); g.lineTo(26, 25);
    g.strokeStyle = W; g.lineWidth = 5; g.stroke();
    g.strokeStyle = B; g.lineWidth = 2.6; g.stroke();
    g.fillStyle = B; g.fillRect(1, 2, 16, 8);
    g.strokeStyle = W; g.lineWidth = 1; g.strokeRect(1.5, 2.5, 15, 7);
    g.fillStyle = M; g.fillRect(3, 7, 12, 2);
    g.fillStyle = W; g.fillRect(3, 4, 4, 1);
  }

  // ---------- smietnik (30x40, wieko otwiera sie, gdy niesiesz nad nim klip) ----------
  const TW = 30, TH = 40;
  function drawTrash(g, open) {
    const W = '#fff', B = '#000', M = 'rgb(128,128,128)';
    const shape = (path, fill) => {
      g.beginPath(); path();
      g.fillStyle = fill; g.fill();
      g.strokeStyle = W; g.lineWidth = 1; g.stroke();
    };
    // kubel: lekko zwezajacy sie ku dolowi
    shape(() => {
      g.moveTo(5.5, 16.5); g.lineTo(24.5, 16.5); g.lineTo(22.5, 38.5); g.lineTo(7.5, 38.5); g.closePath();
    }, B);
    g.fillStyle = M;
    for (const x of [11, 15, 19]) g.fillRect(x, 19, 1, 17); // przetloczenia
    g.fillRect(8, 37, 14, 1);
    // wieko z raczka (otwarte = odchylone na zawiasie po lewej)
    g.save();
    if (open) {
      g.translate(4, 15);
      g.rotate(-0.6);
      g.translate(-4, -15);
    }
    shape(() => g.rect(3.5, 12.5, 23, 3), B);
    shape(() => g.rect(11.5, 9.5, 7, 3), B);
    g.restore();
  }

  // ---------- noz (40x14, ostrze w lewo) ----------
  const KW = 40, KH = 14;
  function drawKnife(g) {
    const W = '#fff', B = '#000', M = 'rgb(128,128,128)';
    const shape = (path, fill) => {
      g.beginPath(); path();
      g.fillStyle = fill; g.fill();
      g.strokeStyle = W; g.lineWidth = 1; g.stroke();
    };
    // ostrze: prosty grzbiet u gory, ostrze zakrzywione do szpica
    shape(() => {
      g.moveTo(24.5, 3.5); g.lineTo(4.5, 3.5); g.lineTo(1.5, 4.5);
      g.quadraticCurveTo(9, 10.5, 24.5, 10.5); g.closePath();
    }, B);
    g.fillStyle = M;
    g.fillRect(9, 8, 14, 1); // szlif krawedzi
    g.fillStyle = W;
    g.fillRect(6, 5, 10, 1); // blysk
    // jelec i rekojesc z nitami
    shape(() => g.rect(24.5, 2.5, 2, 10), B);
    shape(() => g.rect(26.5, 4.5, 12, 6), B);
    g.fillStyle = M;
    g.fillRect(28, 6, 9, 3);
    g.fillStyle = W;
    g.fillRect(30, 7, 1, 1);
    g.fillRect(35, 7, 1, 1);
  }

  // ---------- swieczka ----------
  const CANDLE = [
    '..#####..',
    '..#ooo#..',
    '..#o+o#..',
    '..#ooo#..',
    '..#o+o#..',
    '..#ooo#..',
    '.#######.',
    '#ooooooo#',
    '.#######.',
  ];
  const FLAMES = [
    ['....#....', '...###...', '...#o#...', '..##o##..', '...###...', '....#....'],
    ['...#.....', '...##....', '..##o#...', '..#oo#...', '...###...', '....#....'],
    ['.....#...', '....##...', '...#o##..', '...#oo#..', '...###...', '....#....'],
  ];

  // ---------- ozdobny naroznik ramki (12x12, obracany w CSS) ----------
  const CORNER_ART = [
    '############',
    '#...........',
    '#.#########.',
    '#.#.........',
    '#.#.#.#.....',
    '#.#..#.#....',
    '#.#.#.#.....',
    '#.#..#......',
    '#.#.........',
    '#.#.........',
    '#...........',
    '#...........',
  ];

  // ---------- dym i iskry (dithering) ----------
  function makeSmoke(canvas, w, h, source) {
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext('2d');
    const img = g.createImageData(w, h);
    let puffs = [], sparks = [];
    return {
      puff(n, power = 1) {
        for (let i = 0; i < n; i++) {
          puffs.push({
            x: source.x + (Math.random() - 0.5) * source.spread,
            y: source.y - Math.random() * 2,
            r: (1.5 + Math.random() * 2) * power,
            vx: (Math.random() - 0.5) * 4 * power,
            vy: -(5 + Math.random() * 7) * power,
            life: 0.6 + Math.random() * 0.4,
          });
        }
      },
      spark(n, power = 1) {
        for (let i = 0; i < n; i++) {
          const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.4;
          const v = (18 + Math.random() * 30) * power;
          sparks.push({ x: source.x + (Math.random() - 0.5) * source.spread, y: source.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0.5 + Math.random() * 0.7 });
        }
      },
      step(dt, fg) {
        if (Math.random() < source.idle * dt) this.puff(1);
        if (Math.random() < source.idleSparks * dt) this.spark(1, 0.6);
        for (const p of puffs) {
          p.x += p.vx * dt; p.y += p.vy * dt; p.r += dt * 2.6; p.life -= dt * 0.45;
          p.vx += (Math.random() - 0.5) * dt * 6;
        }
        puffs = puffs.filter((p) => p.life > 0 && p.y + p.r > 0);
        for (const s of sparks) {
          s.x += s.vx * dt; s.y += s.vy * dt; s.vy += 40 * dt; s.life -= dt;
        }
        sparks = sparks.filter((s) => s.life > 0 && s.y < h && s.x >= 0 && s.x < w);

        const d = img.data;
        d.fill(0);
        const [r, gg, b] = rgb(fg);
        const set = (x, y) => {
          const i = (y * w + x) * 4;
          d[i] = r; d[i + 1] = gg; d[i + 2] = b; d[i + 3] = 255;
        };
        for (const p of puffs) {
          const x0 = Math.max(0, Math.floor(p.x - p.r)), x1 = Math.min(w - 1, Math.ceil(p.x + p.r));
          const y0 = Math.max(0, Math.floor(p.y - p.r)), y1 = Math.min(h - 1, Math.ceil(p.y + p.r));
          for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
            const dist = Math.hypot(x - p.x, y - p.y) / p.r;
            if (dist > 1) continue;
            const dens = (1 - dist) * p.life * 0.75;
            if (BAYER[y & 7][x & 7] < dens) set(x, y);
          }
        }
        for (const s of sparks) {
          set(Math.round(s.x), Math.round(s.y));
          if (s.life > 0.4) {
            const tx = Math.round(s.x - s.vx * 0.02), ty = Math.round(s.y - s.vy * 0.02);
            if (tx >= 0 && tx < w && ty >= 0 && ty < h) set(tx, ty);
          }
        }
        g.putImageData(img, 0, 0);
      },
    };
  }

  function create(container, deps) {
    // ---------- stan ----------
    let clips = []; // { id, src: {path,name}, buf, start, end, at, lane, gain, fadeIn, fadeOut, node... }
    let nextId = 1;
    let selected = null;
    let viewDur = 3; // ile sekund miesci sie na szerokosc sciezek
    let playhead = 0;
    let range = null; // { a, b } zaznaczony zakres na linijce (sekundy)
    let undoClips = null; // ulozenie sprzed ostatniego FORGE! (Ctrl+Z)
    let forging = false;
    const buffers = new Map(); // path -> Promise<AudioBuffer>
    let ctx = null;
    let playing = null; // { nodes, t0, from, end }
    let raf = 0;
    let audition = null;
    let visible = false;
    let fg = '#fff', bg = '#000';

    // ---------- DOM ----------
    const root = el('div', 'forge');
    for (const pos of ['tl', 'tr', 'bl', 'br']) {
      const c = el('canvas', `forge-corner ${pos}`);
      root.append(c);
    }
    const main = el('div', 'forge-main');
    const bar = el('div', 'forge-bar');
    const playBtn = el('button', 'icon-btn forge-play');
    playBtn.dataset.icon = 'play';
    playBtn.title = 'Play / stop the mix (Space)';
    const timeEl = el('span', 'forge-time', '0:00.00');
    const hint = el('span', 'forge-hint');
    const barCandle = el('div', 'forge-candle');
    const clearBtn = el('button', 'forge-clear', 'Clear');
    clearBtn.title = 'Remove all clips';
    // AUTO SNAP: zaznaczony zakres sam sie zaciska na dzwieku (cisza na brzegach odpada)
    let autoSnap = true;
    const snapBtn = el('button', 'forge-clear forge-snap on', 'AUTO SNAP');
    snapBtn.title = 'Auto snap: a selected range shrinks to the sound inside it, cutting off silence at both ends';
    snapBtn.setAttribute('aria-pressed', 'true');
    snapBtn.addEventListener('click', () => {
      autoSnap = !autoSnap;
      snapBtn.classList.toggle('on', autoSnap);
      snapBtn.setAttribute('aria-pressed', String(autoSnap));
    });
    bar.append(playBtn, timeEl, hint, snapBtn, clearBtn);

    const ruler = el('canvas', 'forge-ruler');
    ruler.title = 'Click = move the playhead · drag = select a range · double-click = clear the range';
    const lanesEl = el('div', 'forge-lanes');
    const laneEls = [];
    for (let i = 0; i < LANES; i++) {
      const lane = el('div', 'forge-lane');
      lane.dataset.lane = i;
      laneEls.push(lane);
      lanesEl.append(lane);
    }
    const rangeEl = el('div', 'forge-range');
    rangeEl.hidden = true;
    const head = el('div', 'forge-playhead');
    const empty = el('div', 'forge-empty');
    empty.append(el('span', null, 'Drop samples here'));
    const laneCandle = el('div', 'forge-candle lane-candle');
    lanesEl.append(rangeEl, head, empty);

    const foot = el('div', 'forge-foot');
    const smokeCanvas = el('canvas', 'forge-smoke');
    const anvilBtn = el('button', 'forge-anvil');
    anvilBtn.title = 'Forge the clips into one sound and add it to the garden';
    const anvilCanvas = el('canvas', 'forge-anvil-art');
    const anvilText = el('span', 'forge-anvil-text', 'FORGE!');
    const hammer = el('canvas', 'forge-hammer');
    anvilBtn.append(anvilCanvas, anvilText, hammer);
    // po lewej smietnik (upusc klip = wyrzuc), po prawej noz (klik / S = podnies, klik w klip = tnij)
    const trashEl = el('div', 'forge-trash');
    trashEl.title = 'Drag a clip here to throw it away';
    const trashCanvas = el('canvas', 'forge-trash-art');
    trashEl.append(trashCanvas, el('span', 'forge-tool-label', 'TRASH'));
    const knifeBtn = el('button', 'forge-knife');
    knifeBtn.title = 'Pick up the knife (S), then click a clip where you want to cut it';
    const knifeCanvas = el('canvas', 'forge-knife-art');
    knifeBtn.append(knifeCanvas, el('span', 'forge-tool-key', 'S'));
    const cutLine = el('div', 'forge-cutline');
    cutLine.hidden = true;
    lanesEl.append(cutLine);
    foot.append(trashEl, smokeCanvas, anvilBtn, knifeBtn);
    main.append(bar, ruler, lanesEl, foot);

    const side = el('aside', 'forge-side');
    const sideTabs = el('div', 'forge-side-tabs');
    const tabSamples = el('button', 'forge-side-tab on', 'SAMPLES');
    const tabVoice = el('button', 'forge-side-tab', 'VOICE');
    tabVoice.title = 'Make a robot voice from text';
    sideTabs.append(tabSamples, tabVoice);
    const samplesPane = el('div', 'forge-pane');
    const search = el('input', 'px-input forge-search');
    search.type = 'text';
    search.placeholder = 'Search...';
    search.spellcheck = false;
    const list = el('ul', 'forge-list');
    samplesPane.append(search, list);
    const voicePane = el('div', 'forge-pane forge-voice');
    voicePane.hidden = true;
    side.append(sideTabs, samplesPane, voicePane);
    if (deps.noVoice) tabVoice.hidden = true; // demo na stronie: bez generatora glosu
    for (const [btn, pane] of [[tabSamples, samplesPane], [tabVoice, voicePane]]) {
      btn.addEventListener('click', () => {
        tabSamples.classList.toggle('on', btn === tabSamples);
        tabVoice.classList.toggle('on', btn === tabVoice);
        samplesPane.hidden = pane !== samplesPane;
        voicePane.hidden = pane !== voicePane;
      });
    }

    const fx = el('div', 'forge-fx'); // warstwa na animacje sklejania
    root.append(main, side, fx);
    container.append(root);

    // logo w pasku bocznym: kowadlo z dymem (tylko na Forge)
    let brandSmoke = null;
    const brandWrap = el('div', 'forge-brand');
    const brandSmokeCanvas = el('canvas', 'forge-brand-smoke');
    const brandAnvil = el('canvas', 'forge-brand-anvil');
    brandWrap.append(brandSmokeCanvas, brandAnvil);
    // logo zostaje zamkiem Sample Kingdom (kowadla w pasku bocznym nie dokladamy)

    const smoke = makeSmoke(smokeCanvas, 84, 46, { x: 56, y: 45, spread: 30, idle: 2.2, idleSparks: 0.9 });
    brandSmoke = makeSmoke(brandSmokeCanvas, 30, 20, { x: 17, y: 19, spread: 8, idle: 2.5, idleSparks: 0.6 });

    // ---------- audio ----------
    function audioCtx() {
      if (!ctx) {
        ctx = new AudioContext();
        applySink();
      }
      if (ctx.state === 'suspended') ctx.resume();
      return ctx;
    }
    function applySink() {
      if (!ctx || !ctx.setSinkId || !deps.sinkId) return;
      ctx.setSinkId(deps.sinkId() || '').catch(() => {});
    }
    function loadBuffer(path) {
      if (!buffers.has(path)) {
        const p = fetch(deps.audioUrl ? deps.audioUrl(path) : 'skaudio://file/?path=' + encodeURIComponent(path))
          .then((r) => r.arrayBuffer())
          .then((ab) => audioCtx().decodeAudioData(ab));
        p.catch(() => buffers.delete(path));
        buffers.set(path, p);
      }
      return buffers.get(path);
    }

    // obwiednia klipu w chwili t (sekundy na osi)
    function envAt(c, t) {
      const len = c.end - c.start, x = t - c.at;
      if (x < 0 || x > len) return 0;
      let g = 1;
      if (c.fadeIn > 0 && x < c.fadeIn) g = Math.min(g, x / c.fadeIn);
      if (c.fadeOut > 0 && x > len - c.fadeOut) g = Math.min(g, (len - x) / c.fadeOut);
      return g * dbToLin(c.gain);
    }

    // pierwsza i ostatnia "slyszalna" chwila miksu w [a, b] (prog -50 dBFS, z glosnoscia i fade'ami klipow)
    const SNAP_THRESHOLD = Math.pow(10, -50 / 20);
    function snapToSound(a, b) {
      let first = Infinity, last = -Infinity;
      for (const c of clips) {
        const len = c.end - c.start;
        const t0 = Math.max(a, c.at), t1 = Math.min(b, c.at + len);
        if (t1 <= t0) continue;
        const sr = c.buf.sampleRate;
        const chans = [];
        for (let ch = 0; ch < c.buf.numberOfChannels; ch++) chans.push(c.buf.getChannelData(ch));
        const i0 = Math.floor((c.start + t0 - c.at) * sr), i1 = Math.min(chans[0].length, Math.ceil((c.start + t1 - c.at) * sr));
        const loud = (i) => {
          let v = 0;
          for (const d of chans) v = Math.max(v, Math.abs(d[i]));
          return v * envAt(c, c.at + i / sr - c.start) >= SNAP_THRESHOLD;
        };
        let i = i0;
        while (i < i1 && !loud(i)) i++;
        if (i >= i1) continue;
        first = Math.min(first, c.at + i / sr - c.start);
        let j = i1 - 1;
        while (j > i && !loud(j)) j--;
        last = Math.max(last, c.at + (j + 1) / sr - c.start);
      }
      if (!(last > first)) return null;
      const r = { a: Math.max(a, first), b: Math.min(b, last) };
      return r.b - r.a >= 0.01 ? r : null;
    }

    function contentEnd() {
      return clips.reduce((m, c) => Math.max(m, c.at + c.end - c.start), 0);
    }

    function play() {
      if (!clips.length) return deps.toast('Drop some samples on the lanes first.');
      stopAudition();
      const ac = audioCtx();
      const lo = range ? range.a : 0;
      const end = range ? range.b : contentEnd();
      const from = playhead < lo || playhead >= end - 0.01 ? lo : playhead;
      const t0 = ac.currentTime + 0.05;
      const nodes = [];
      for (const c of clips) {
        const len = c.end - c.start;
        if (c.at + len <= from || c.at >= end) continue;
        const skip = Math.max(0, from - c.at); // ile klipu juz minelo
        const when = t0 + Math.max(0, c.at - from);
        const src = ac.createBufferSource();
        src.buffer = c.buf;
        const gn = ac.createGain();
        const startT = c.at + skip;
        gn.gain.setValueAtTime(envAt(c, startT), when);
        const pts = [c.at + c.fadeIn, c.at + len - c.fadeOut, c.at + len].filter((t) => t > startT).sort((a, b) => a - b);
        for (const t of pts) gn.gain.linearRampToValueAtTime(envAt(c, Math.min(t, c.at + len - 1e-6)), when + (t - startT));
        src.connect(gn).connect(ac.destination);
        src.start(when, c.start + skip, len - skip);
        src.stop(t0 + (end - from)); // koniec zakresu ucina
        nodes.push(src);
      }
      playing = { nodes, t0, from, end };
      setPlayUI(true);
      tick();
    }
    function stop(resetHead = false) {
      if (playing) {
        for (const n of playing.nodes) try { n.stop(); } catch {}
        playing = null;
      }
      cancelAnimationFrame(raf);
      if (resetHead) playhead = range ? range.a : 0;
      setPlayUI(false);
      drawHead();
    }
    function togglePlay() {
      if (playing) stop();
      else play();
    }
    function tick() {
      if (!playing) return;
      const t = playing.from + Math.max(0, ctx.currentTime - playing.t0);
      playhead = Math.min(t, playing.end);
      drawHead();
      if (t >= playing.end + 0.05) {
        playing = null;
        setPlayUI(false);
        return;
      }
      raf = requestAnimationFrame(tick);
    }
    function setPlayUI(on) {
      playBtn.dataset.icon = on ? 'stop' : 'play';
      if (window.applyPixelIcons) window.applyPixelIcons(bar);
      playBtn.classList.toggle('playing', on);
    }

    function playBuffer(buf) {
      const ac = audioCtx();
      const node = ac.createBufferSource();
      node.buffer = buf;
      node.connect(ac.destination);
      node.start();
      return node;
    }

    // odsluch pojedynczego sampla z listy
    function stopAudition() {
      if (audition) {
        try { audition.node.stop(); } catch {}
        if (audition.li) audition.li.classList.remove('playing');
        audition = null;
      }
    }
    async function auditionSource(src, li) {
      const same = audition && audition.path === src.path;
      stopAudition();
      if (same) return;
      if (playing) stop();
      try {
        const node = playBuffer(await loadBuffer(src.path));
        audition = { node, li, path: src.path };
        li.classList.add('playing');
        node.onended = () => {
          if (audition && audition.node === node) stopAudition();
        };
      } catch {
        deps.toast("Can't play this file.", true);
      }
    }

    // ---------- geometria ----------
    const lanesW = () => lanesEl.clientWidth || 600;
    const laneH = () => (lanesEl.clientHeight || 300) / LANES;
    const pps = () => lanesW() / viewDur;
    const timeAtX = (clientX) => (clientX - lanesEl.getBoundingClientRect().left) / pps();
    const laneAtY = (clientY) => clamp(Math.floor((clientY - lanesEl.getBoundingClientRect().top) / laneH()), 0, LANES - 1);

    function fitView() {
      const end = Math.max(contentEnd(), range ? range.b : 0);
      viewDur = Math.max(2, Math.ceil(end * 1.25 * 2) / 2);
    }

    // ---------- rysowanie ----------
    function drawRuler() {
      const w = ruler.clientWidth, h = ruler.clientHeight;
      if (!w || !h) return;
      const dpr = window.devicePixelRatio || 1;
      ruler.width = Math.round(w * dpr);
      ruler.height = Math.round(h * dpr);
      const g = ruler.getContext('2d');
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.fillStyle = css('--ruler') || fg; // Ultra Dark: przygaszona linijka
      g.fillRect(0, 0, w, h);
      if (range) {
        // zakres: odwrocone kolory na linijce
        const x0 = (range.a / viewDur) * w, x1 = (range.b / viewDur) * w;
        g.fillStyle = css('--red');
        g.fillRect(x0, h - 5, x1 - x0, 5);
      }
      g.fillStyle = css('--ruler-ink') || bg;
      g.font = `10px ${css('--px') || 'monospace'}`;
      g.textBaseline = 'middle';
      const step = viewDur > 8 ? 1 : viewDur > 4 ? 0.5 : 0.1;
      for (let i = 0; i * step <= viewDur + 1e-6; i++) {
        const t = i * step;
        const x = Math.round((t / viewDur) * w);
        const whole = Math.abs(t - Math.round(t)) < 1e-6;
        const half = Math.abs(t * 2 - Math.round(t * 2)) < 1e-6;
        const len = whole ? h : half ? h * 0.55 : h * 0.3;
        g.fillRect(x, h - len, 1, len);
        if (whole && t < viewDur - 0.05) g.fillText(`${Math.round(t)}s`, x + 4, h * 0.4);
      }
    }

    function drawRange() {
      rangeEl.hidden = !range;
      if (range) {
        rangeEl.style.left = `${range.a * pps()}px`;
        rangeEl.style.width = `${(range.b - range.a) * pps()}px`;
      }
      updateHint();
    }

    function updateHint() {
      if (range) hint.textContent = `Range ${fmt(range.a)} – ${fmt(range.b)} · only this part plays and gets forged (Esc clears)`;
      else if (clips.length) hint.textContent = `Drag on the ruler to forge only a part · ${/Mac/.test(navigator.platform) ? '⌘Z' : 'Ctrl+Z'} after FORGE! brings the clips back`;
      else hint.textContent = 'Drag samples from the right onto the lanes';
    }

    function drawHead() {
      head.style.transform = `translateX(${Math.round(playhead * pps())}px)`;
      timeEl.textContent = fmt(playhead);
    }

    function drawClip(c) {
      const node = c.node;
      const px = pps();
      const lh = laneH();
      const w = Math.max(6, (c.end - c.start) * px);
      node.style.left = `${c.at * px}px`;
      node.style.width = `${w}px`;
      node.style.top = `${c.lane * lh + 6}px`;
      node.style.height = `${lh - 12}px`;
      node.classList.toggle('selected', c === selected);
      c.label.textContent = c.gain ? `${c.src.name}  ${c.gain > 0 ? '+' : ''}${c.gain} dB` : c.src.name;

      // waveform + fade'y
      const cv = c.canvas;
      const dpr = window.devicePixelRatio || 1;
      const W = Math.max(1, Math.round(w * dpr)), H = Math.max(1, Math.round((lh - 12) * dpr));
      cv.width = W; cv.height = H;
      const g = cv.getContext('2d');
      g.fillStyle = css('--tree');
      g.fillRect(0, 0, W, H);
      const data = c.buf.getChannelData(0);
      const data2 = c.buf.numberOfChannels > 1 ? c.buf.getChannelData(1) : null;
      const sr = c.buf.sampleRate;
      const s0 = Math.floor(c.start * sr), s1 = Math.min(data.length, Math.floor(c.end * sr));
      const per = Math.max(1, (s1 - s0) / W);
      const mid = H / 2;
      const amp = (H / 2 - 2 * dpr) * Math.min(2, dbToLin(c.gain));
      g.fillStyle = bg;
      for (let x = 0; x < W; x++) {
        let mx = 0;
        const a = Math.floor(s0 + x * per), b = Math.min(s1, Math.floor(s0 + (x + 1) * per) + 1);
        for (let i = a; i < b; i += Math.max(1, Math.floor((b - a) / 64))) {
          const v = Math.abs(data[i]) + (data2 ? Math.abs(data2[i]) : 0);
          if (v > mx) mx = v;
        }
        if (data2) mx /= 2;
        const env = envAt(c, c.at + (x / W) * (c.end - c.start)) / dbToLin(c.gain || 0);
        const hh = Math.max(dpr, mx * amp * (isFinite(env) ? env : 1));
        g.fillRect(x, mid - hh, 1, hh * 2);
      }
      // ciemny klin nad linia fade'u
      const len = c.end - c.start;
      g.fillStyle = bg;
      g.globalAlpha = 0.55;
      if (c.fadeIn > 0) {
        const fx2 = (c.fadeIn / len) * W;
        g.beginPath(); g.moveTo(0, 0); g.lineTo(fx2, 0); g.lineTo(0, H); g.closePath(); g.fill();
      }
      if (c.fadeOut > 0) {
        const fx2 = W - (c.fadeOut / len) * W;
        g.beginPath(); g.moveTo(W, 0); g.lineTo(fx2, 0); g.lineTo(W, H); g.closePath(); g.fill();
      }
      g.globalAlpha = 1;
      g.strokeStyle = fg;
      g.lineWidth = dpr;
      if (c.fadeIn > 0) { g.beginPath(); g.moveTo(0, H); g.lineTo((c.fadeIn / len) * W, 0); g.stroke(); }
      if (c.fadeOut > 0) { g.beginPath(); g.moveTo(W, H); g.lineTo(W - (c.fadeOut / len) * W, 0); g.stroke(); }
      c.hIn.style.left = `${(c.fadeIn / len) * w}px`;
      c.hOut.style.left = `${w - (c.fadeOut / len) * w}px`;
      // czy klip byl przyciety (kreski na brzegach mowia: "tu jest jeszcze dzwiek")
      node.classList.toggle('cut-l', c.start > 0.0005);
      node.classList.toggle('cut-r', c.end < c.buf.duration - 0.0005);
    }

    function render() {
      if (!visible) return;
      drawRuler();
      drawRange();
      for (const c of clips) drawClip(c);
      drawHead();
      empty.hidden = clips.length > 0;
      clearBtn.disabled = clips.length === 0 || forging;
      anvilBtn.classList.toggle('ready', clips.length > 0);
      paintAnvil(anvilBtn.matches(':hover'));
    }

    // puste sciezki: przygaszone; sa klipy: jasne; najechanie: plyta rozgrzana (biala)
    function paintAnvil(hover = false) {
      const ready = clips.length > 0;
      paintInto(anvilCanvas, oneBit(AW, AH, (g) => drawAnvil(g, ready && hover), fg, bg));
      anvilText.style.color = ready && hover ? bg : fg;
    }

    function paintStatic() {
      fg = css('--fg');
      bg = css('--bg');
      paintAnvil(false);
      paintInto(hammer, oneBit(30, 30, drawHammer, fg, bg));
      paintTrash(trashEl.classList.contains('open'));
      paintInto(knifeCanvas, oneBit(KW, KH, drawKnife, fg, bg));
      knifeCursor = makeKnifeCursor();
      if (knife) root.style.setProperty('--knife-cursor', knifeCursor);
      paintInto(brandAnvil, oneBit(AW, AH, (g) => drawAnvil(g, false), fg, bg));
      const corner = gridSprite(CORNER_ART, fg, bg);
      for (const c of root.querySelectorAll('.forge-corner')) paintInto(c, corner);
      paintCandles();
    }

    // swieczki: plomien migocze (kilka klatek)
    const candles = [].map((wrap) => { // swieczki wylaczone (na prosbe)
      const body = el('canvas', 'forge-candle-body');
      const flame = el('canvas', 'forge-candle-flame');
      const glow = el('canvas', 'forge-candle-glow');
      wrap.append(glow, flame, body);
      return { body, flame, glow, frame: 0 };
    });
    function paintCandles() {
      for (const c of candles) {
        paintInto(c.body, gridSprite(CANDLE, fg, bg));
        paintInto(c.flame, gridSprite(FLAMES[c.frame], fg, bg));
        // poswiata: rzadka kratka wokol plomienia
        const R = 9;
        c.glow.width = c.glow.height = R * 2 + 1;
        const g = c.glow.getContext('2d');
        g.fillStyle = fg;
        const rr = 6 + Math.random() * 2;
        for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) {
          const d = Math.hypot(x, y * 1.15);
          if (d < 3.5 || d > rr + 2) continue;
          if (BAYER[(y + 64) & 7][(x + 64) & 7] < (1 - (d - 3.5) / (rr - 1)) * 0.4) g.fillRect(x + R, y + R, 1, 1);
        }
      }
    }

    // petla animacji: dym, iskry, plomyki (ok. 24 kl./s, tylko gdy Forge jest widoczny)
    let loopRaf = 0, last = 0, flick = 0;
    function loop(t) {
      if (!visible) return;
      loopRaf = requestAnimationFrame(loop);
      const dt = Math.min(0.1, (t - last) / 1000);
      if (dt < 1 / 24) return;
      last = t;
      if (!reducedMotion) {
        smoke.step(dt, fg);
        if (document.body.classList.contains('forge-on')) brandSmoke.step(dt, fg);
        flick += dt;
        if (flick > 0.15) {
          flick = 0;
          for (const c of candles) {
            c.frame = Math.floor(Math.random() * FLAMES.length);
            paintInto(c.flame, gridSprite(FLAMES[c.frame], fg, bg));
          }
          if (Math.random() < 0.3) paintCandles();
        }
      }
    }

    // ---------- klipy ----------
    function makeClipNode(c) {
      const node = el('div', 'forge-clip');
      c.canvas = el('canvas', 'forge-clip-wave');
      c.label = el('span', 'forge-clip-name');
      c.hIn = el('span', 'forge-fade-handle in');
      c.hOut = el('span', 'forge-fade-handle out');
      c.hIn.title = 'Drag to fade in';
      c.hOut.title = 'Drag to fade out';
      const gl = el('span', 'forge-trim l');
      const gr = el('span', 'forge-trim r');
      gl.title = 'Drag to trim the start';
      gr.title = 'Drag to trim the end';
      c.trimL = gl;
      c.trimR = gr;
      node.append(c.canvas, c.label, gl, gr, c.hIn, c.hOut);
      node.title = 'Drag = move · edges = trim · top corners = fade · wheel = volume · double-click = 0 dB · right-click / Del = remove';
      c.node = node;
      lanesEl.append(node);
      node.addEventListener('pointerdown', (e) => clipPointerDown(e, c));
      node.addEventListener('wheel', (e) => {
        e.preventDefault();
        const steps = Math.max(1, Math.round(Math.abs(e.deltaY) / 100)); // 1 dB na zabek kolka
        c.gain = clamp(c.gain + (e.deltaY < 0 ? steps : -steps), -36, 12);
        select(c);
        restartIfPlaying();
      }, { passive: false });
      node.addEventListener('dblclick', () => {
        c.gain = 0;
        drawClip(c);
        restartIfPlaying();
      });
      node.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        removeClip(c);
      });
    }

    function select(c) {
      selected = c;
      for (const x of clips) {
        x.node.classList.toggle('selected', x === c);
        if (x === c) drawClip(x);
      }
    }

    function removeClip(c) {
      clips = clips.filter((x) => x !== c);
      c.node.remove();
      if (selected === c) selected = null;
      changed();
      restartIfPlaying();
    }

    function changed() {
      fitView();
      render();
      deps.onChange();
    }

    function restartIfPlaying() {
      if (playing) {
        stop();
        play();
      }
    }

    async function addClip(src, at, lane, extra = {}) {
      let buf;
      try {
        buf = await loadBuffer(src.path);
      } catch {
        deps.toast(`Can't read ${src.name}.`, true);
        return null;
      }
      const c = { id: nextId++, src, buf, start: 0, end: buf.duration, at: Math.max(0, at), lane, gain: 0, fadeIn: 0, fadeOut: 0, ...extra };
      clips.push(c);
      makeClipNode(c);
      selected = c;
      changed();
      return c;
    }

    // przesuwanie / przycinanie / fade
    function clipPointerDown(e, c) {
      if (e.button !== 0 || forging || knife) return;
      e.preventDefault();
      e.stopPropagation();
      select(c);
      const rect = c.node.getBoundingClientRect();
      const ox = e.clientX - rect.left, oy = e.clientY - rect.top;
      let mode = 'move';
      if (e.target === c.hIn) mode = 'fadeIn';
      else if (e.target === c.hOut) mode = 'fadeOut';
      else if (e.target === c.trimL) mode = 'trimL';
      else if (e.target === c.trimR) mode = 'trimR';
      else if (oy < CORNER && ox < CORNER) mode = 'fadeIn';
      else if (oy < CORNER && rect.width - ox < CORNER) mode = 'fadeOut';
      else if (ox < EDGE) mode = 'trimL';
      else if (rect.width - ox < EDGE) mode = 'trimR';
      const start = { x: e.clientX, at: c.at, s: c.start, e: c.end, lane: c.lane, fi: c.fadeIn, fo: c.fadeOut };
      let moved = false;
      document.body.classList.add('forge-dragging');
      document.body.dataset.forgeDrag = mode;
      c.node.setPointerCapture(e.pointerId);
      const onMove = (ev) => {
        const dt = (ev.clientX - start.x) / pps();
        if (Math.abs(ev.clientX - start.x) > 2) moved = true;
        const len = start.e - start.s;
        if (mode === 'move') {
          c.at = Math.max(0, snapTime(start.at + dt, c));
          c.lane = laneAtY(ev.clientY);
          const over = overTrash(ev);
          c.node.classList.toggle('to-trash', over);
          setTrashOpen(over);
        } else if (mode === 'trimL') {
          const d = clamp(dt, -start.s, len - MIN_LEN);
          const d2 = Math.max(d, -start.at);
          c.start = start.s + d2;
          c.at = start.at + d2;
        } else if (mode === 'trimR') {
          c.end = clamp(start.e + dt, start.s + MIN_LEN, c.buf.duration);
        } else if (mode === 'fadeIn') {
          c.fadeIn = clamp(start.fi + dt, 0, len - c.fadeOut);
        } else if (mode === 'fadeOut') {
          c.fadeOut = clamp(start.fo - dt, 0, len - c.fadeIn);
        }
        const l = c.end - c.start;
        c.fadeIn = Math.min(c.fadeIn, l);
        c.fadeOut = Math.min(c.fadeOut, l - c.fadeIn);
        drawClip(c);
      };
      const onUp = (ev) => {
        if (mode === 'move' && ev && ev.type === 'pointerup' && overTrash(ev)) {
          c.node.removeEventListener('pointermove', onMove);
          c.node.removeEventListener('pointerup', onUp);
          c.node.removeEventListener('pointercancel', onUp);
          document.body.classList.remove('forge-dragging');
          delete document.body.dataset.forgeDrag;
          Object.assign(c, { at: start.at, lane: start.lane });
          return throwAway(c);
        }
        c.node.classList.remove('to-trash');
        setTrashOpen(false);
        c.node.removeEventListener('pointermove', onMove);
        c.node.removeEventListener('pointerup', onUp);
        c.node.removeEventListener('pointercancel', onUp);
        document.body.classList.remove('forge-dragging');
        delete document.body.dataset.forgeDrag;
        if (moved) {
          changed();
          restartIfPlaying();
        }
      };
      c.node.addEventListener('pointermove', onMove);
      c.node.addEventListener('pointerup', onUp);
      c.node.addEventListener('pointercancel', onUp);
    }

    // przyciaganie klipu do 0, do krawedzi innych klipow i do zakresu (8 px)
    function snapTime(t, self) {
      const tol = 8 / pps();
      const len = self.end - self.start;
      const marks = [0];
      if (range) marks.push(range.a, range.b);
      for (const c of clips) if (c !== self) marks.push(c.at, c.at + c.end - c.start);
      let best = t, bestD = tol;
      for (const m of marks) {
        if (Math.abs(t - m) < bestD) { best = m; bestD = Math.abs(t - m); }
        if (Math.abs(t + len - m) < bestD) { best = m - len; bestD = Math.abs(t + len - m); }
      }
      return best;
    }

    function deselect() {
      selected = null;
      for (const c of clips) c.node.classList.remove('selected');
    }

    function seekTo(t) {
      playhead = clamp(t, 0, viewDur);
      if (playing) {
        stop();
        play();
      } else drawHead();
    }

    // klik w pusta sciezke = playhead
    lanesEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || forging) return;
      deselect();
      seekTo(timeAtX(e.clientX));
    });

    // linijka: klik = playhead, przeciagniecie = zakres, dwuklik = bez zakresu
    ruler.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || forging) return;
      e.preventDefault();
      const t0 = clamp(timeAtX(e.clientX), 0, viewDur);
      const sx = e.clientX;
      let dragging = false;
      ruler.setPointerCapture(e.pointerId);
      const onMove = (ev) => {
        if (!dragging && Math.abs(ev.clientX - sx) < 4) return;
        dragging = true;
        const t1 = clamp(timeAtX(ev.clientX), 0, viewDur);
        range = { a: Math.min(t0, t1), b: Math.max(t0, t1) };
        drawRuler();
        drawRange();
      };
      const onUp = () => {
        ruler.removeEventListener('pointermove', onMove);
        ruler.removeEventListener('pointerup', onUp);
        if (!dragging) return seekTo(t0);
        if (range && range.b - range.a < 0.01) range = null;
        if (range && autoSnap) {
          const snapped = snapToSound(range.a, range.b);
          if (snapped) range = snapped;
          else {
            range = null;
            deps.toast('Only silence in that selection.');
          }
        }
        if (playing) stop();
        playhead = range ? range.a : playhead;
        changed();
      };
      ruler.addEventListener('pointermove', onMove);
      ruler.addEventListener('pointerup', onUp);
    });
    ruler.addEventListener('dblclick', () => {
      if (!range) return;
      range = null;
      changed();
    });

    // ---------- lista SAMPLES ----------
    // Lista wirtualna: przy dziesiatkach tysiecy sampli w DOM sa tylko widoczne pozycje.
    let sourceList = [];
    let entries = []; // [{ group } | { src }] po filtrze
    let tops = []; // gorna krawedz kazdej pozycji (px), tops[entries.length] = calosc
    let itemH = 0, groupH = 0;
    let winStart = -1, winEnd = -1;
    const collapsed = new Set(); // zwiniete grupy (klik w naglowek)

    function refreshSources() {
      sourceList = deps.sources();
      renderList();
    }

    function itemNode(src) {
      const li = el('li', 'forge-item');
      li.append(el('span', 'forge-item-name', src.name), el('span', 'forge-item-sub', src.sub));
      li.title = 'Click to listen · drag onto a lane';
      li.addEventListener('pointerdown', (e) => itemPointerDown(e, src, li));
      if (audition && audition.path === src.path) {
        li.classList.add('playing');
        audition.li = li;
      }
      return li;
    }

    function measure() {
      const a = itemNode({ name: 'Probe', sub: 'probe', path: '' });
      const g = groupNode({ group: '', count: 0 });
      a.style.visibility = g.style.visibility = 'hidden';
      list.append(a, g);
      itemH = Math.max(10, a.offsetHeight);
      groupH = Math.max(10, g.offsetHeight);
      a.remove();
      g.remove();
    }

    // naglowek grupy: deps.groupHeader(klucz) -> { label, art } (okladka paczki / ikona folderu)
    function groupNode(e) {
      const li = el('li', 'forge-group' + (e.closed ? ' closed' : ''));
      const info = (deps.groupHeader && deps.groupHeader(e.group)) || { label: e.group };
      if (info.art) li.append(info.art);
      li.append(el('span', 'forge-group-name', info.label), el('span', 'forge-group-count', String(e.count)));
      li.title = e.closed ? 'Click to show' : 'Click to hide';
      li.addEventListener('click', () => {
        if (collapsed.has(e.group)) collapsed.delete(e.group);
        else collapsed.add(e.group);
        renderList(true);
      });
      return li;
    }

    function renderList(keepScroll = false) {
      const q = search.value.trim().toLowerCase();
      entries = [];
      let head = null;
      for (const src of sourceList) {
        if (q && !`${src.name} ${src.sub}`.toLowerCase().includes(q)) continue;
        if (!head || src.group !== head.group) {
          head = { group: src.group, count: 0, closed: !q && collapsed.has(src.group) };
          entries.push(head);
        }
        head.count++;
        if (!head.closed) entries.push({ src });
      }
      const scroll = keepScroll ? list.scrollTop : 0;
      list.replaceChildren();
      winStart = winEnd = -1;
      if (!entries.length) {
        list.append(el('li', 'forge-none', q ? 'Nothing matches.' : 'No full-quality .wav sounds yet. Free sounds from the garden and your Library folders show up here.'));
        return;
      }
      if (!itemH && list.offsetParent !== null) measure();
      tops = new Array(entries.length + 1);
      tops[0] = 0;
      for (let i = 0; i < entries.length; i++) tops[i + 1] = tops[i] + (entries[i].group ? groupH : itemH);
      list.scrollTop = scroll;
      renderWindow(true);
    }

    // pierwsza pozycja, ktorej dol jest ponizej y (szukanie binarne)
    function indexAt(y) {
      let lo = 0, hi = entries.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (tops[mid + 1] <= y) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    }

    function renderWindow(force = false) {
      if (!entries.length || list.offsetParent === null) return;
      if (!itemH) {
        measure();
        return renderList();
      }
      const extra = 8;
      const start = Math.max(0, indexAt(list.scrollTop) - extra);
      const end = Math.min(entries.length, indexAt(list.scrollTop + list.clientHeight) + 1 + extra);
      if (!force && start === winStart && end === winEnd) return;
      winStart = start;
      winEnd = end;
      // puste miejsce nad/pod widocznymi wierszami: osobne elementy, NIE padding listy.
      // Paddingu nie da sie scisnac we flexie - lista robila sie wysoka na cala zawartosc,
      // "widziala" wszystko i przebudowywala sie w kolko (zaciecia, brak przewijania).
      const frag = document.createDocumentFragment();
      frag.append(spacer(tops[start]));
      for (let i = start; i < end; i++) {
        const e = entries[i];
        frag.append(e.group ? groupNode(e) : itemNode(e.src));
      }
      frag.append(spacer(tops[entries.length] - tops[end]));
      list.replaceChildren(frag);
    }

    function spacer(h) {
      const li = el('li', 'forge-spacer');
      li.setAttribute('aria-hidden', 'true');
      li.style.height = h + 'px';
      return li;
    }

    list.addEventListener('scroll', () => renderWindow(), { passive: true });
    new ResizeObserver(() => renderWindow(true)).observe(list);
    let searchTimer = null;
    search.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(renderList, 90);
    });

    // przeciaganie sampla z listy na sciezke (wlasny "duszek", bez natywnego DnD)
    function itemPointerDown(e, src, li) {
      if (e.button !== 0 || forging) return;
      e.preventDefault();
      const sx = e.clientX, sy = e.clientY;
      let ghost = null;
      const onMove = (ev) => {
        if (!ghost && Math.hypot(ev.clientX - sx, ev.clientY - sy) > 4) {
          ghost = el('div', 'forge-ghost', src.name);
          document.body.append(ghost);
          document.body.classList.add('forge-dragging');
        }
        if (!ghost) return;
        ghost.style.transform = `translate(${ev.clientX + 10}px, ${ev.clientY + 8}px)`;
        const r = lanesEl.getBoundingClientRect();
        const over = ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
        laneEls.forEach((l, i) => l.classList.toggle('hover', over && i === laneAtY(ev.clientY)));
      };
      const onUp = (ev) => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        laneEls.forEach((l) => l.classList.remove('hover'));
        document.body.classList.remove('forge-dragging');
        if (!ghost) return auditionSource(src, li);
        ghost.remove();
        const r = lanesEl.getBoundingClientRect();
        if (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) return;
        addClip(src, timeAtX(ev.clientX), laneAtY(ev.clientY));
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    }

    // ---------- czyszczenie (z Undo) ----------
    function setClips(next) {
      for (const c of clips) c.node.remove();
      clips = next;
      for (const c of clips) lanesEl.append(c.node);
      selected = null;
      changed();
    }

    clearBtn.addEventListener('click', () => {
      if (!clips.length || forging) return;
      stop(true);
      const saved = clips;
      setClips([]);
      range = null;
      changed();
      deps.toast('Lanes cleared.', false, { icon: 'loop', label: 'Undo', onClick: () => setClips(saved) });
    });

    playBtn.addEventListener('click', togglePlay);

    // ---------- FORGE! ----------
    anvilBtn.addEventListener('mouseenter', () => paintAnvil(true));
    anvilBtn.addEventListener('mouseleave', () => paintAnvil(false));
    anvilBtn.addEventListener('click', () => {
      if (forging) return;
      if (!clips.length) return deps.toast('Drop some samples on the lanes first.');
      if (range && !clips.some((c) => c.at < range.b && c.at + c.end - c.start > range.a)) {
        return deps.toast('No clips inside the selected range.');
      }
      openDialog();
    });

    let dialog = null;
    let forgeCount = 1;
    function openDialog() {
      stop();
      const wrap = el('div', 'forge-dialog-wrap');
      const box = el('div', 'forge-dialog');
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-modal', 'true');
      box.append(el('div', 'forge-dialog-title', 'Forge a new sound'));
      if (range) box.append(el('p', 'forge-dialog-note', `Only the selected range ${fmt(range.a)} – ${fmt(range.b)} gets forged.`));

      const nameRow = el('label', 'forge-field');
      nameRow.append(el('span', 'forge-field-label', 'Name'));
      const nameIn = el('input', 'px-input');
      nameIn.type = 'text';
      nameIn.maxLength = 80;
      nameIn.spellcheck = false;
      nameIn.value = `Forged ${String(forgeCount).padStart(2, '0')}`;
      nameRow.append(nameIn);
      box.append(nameRow);

      box.append(el('span', 'forge-field-label', 'Put it in the garden under'));
      const cats = el('div', 'forge-cats');
      const checks = [];
      for (const branch of deps.categories()) {
        const col = el('div', 'forge-cat');
        col.append(el('span', 'forge-cat-title', branch.label));
        for (const leaf of branch.leaves) {
          const lab = el('label', 'forge-check');
          const cb = el('input');
          cb.type = 'checkbox';
          cb.value = leaf.id;
          checks.push(cb);
          lab.append(cb, el('span', null, leaf.label));
          col.append(lab);
        }
        cats.append(col);
      }
      box.append(cats);

      const err = el('p', 'forge-error');
      err.hidden = true;
      const actions = el('div', 'forge-actions');
      const cancel = el('button', 'forge-btn', 'Cancel');
      const go = el('button', 'btn-primary forge-go', 'FORGE!');
      actions.append(cancel, go);
      box.append(err, actions);
      wrap.append(box);
      root.append(wrap);
      dialog = wrap;
      nameIn.focus();
      nameIn.select();

      const close = () => {
        wrap.remove();
        dialog = null;
      };
      cancel.addEventListener('click', close);
      wrap.addEventListener('pointerdown', (e) => {
        if (e.target === wrap) close();
      });
      const submit = () => {
        const tags = checks.filter((c) => c.checked).map((c) => c.value);
        const name = nameIn.value.trim();
        const problem = !name ? 'Give the sound a name.' : !tags.length ? 'Pick at least one category.' : null;
        if (problem) {
          err.textContent = problem;
          err.hidden = false;
          return;
        }
        close();
        forgeNow(name, tags);
      };
      go.addEventListener('click', submit);
      nameIn.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') submit();
        else if (e.key === 'Escape') close();
      });
    }

    // prostokat gornej plyty kowadla we wspolrzednych .forge
    function faceRect() {
      const a = anvilCanvas.getBoundingClientRect(), r = root.getBoundingClientRect();
      const sx = a.width / AW, sy = a.height / AH;
      return { x: a.left - r.left + FACE.x * sx, y: a.top - r.top + FACE.y * sy, w: FACE.w * sx, h: FACE.h * sy };
    }

    function shake(strength) {
      root.style.setProperty('--shake', `${strength}px`);
      root.classList.remove('shake');
      void root.offsetWidth;
      root.classList.add('shake');
    }

    function strike(power) {
      return hammer.animate(
        [{ transform: 'rotate(38deg)' }, { transform: 'rotate(-4deg)', offset: 0.85 }, { transform: 'rotate(0deg)' }],
        { duration: 150, easing: 'cubic-bezier(.6,0,1,.6)', fill: 'forwards' }
      ).finished.then(() => {
        shake(power * 4);
        smoke.spark(Math.round(14 * power), 1.1);
        smoke.puff(Math.round(4 * power), 1.2);
        anvilBtn.classList.remove('hit');
        void anvilBtn.offsetWidth;
        anvilBtn.classList.add('hit');
      });
    }
    function raise(ms = 220) {
      return hammer.animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(38deg)' }], { duration: ms, easing: 'ease-out', fill: 'forwards' }).finished;
    }

    // Klipy leca na kowadlo, mlotek uderza 2x (camera-shake), wyskakuje jeden sklejony klip.
    async function forgeNow(name, tags) {
      forging = true;
      root.classList.add('forging');
      stop();
      stopAudition();
      const req = {
        name,
        tags,
        clips: clips.map((c) => ({ path: c.src.path, start: c.start, end: c.end, at: c.at, gain: c.gain, fadeIn: c.fadeIn, fadeOut: c.fadeOut })),
      };
      if (range) req.range = { start: range.a, end: range.b };
      const saving = deps.save(req);
      const before = clips;

      let clones = [];
      if (!reducedMotion) {
        // kopie klipow w warstwie fx (sciezki maja overflow:hidden)
        const r = root.getBoundingClientRect();
        const face = faceRect();
        clones = before.map((c) => {
          const b = c.node.getBoundingClientRect();
          const k = el('div', 'forge-clip forge-clone');
          const cv = el('canvas', 'forge-clip-wave');
          paintInto(cv, c.canvas);
          k.append(cv);
          Object.assign(k.style, { left: `${b.left - r.left}px`, top: `${b.top - r.top}px`, width: `${b.width}px`, height: `${b.height}px` });
          fx.append(k);
          c.node.style.visibility = 'hidden';
          return { k, b: { x: b.left - r.left, y: b.top - r.top, w: b.width, h: b.height }, face };
        });
        hammer.classList.add('show');
        const flying = clones.map(({ k, b, face: f }, i) => k.animate(
          [
            { transform: 'translate(0,0) scale(1,1)', opacity: 1 },
            {
              transform: `translate(${f.x + f.w / 2 - (b.x + b.w / 2)}px, ${f.y - 4 - (b.y + b.h / 2)}px) scale(${Math.min(1, (f.w * 0.8) / b.w)}, ${Math.min(1, 14 / b.h)})`,
              opacity: 1,
            },
          ],
          { duration: 420, delay: i * 45, easing: 'cubic-bezier(.5,0,.8,.4)', fill: 'forwards' }
        ).finished);
        await Promise.all([Promise.all(flying), raise(300)]);
        await strike(1);
        for (const { k } of clones) k.animate([{ transform: getComputedStyle(k).transform }, { transform: `${getComputedStyle(k).transform} scaleY(0.4)`, opacity: 0.6 }], { duration: 120, fill: 'forwards' });
        await raise();
      }

      const res = await saving;
      if (!res.ok) {
        for (const { k } of clones) k.remove();
        for (const c of before) c.node.style.visibility = '';
        hammer.classList.remove('show');
        hammer.getAnimations().forEach((a) => a.cancel());
        forging = false;
        root.classList.remove('forging');
        render();
        deps.toast(res.error || "Couldn't forge the sound.", true);
        return;
      }

      if (!reducedMotion) {
        await strike(1.8);
        for (const { k } of clones) k.remove();
      }
      forgeCount++;
      undoClips = { clips: before, range };

      // wynik: jeden klip na pierwszej sciezce, wyskakuje z kowadla
      for (const c of before) {
        c.node.remove();
        c.node.style.visibility = '';
      }
      clips = [];
      selected = null;
      range = null;
      playhead = 0;
      const src = { name: res.sound.name, path: res.sound.path };
      const merged = await addClip(src, 0, 0);
      if (merged) {
        try { playBuffer(merged.buf); } catch {}
        if (!reducedMotion) {
          const f = faceRect();
          const r = root.getBoundingClientRect();
          const b = merged.node.getBoundingClientRect();
          const dx = f.x + f.w / 2 - (b.left - r.left + b.width / 2);
          const dy = f.y - (b.top - r.top + b.height / 2);
          merged.node.animate(
            [
              { transform: `translate(${dx}px, ${dy}px) scale(0.2, 0.15)`, opacity: 0 },
              { transform: `translate(${dx * 0.3}px, ${dy * 0.3 - 20}px) scale(1.05, 1.1)`, opacity: 1, offset: 0.6 },
              { transform: 'none', opacity: 1 },
            ],
            { duration: 520, easing: 'cubic-bezier(.2,.9,.3,1.2)' }
          );
          smoke.puff(6, 1.4);
        }
      }
      setTimeout(() => {
        hammer.classList.remove('show');
        hammer.getAnimations().forEach((a) => a.cancel());
      }, 350);
      forging = false;
      root.classList.remove('forging');
      render();
      deps.onSaved(res);
    }

    // ---------- klawisze (gdy zakladka Forge jest otwarta) ----------
    // ---------- SMIETNIK ----------
    function overTrash(ev) {
      const r = trashEl.getBoundingClientRect();
      return ev.clientX >= r.left - 12 && ev.clientX <= r.right + 12 && ev.clientY >= r.top - 12 && ev.clientY <= r.bottom + 8;
    }
    function paintTrash(open) {
      paintInto(trashCanvas, oneBit(TW, TH, (g) => drawTrash(g, open), fg, bg));
    }
    function setTrashOpen(open) {
      if (trashEl.classList.contains('open') === open) return;
      trashEl.classList.toggle('open', open);
      paintTrash(open);
    }
    function throwAway(c) {
      removeClip(c);
      c.node.classList.remove('to-trash');
      setTrashOpen(true);
      trashEl.classList.remove('gulp');
      void trashEl.offsetWidth;
      trashEl.classList.add('gulp');
      setTimeout(() => setTrashOpen(false), 260);
      deps.toast(`${c.src.name} went to the trash.`, false, {
        icon: 'loop',
        label: 'Undo',
        onClick: () => {
          if (clips.includes(c)) return;
          clips.push(c);
          lanesEl.append(c.node);
          select(c);
          changed();
        },
      });
    }

    // ---------- NOZ ----------
    let knife = false;
    let knifeCursor = '';
    function makeKnifeCursor() {
      // noz pionowo, szpicem w dol; szpic = punkt ciecia (hotspot)
      const art = oneBit(KH, KW, (g) => {
        g.translate(0, KW);
        g.rotate(-Math.PI / 2);
        drawKnife(g);
      }, fg, bg);
      const c = document.createElement('canvas');
      c.width = KH * 2;
      c.height = KW * 2;
      const g = c.getContext('2d');
      g.imageSmoothingEnabled = false;
      g.drawImage(art, 0, 0, c.width, c.height);
      return `url(${c.toDataURL()}) 9 79, crosshair`;
    }
    function pickKnife() {
      if (knife || forging) return;
      knife = true;
      stopAudition();
      root.style.setProperty('--knife-cursor', knifeCursor);
      root.classList.add('knife-on');
      knifeBtn.classList.add('held');
      window.addEventListener('pointerdown', knifeDown, true);
      window.addEventListener('contextmenu', knifeMenu, true);
    }
    function dropKnife() {
      if (!knife) return;
      knife = false;
      root.classList.remove('knife-on');
      knifeBtn.classList.remove('held');
      cutLine.hidden = true;
      window.removeEventListener('pointerdown', knifeDown, true);
      window.removeEventListener('contextmenu', knifeMenu, true);
      // noz wraca na miejsce
      knifeBtn.classList.remove('back');
      void knifeBtn.offsetWidth;
      knifeBtn.classList.add('back');
    }
    function clipAt(ev) {
      const node = ev.target.closest && ev.target.closest('.forge-clip');
      return node ? clips.find((c) => c.node === node) : null;
    }
    // przy nozu w rece: klik w klip = ciecie, klik gdziekolwiek indziej = odlozenie noza
    function knifeDown(ev) {
      const c = ev.button === 0 ? clipAt(ev) : null;
      if (c) {
        ev.preventDefault();
        ev.stopPropagation();
        cutClip(c, ev.clientX);
        dropKnife();
        return;
      }
      if (knifeBtn.contains(ev.target)) {
        ev.preventDefault();
        ev.stopPropagation();
        knifeBtn.dataset.skipClick = '1';
      }
      dropKnife();
    }
    function knifeMenu(ev) {
      ev.preventDefault();
      ev.stopPropagation();
      dropKnife();
    }
    knifeBtn.addEventListener('click', () => {
      if (knifeBtn.dataset.skipClick) {
        delete knifeBtn.dataset.skipClick;
        return;
      }
      pickKnife();
    });
    // linia ciecia nad klipem pod kursorem
    lanesEl.addEventListener('pointermove', (ev) => {
      if (!knife) return;
      const c = clipAt(ev);
      if (!c) {
        cutLine.hidden = true;
        return;
      }
      const lr = lanesEl.getBoundingClientRect();
      const nr = c.node.getBoundingClientRect();
      cutLine.hidden = false;
      cutLine.style.left = `${Math.round(ev.clientX - lr.left)}px`;
      cutLine.style.top = `${Math.round(nr.top - lr.top)}px`;
      cutLine.style.height = `${Math.round(nr.height)}px`;
    });
    lanesEl.addEventListener('pointerleave', () => {
      cutLine.hidden = true;
    });

    function cutClip(c, clientX) {
      const off = timeAtX(clientX) - c.at;
      const cut = c.start + off;
      if (off < MIN_LEN || c.end - cut < MIN_LEN) {
        deps.toast('Too close to the edge of the clip to cut there.');
        return false;
      }
      const oldEnd = c.end, oldFadeOut = c.fadeOut;
      c.end = cut;
      c.fadeOut = 0;
      c.fadeIn = Math.min(c.fadeIn, c.end - c.start);
      const c2 = { ...c, id: nextId++, start: cut, end: oldEnd, at: c.at + off, fadeIn: 0, fadeOut: Math.min(oldFadeOut, oldEnd - cut) };
      for (const k of ['node', 'canvas', 'label', 'hIn', 'hOut', 'trimL', 'trimR']) delete c2[k];
      clips.push(c2);
      makeClipNode(c2);
      drawClip(c);
      select(c2);
      changed();
      for (const n of [c.node, c2.node]) {
        n.classList.remove('just-cut');
        void n.offsetWidth;
        n.classList.add('just-cut');
      }
      restartIfPlaying();
      return true;
    }

    // ---------- VOICE: syntezator mowy (voice.js) ----------
    const V = window.SKVoice || { PRESETS: { moonbase: { label: 'Voice', pitch: 118, speed: 1, size: 1, robot: 0.35 } }, synth: () => null }; // demo bez voice.js
    const voice = { pitch: 118, speed: 1, size: 1, robot: 0.35, whisper: false };
    const voiceText = el('textarea', 'px-input forge-voice-text');
    voiceText.value = 'Hello, traveler!';
    voiceText.spellcheck = false;
    voiceText.maxLength = 400;
    voiceText.rows = 4;
    const presetSel = el('select', 'px-select forge-voice-preset');
    for (const [id, p] of Object.entries(V.PRESETS)) presetSel.append(new Option(p.label, id));
    const presetRow = el('label', 'forge-voice-row');
    presetRow.append(el('span', 'forge-voice-label', 'Voice'), presetSel);
    const sliders = {};
    const SLIDERS = [
      ['pitch', 'Pitch', 50, 300, 1, (v) => `${v} Hz`],
      ['speed', 'Speed', 0.5, 2, 0.05, (v) => `${v.toFixed(2)}x`],
      ['size', 'Throat', 0.7, 1.4, 0.01, (v) => (v < 0.97 ? 'big' : v > 1.03 ? 'small' : 'normal')],
      ['robot', 'Robot', 0, 1, 0.01, (v) => `${Math.round(v * 100)}%`],
    ];
    const sliderRows = SLIDERS.map(([key, label, min, max, step, show]) => {
      const row = el('label', 'forge-voice-row');
      const input = el('input', 'forge-voice-slider');
      Object.assign(input, { type: 'range', min, max, step });
      const val = el('span', 'forge-voice-val');
      input.addEventListener('input', () => {
        voice[key] = Number(input.value);
        val.textContent = show(voice[key]);
      });
      sliders[key] = { input, val, show };
      row.append(el('span', 'forge-voice-label', label), input, val);
      return row;
    });
    function setPreset(id) {
      const p = V.PRESETS[id];
      Object.assign(voice, { pitch: p.pitch, speed: p.speed, size: p.size, robot: p.robot, whisper: !!p.whisper });
      for (const [key, s] of Object.entries(sliders)) {
        s.input.value = voice[key];
        s.val.textContent = s.show(voice[key]);
      }
    }
    presetSel.addEventListener('change', () => setPreset(presetSel.value));
    setPreset('moonbase');
    const speakBtn = el('button', 'forge-clear forge-voice-btn', 'Speak');
    speakBtn.title = 'Listen to the voice';
    const addVoiceBtn = el('button', 'forge-clear forge-voice-btn', 'Add to lanes');
    addVoiceBtn.title = 'Put the voice on a free lane at the playhead';
    const btnRow = el('div', 'forge-voice-btns');
    btnRow.append(speakBtn, addVoiceBtn);
    const voiceHelp = el('div', 'forge-voice-help',
      'English spelling rules. If a word sounds wrong, spell it the way it sounds ("nite", "kassel") or type phonemes in brackets: [HH AH0 L OW1].');
    voicePane.append(voiceText, presetRow, ...sliderRows, btnRow, voiceHelp);

    let voicePlay = null;
    function stopVoice() {
      if (voicePlay) {
        try { voicePlay.stop(); } catch {}
        voicePlay = null;
        speakBtn.textContent = 'Speak';
      }
    }
    speakBtn.addEventListener('click', () => {
      if (voicePlay) return stopVoice();
      const text = voiceText.value.trim();
      if (!text) return deps.toast('Type something to say first.');
      stopAudition();
      if (playing) stop();
      const r = V.synth(text, voice);
      const ac = audioCtx();
      const buf = ac.createBuffer(1, r.samples.length, r.sampleRate);
      buf.copyToChannel(r.samples, 0);
      const node = playBuffer(buf);
      voicePlay = node;
      speakBtn.textContent = 'Stop';
      node.onended = () => {
        if (voicePlay === node) stopVoice();
      };
    });
    addVoiceBtn.addEventListener('click', async () => {
      if (forging || addVoiceBtn.disabled) return;
      const text = voiceText.value.trim();
      if (!text) return deps.toast('Type something to say first.');
      addVoiceBtn.disabled = true;
      try {
        const res = await deps.voiceSave({ text, opts: { ...voice } });
        if (!res || !res.ok) return deps.toast((res && res.error) || "Couldn't make the voice.", true);
        const at = range ? range.a : playhead;
        const end = at + res.seconds;
        let lane = 0;
        for (let i = 0; i < LANES; i++) {
          if (!clips.some((c) => c.lane === i && c.at < end && c.at + (c.end - c.start) > at)) {
            lane = i;
            break;
          }
        }
        const name = `Voice: ${text.length > 24 ? text.slice(0, 23) + '…' : text}`;
        const c = await addClip({ path: res.path, name, sub: 'Voice', group: 'Voice' }, at, lane);
        if (c) {
          fitView();
          render();
        }
      } finally {
        addVoiceBtn.disabled = false;
      }
    });

    function onKey(e) {
      if (dialog) {
        if (e.key === 'Escape') {
          dialog.remove();
          dialog = null;
          return true;
        }
        return !!(e.target.closest && e.target.closest('.forge-dialog'));
      }
      if (e.target.closest && e.target.closest('input, textarea, select')) return false;
      if (forging) return true;
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
        return true;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && undoClips) {
        stop();
        const u = undoClips;
        undoClips = null;
        setClips(u.clips);
        range = u.range;
        changed();
        deps.toast('Clips are back on the lanes (the forged sound stays in the garden).');
        return true;
      }
      if (e.key.toLowerCase() === 's' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (knife) dropKnife();
        else pickKnife();
        return true;
      }
      if (e.key === 'Escape' && knife) {
        dropKnife();
        return true;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
        removeClip(selected);
        return true;
      }
      if (e.key === 'Escape') {
        if (range) {
          range = null;
          changed();
        } else {
          deselect();
          if (playing) stop(true);
        }
        return true;
      }
      return false;
    }

    const ro = new ResizeObserver(() => render());
    ro.observe(lanesEl);
    paintStatic();
    updateHint();

    return {
      show() {
        visible = true;
        document.body.classList.add('forge-on');
        refreshSources();
        paintStatic();
        applySink();
        requestAnimationFrame(render);
        cancelAnimationFrame(loopRaf);
        last = performance.now();
        loopRaf = requestAnimationFrame(loop);
      },
      hide() {
        visible = false;
        document.body.classList.remove('forge-on');
        cancelAnimationFrame(loopRaf);
        stop();
        stopAudition();
        dropKnife();
      },
      refreshPalette() {
        paintStatic();
        render();
      },
      refreshSources,
      remeasure() {
        itemH = 0;
        renderWindow(true);
      },
      onKey,
      applySink,
      clipCount: () => clips.length,
    };
  }

  window.SKForge = { create };
})();
