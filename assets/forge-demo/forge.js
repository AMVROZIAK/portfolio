// forge.js
// Kuznia: skladanie wlasnego dzwieku z kilku sampli.
// Po prawej lista SAMPLES (drzewko + Local), po lewej 4 sciezki z klipami.
// Klip: przesuwanie (czas + sciezka), przyciecie brzegow, fade'y za gorne rogi,
// glosnosc kolkiem myszy, R = odwrocenie, Ctrl/Shift + klik = kilka klipow naraz,
// wyciagniecie klipu poza Forge = natywny drag do DAW / folderu.
// Kolko nad linijka / pusta sciezka (albo Ctrl + kolko) = zoom, Shift + kolko = przewijanie, F = caly widok.
// Przeciagniecie po linijce = zakres (odsluch i zapis tylko z niego).
// Mikstury (P / szafka): butelke bierzesz z polki i wylewasz na klip - kat przechylu = tempo,
// czas = ile procent. Dzwiek liczy potions.js (tak samo w podgladzie i w zapisie), rysunki potion-art.js.
// FORGE!: mlotek uderza w kowadlo, klipy sklejaja sie w jeden dzwiek (zapis robi main.js).
//
// SKForge.create(container, deps) -> { show, hide, refreshPalette, onKey, refreshSources, clipCount }
// deps: {
//   sources()          -> [{ name, sub, group, path }]  (tylko pelne .wav)
//   categories()       -> [{ id, label, leaves: [{ id, label }] }]
//   save(req)          -> Promise<{ ok, error?, sound?, seconds? }>  (kategorie opcjonalne)
//   onSaved(res)       po udanym zapisie (dzwiek trafia do listy "Forged")
//   tag(req)           -> Promise<{ ok, error?, sound? }>  "Add to garden" po wykuciu
//   onTagged(res)      dzwiek dostal kategorie -> widac go w ogrodzie
//   showInGarden(tag)  przejscie do ogrodu na danej kategorii
//   showInLibrary()    folder "forged" w zakladce Library
//   drag(req)          natywny drag-out miksu (to, co jest na sciezkach) albo wyciagnietych klipow
//   dragFile(path)     natywny drag-out jednego pliku; dragFiles(paths) - kilku naraz
//   toast(text, isError, action?)
//   sinkId()           -> id wyjscia audio ('' = domyslne)
//   onChange()         zmiana liczby klipow (naglowek)
//   brand              element logo w pasku bocznym (kowadlo z dymem na czas Forge)
//   audioUrl(path)     -> adres pliku do fetch (domyslnie skaudio://; demo na stronie: zwykly URL)
//   noVoice            true = bez zakladki VOICE (demo na stronie)
//   noPotions          true = bez szafki z miksturami
// }

(() => {
  const LANES = 4;
  const EDGE = 14; // px: strefa przyciecia na brzegu klipu (wieksza = latwiej trafic)
  const CORNER = 16; // px: strefa fade'u w gornym rogu
  const NEAR = 30; // px od brzegu: uchwyt fade'u robi sie duzy
  const OUT_MARGIN = 16; // px poza Forge: klip / sampel wychodzi z appki jako plik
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
  // Shift + brzeg klipu = rozciaganie jak tasma (rate < 1: dluzej i nizej, > 1: krocej i wyzej)
  const RATE_MIN = 0.25, RATE_MAX = 4;
  const rt = (c) => c.rate || 1;
  const dur = (c) => (c.end - c.start) / rt(c); // dlugosc klipu na osi (sekundy)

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
    let viewStart = 0; // od ktorej sekundy zaczyna sie widok (przy zoomie)
    let userZoom = false; // user sam przyblizyl - zmiany klipow nie resetuja widoku
    const picked = new Set(); // klipy zaznaczone razem (Ctrl / Shift + klik)
    let skipFx = false; // klik w trakcie animacji FORGE! = pomin reszte
    let playhead = 0;
    let range = null; // { a, b } zaznaczony zakres na linijce (sekundy); whole = caly dzwiek, raw = jak narysowal uzytkownik (Auto snap)
    let rangeStale = false; // zmienily sie ogony mikstur: zakres trzeba dopasowac jeszcze raz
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
    snapBtn.title = 'Auto snap: selects the whole sound, tail included. Draw your own range on the ruler and it shrinks to the sound inside. Click again to turn off.';
    snapBtn.setAttribute('aria-pressed', 'true');
    snapBtn.addEventListener('click', () => {
      // klik: zaznacz caly dzwiek; jeszcze raz, gdy calosc juz zaznaczona: wylacz
      const whole = !!(range && range.whole);
      autoSnap = !autoSnap || (clips.length > 0 && !whole);
      snapBtn.classList.toggle('on', autoSnap);
      snapBtn.setAttribute('aria-pressed', String(autoSnap));
      if (forging || (!autoSnap && !whole)) return;
      if (playing) stop();
      range = autoSnap && clips.length ? { a: 0, b: contentEnd(), whole: true } : null;
      fitRange();
      playhead = range ? range.a : 0;
      changed();
    });
    // DRAG OUT: miks ze sciezek prosto do DAW / silnika / folderu, bez zapisywania w appce
    const dragOutBtn = el('button', 'forge-clear forge-dragout', 'DRAG OUT');
    dragOutBtn.draggable = true;
    dragOutBtn.title = 'Drag the mix into your DAW, Unity, Unreal or a folder';
    dragOutBtn.addEventListener('dragstart', (e) => {
      e.preventDefault();
      if (!clips.length) return deps.toast('Drop some samples on the lanes first.');
      if (!inRange()) return deps.toast('No clips inside the selected range.');
      if (!deps.drag) return;
      stop();
      deps.drag(mixRequest(`Forged ${String(forgeCount).padStart(2, '0')}`));
    });
    dragOutBtn.addEventListener('click', () => deps.toast('Drag this button out of the app – onto your DAW, game engine or a folder.'));
    const helpBtn = el('button', 'forge-clear forge-help', '?');
    helpBtn.title = 'Forge tour: how it works, step by step';
    helpBtn.setAttribute('aria-label', 'Forge tour');
    helpBtn.addEventListener('click', () => deps.onHelp && deps.onHelp());
    bar.append(playBtn, timeEl, hint, dragOutBtn, snapBtn, clearBtn, helpBtn);

    const ruler = el('canvas', 'forge-ruler');
    ruler.title = 'Click = move the playhead · drag = select a range · double-click = clear the range';
    const lanesEl = el('div', 'forge-lanes');
    const laneEls = [];
    for (let i = 0; i < LANES; i++) {
      const lane = el('div', 'forge-lane');
      lane.dataset.lane = i;
      lane.append(el('span', 'forge-lane-no')); // L1-L4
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
    anvilBtn.title = 'Forge the clips into one sound';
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
    // warsztat: cegly i podloga za narzedziami, po prawej szafka z miksturami
    const potionsOn = !!(window.SKPotions && window.SKPotionArt && !deps.noPotions);
    const sceneCanvas = el('canvas', 'forge-scene');
    const cabBtn = el('button', 'forge-cabinet');
    cabBtn.title = 'Open the potion cabinet (P)';
    cabBtn.setAttribute('aria-expanded', 'false');
    const cabCanvas = el('canvas', 'forge-cabinet-art');
    cabBtn.append(cabCanvas, el('span', 'forge-tool-label', 'POTIONS'), el('span', 'forge-tool-key', 'P'));
    cabBtn.hidden = !potionsOn;
    knifeBtn.append(el('span', 'forge-tool-label', 'SLICE'));
    foot.append(sceneCanvas, trashEl, smokeCanvas, anvilBtn, knifeBtn, cabBtn);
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
    // pod lista: maly waveform odsluchiwanego sampla (klik = graj od tego miejsca) + glosnosc Forge
    const preview = el('div', 'forge-preview');
    const previewWave = el('canvas', 'forge-preview-wave');
    previewWave.title = 'Click to play from here';
    const previewHead = el('div', 'forge-preview-head');
    const previewName = el('span', 'forge-preview-name', 'Click a sample to listen');
    const volRow = el('label', 'forge-volume');
    const volIcon = el('span', 'forge-volume-label', 'VOL');
    const volSlider = el('input', 'forge-voice-slider forge-volume-slider');
    Object.assign(volSlider, { type: 'range', min: 0, max: 100, step: 1 });
    volSlider.setAttribute('aria-label', 'Forge volume');
    volSlider.title = 'Forge output volume – scroll over it to change';
    const volVal = el('span', 'forge-voice-val');
    volRow.append(volIcon, volSlider, volVal);
    const waveBox = el('div', 'forge-preview-box');
    waveBox.append(previewWave, previewHead);
    preview.append(waveBox, previewName, volRow);
    samplesPane.append(search, list, preview);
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
    // glosnosc Forge (suwak pod lista sampli): miks, odsluch sampli i glos
    let volume = clamp(Number(localStorage.getItem('sk-forge-volume') ?? 0.8), 0, 1);
    if (!Number.isFinite(volume)) volume = 0.8;
    let master = null;
    function audioCtx() {
      if (!ctx) {
        ctx = new AudioContext();
        master = ctx.createGain();
        master.gain.value = volume * volume; // krzywa "na ucho"
        master.connect(ctx.destination);
        applySink();
      }
      if (ctx.state === 'suspended') ctx.resume();
      return ctx;
    }
    function setVolume(v) {
      volume = clamp(v, 0, 1);
      localStorage.setItem('sk-forge-volume', String(volume));
      if (master) master.gain.setTargetAtTime(volume * volume, ctx.currentTime, 0.02);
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

    // Zachodzace na siebie klipy na TEJ SAMEJ sciezce robia cross-fade: wczesniejszy wycisza sie,
    // pozniejszy wchodzi - przez cala czesc wspolna. (Rozne sciezki = warstwy, graja razem bez zmian.)
    // Klip calkiem schowany w innym nie robi cross-fade'u.
    function overlapIn(c) {
      let m = 0;
      const e = c.at + dur(c);
      for (const x of clips) {
        if (x === c || x.lane !== c.lane) continue;
        const xe = x.at + dur(x);
        if (x.at < c.at && xe > c.at && xe < e) m = Math.max(m, xe - c.at);
      }
      return m;
    }
    function overlapOut(c) {
      let m = 0;
      const e = c.at + dur(c);
      for (const x of clips) {
        if (x === c || x.lane !== c.lane) continue;
        const xe = x.at + dur(x);
        if (x.at > c.at && x.at < e && xe > e) m = Math.max(m, e - x.at);
      }
      return m;
    }
    // fade'y, ktore naprawde slychac: wlasne albo dluzsze z cross-fade'u
    function fadesOf(c) {
      const len = dur(c);
      const fi = Math.min(len, Math.max(c.fadeIn, overlapIn(c)));
      const fo = Math.min(len - fi, Math.max(c.fadeOut, overlapOut(c)));
      return { fi, fo, xfade: fi > c.fadeIn + 1e-6 || fo > c.fadeOut + 1e-6 };
    }
    // wspolne kawalki klipu z sasiadami na sciezce: { x: sasiad, a, b } (sekundy na osi)
    function xfadesOf(c) {
      const out = [];
      const e = c.at + dur(c);
      for (const x of clips) {
        if (x === c || x.lane !== c.lane) continue;
        const xe = x.at + dur(x);
        if (x.at < c.at && xe > c.at && xe < e) out.push({ x, a: c.at, b: xe });
        else if (x.at > c.at && x.at < e && xe > e) out.push({ x, a: x.at, b: e });
      }
      return out;
    }
    const xfadeCount = () => clips.filter((c) => fadesOf(c).xfade).length;
    const clipReq = (c, t0 = 0) => {
      const { fi, fo } = fadesOf(c);
      const req = { path: c.src.path, start: c.start, end: c.end, at: c.at - t0, gain: c.gain, fadeIn: fi, fadeOut: fo, reverse: !!c.reverse, rate: rt(c) };
      const fx = fxOf(c);
      if (fx.length) req.fx = fx.map((p) => ({ id: p.id, mix: p.mix }));
      return req;
    };

    // ---------- mikstury: dzwiek klipu ----------
    // Polany klip gramy z gotowego bufora (klip po fade'ach + mikstury + ogon), policzonego w tle.
    const fxOf = (c) => (potionsOn ? window.SKPotions.active(c.fx) : []);
    const wetKey = (c) => {
      const fx = fxOf(c);
      if (!fx.length) return '';
      const { fi, fo } = fadesOf(c);
      return [c.src.path, !!c.reverse, ...[c.start, c.end, rt(c), fi, fo].map((v) => v.toFixed(4)), ...fx.map((p) => p.id + p.mix.toFixed(3))].join('|');
    };
    const wetOf = (c) => (c.wet && c.wet.buf && c.wet.key === wetKey(c) ? c.wet : null);
    const tailOf = (c) => (c.wet && c.wet.buf && fxOf(c).length ? c.wet.tail : 0);
    const clipEnd = (c) => c.at + dur(c) + tailOf(c);
    // klip tak, jak wchodzi do mikstur (to samo robi mixWav przy zapisie): wycinek, tempo, fade'y
    // skip, sec: tylko kawalek (odsluch podczas lania na dlugi klip)
    function drySlice(c, skip = 0, sec = Infinity) {
      const sr = c.buf.sampleRate, r = rt(c), n = Math.max(1, Math.round(dur(c) * sr));
      const i0 = clamp(Math.round(skip * sr), 0, n - 1), m = Math.max(1, Math.min(n - i0, Math.round(Math.min(sec, n / sr) * sr)));
      const { fi, fo } = fadesOf(c);
      const a = Math.min(n, Math.round(Math.max(fi, 0.0005) * sr)), b = Math.min(n - a, Math.round(Math.max(fo, 0.005) * sr));
      const out = [];
      for (let ch = 0; ch < Math.min(2, c.buf.numberOfChannels); ch++) {
        const d = c.buf.getChannelData(ch), o = new Float32Array(m), p0 = c.start * sr;
        for (let i = 0; i < m; i++) {
          const p = p0 + (i0 + i) * r, k = Math.floor(p), f = p - k;
          const y1 = d[k] || 0;
          if (f < 1e-6) { o[i] = y1; continue; }
          const y0 = d[k - 1] || 0, y2 = d[k + 1] || 0, y3 = d[k + 2] || 0;
          const c1 = 0.5 * (y2 - y0), c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3, c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
          o[i] = ((c3 * f + c2) * f + c1) * f + y1;
        }
        for (let i = i0; i < Math.min(a, i0 + m); i++) o[i - i0] *= i / a;
        for (let i = Math.max(i0, n - b); i < i0 + m; i++) o[i - i0] *= (n - 1 - i) / b;
        out.push(o);
      }
      return out;
    }
    // przelicza klipy, ktorych bufor jest nieaktualny; zwraca obietnice (pusta tablica = wszystko gotowe)
    function syncWet() {
      if (!potionsOn) return [];
      const jobs = [];
      for (const c of clips) {
        const key = wetKey(c);
        if (!key) {
          c.wetJob = null;
          if (c.wet) { c.wet = null; rangeStale = true; drawTail(c); }
          continue;
        }
        if (c.wet && c.wet.key === key) continue;
        if (!c.wetJob || c.wetJob.key !== key) {
          const sr = c.buf.sampleRate;
          const job = { key };
          c.wetJob = job;
          job.done = window.SKPotions.applyAsync(drySlice(c), sr, fxOf(c).map((p) => ({ id: p.id, mix: p.mix }))).then(({ chans, tail }) => {
            const buf = audioCtx().createBuffer(2, chans[0].length, sr);
            chans.forEach((d, i) => buf.copyToChannel(d, i));
            return { key, buf, tail };
          }).catch(() => ({ key, buf: null, tail: 0 })).then((wet) => {
            if (c.wetJob !== job) return;
            c.wetJob = null;
            c.wet = wet;
            if (!clips.includes(c)) return;
            rangeStale = true;
            fitRange();
            if (!visible) return;
            drawRange();
            if (!userZoom && !pour && Math.abs(fitDur() - viewDur) > 0.01) { fitView(); render(); }
            else drawTail(c);
          });
        }
        jobs.push(c.wetJob.done);
      }
      return jobs;
    }

    // obwiednia klipu w chwili t (sekundy na osi)
    function envAt(c, t) {
      const len = dur(c), x = t - c.at;
      if (x < 0 || x > len) return 0;
      const { fi, fo } = fadesOf(c);
      let g = 1;
      if (fi > 0 && x < fi) g = Math.min(g, x / fi);
      if (fo > 0 && x > len - fo) g = Math.min(g, (len - x) / fo);
      return g * dbToLin(c.gain);
    }

    // pierwsza i ostatnia "slyszalna" chwila miksu w [a, b] (prog -50 dBFS, z glosnoscia i fade'ami klipow)
    const SNAP_THRESHOLD = Math.pow(10, -50 / 20), TAIL_THRESHOLD = SNAP_THRESHOLD / 10; // ogon mikstury cichnie powoli: liczy sie do -70 dBFS
    function snapToSound(a, b) {
      let first = Infinity, last = -Infinity;
      // zakres obejmuje koniec polanego klipu: bierzemy caly jego ogon, nawet jesli siega dalej niz zaznaczenie
      const near = 8 / pps();
      const reach = clips.reduce((m, c) => {
        const end = c.at + dur(c);
        return tailOf(c) && c.at < b && clipEnd(c) > a && b >= end - Math.min(near, dur(c) / 4) ? Math.max(m, clipEnd(c)) : m;
      }, b);
      b = reach;
      for (const c of clips) {
        const wet = wetOf(c); // polany klip: liczy sie to, co slychac, razem z ogonem
        const s0 = wet ? 0 : c.start, buf = wet ? wet.buf : c.buf;
        const len = wet ? buf.duration : dur(c);
        const t0 = Math.max(a, c.at), t1 = Math.min(b, c.at + len);
        if (t1 <= t0) continue;
        const sr = buf.sampleRate;
        const chans = [];
        for (let ch = 0; ch < buf.numberOfChannels; ch++) chans.push(buf.getChannelData(ch));
        const r = wet ? 1 : rt(c);
        const i0 = Math.floor((s0 + (t0 - c.at) * r) * sr), i1 = Math.min(chans[0].length, Math.ceil((s0 + (t1 - c.at) * r) * sr));
        const loud = (i, min = SNAP_THRESHOLD) => {
          let v = 0;
          for (const d of chans) v = Math.max(v, Math.abs(d[i]));
          return v * (wet ? dbToLin(c.gain) : envAt(c, c.at + (i / sr - s0) / r)) >= min;
        };
        let i = i0;
        while (i < i1 && !loud(i)) i++;
        if (i >= i1) continue;
        first = Math.min(first, c.at + (i / sr - s0) / r);
        let j = i1 - 1;
        while (j > i && !loud(j, wet ? TAIL_THRESHOLD : SNAP_THRESHOLD)) j--;
        last = Math.max(last, c.at + ((j + 1) / sr - s0) / r);
      }
      if (!(last > first)) return null;
      const r = { a: Math.max(a, first), b: Math.min(b, last) };
      return r.b - r.a >= 0.01 ? r : null;
    }

    // Auto snap: dopasowuje zakres do dzwieku (od nowa takze wtedy, gdy mikstura wydluzyla albo skrocila ogon)
    function fitRange() {
      if (!range || !autoSnap || pour || !(range.whole || range.raw)) return;
      if (clips.some((c) => c.wetJob)) return; // ogon jeszcze sie liczy - dopasuje sie, gdy bedzie gotowy
      rangeStale = false;
      const { whole, raw } = range;
      const s = whole ? snapToSound(0, contentEnd()) : snapToSound(raw.a, raw.b);
      if (s) range = { ...s, whole, raw };
      else if (whole) range = null;
    }

    function contentEnd() {
      return clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0);
    }
    const inRange = () => !range || clips.some((c) => c.at < range.b && clipEnd(c) > range.a);

    let playWait = null; // granie czeka, az mikstury sie policza
    let hearWait = false, hearToken = 0; // polany klip zaraz zagra (liczy sie w tle)
    let live = null; // klip w petli podczas lania
    const sounding = () => !!(playing || playWait || audition || hearWait || live);
    function stopAll() {
      if (pour) pour.mute = true;
      stopLive();
      stopAudition();
      stop();
    }
    function play() {
      if (!clips.length) return deps.toast('Drop some samples on the lanes first.');
      stopAudition();
      const jobs = syncWet();
      if (jobs.length) {
        const token = (playWait = {});
        setPlayUI();
        Promise.all(jobs).then(() => {
          if (playWait !== token) return;
          playWait = null;
          if (visible && clips.length) play();
          else setPlayUI();
        });
        return;
      }
      const ac = audioCtx();
      const lo = range ? range.a : 0;
      const end = range ? range.b : contentEnd();
      const from = playhead < lo || playhead >= end - 0.01 ? lo : playhead;
      const t0 = ac.currentTime + 0.05;
      const nodes = [];
      for (const c of clips) {
        const wet = wetOf(c);
        const len = wet ? wet.buf.duration : dur(c);
        if (c.at + len <= from || c.at >= end) continue;
        if (wet) { // mikstury, fade'y i tempo sa juz w buforze; zostaje glosnosc klipu
          const node = ac.createBufferSource(), wg = ac.createGain();
          node.buffer = wet.buf;
          wg.gain.value = dbToLin(c.gain);
          node.connect(wg).connect(master);
          node.start(t0 + Math.max(0, c.at - from), Math.max(0, from - c.at));
          node.stop(t0 + (end - from));
          nodes.push(node);
          continue;
        }
        const skip = Math.max(0, from - c.at); // ile klipu juz minelo
        const when = t0 + Math.max(0, c.at - from);
        const src = ac.createBufferSource();
        src.buffer = c.buf;
        const gn = ac.createGain();
        const startT = c.at + skip;
        gn.gain.setValueAtTime(envAt(c, startT), when);
        const fd = fadesOf(c);
        const pts = [c.at + fd.fi, c.at + len - fd.fo, c.at + len].filter((t) => t > startT).sort((a, b) => a - b);
        for (const t of pts) gn.gain.linearRampToValueAtTime(envAt(c, Math.min(t, c.at + len - 1e-6)), when + (t - startT));
        src.connect(gn).connect(master);
        src.playbackRate.value = rt(c);
        src.start(when, c.start + skip * rt(c), (len - skip) * rt(c));
        src.stop(t0 + (end - from)); // koniec zakresu ucina
        nodes.push(src);
      }
      playing = { nodes, t0, from, end };
      setPlayUI();
      tick();
    }
    function stop(resetHead = false) {
      playWait = null;
      if (playing) {
        for (const n of playing.nodes) try { n.stop(); } catch {}
        playing = null;
      }
      cancelAnimationFrame(raf);
      if (resetHead) playhead = range ? range.a : 0;
      setPlayUI();
      drawHead();
    }
    function togglePlay() {
      if (sounding()) stopAll();
      else play();
    }
    function tick() {
      if (!playing) return;
      const t = playing.from + Math.max(0, ctx.currentTime - playing.t0);
      playhead = Math.min(t, playing.end);
      if (userZoom && (playhead > viewEnd() || playhead < viewStart)) {
        viewStart = Math.max(0, playhead - viewDur * 0.1);
        render();
      }
      drawHead();
      if (t >= playing.end + 0.05) {
        playing = null;
        setPlayUI();
        return;
      }
      raf = requestAnimationFrame(tick);
    }
    // przycisk pokazuje stop zawsze, gdy cokolwiek slychac (miks, sampel z listy, polany klip)
    function setPlayUI() {
      const on = sounding();
      if (playBtn.classList.contains('playing') === on) return;
      playBtn.dataset.icon = on ? 'stop' : 'play';
      if (window.applyPixelIcons) window.applyPixelIcons(bar);
      playBtn.classList.toggle('playing', on);
    }

    function playBuffer(buf, offset = 0) {
      const ac = audioCtx();
      const node = ac.createBufferSource();
      node.buffer = buf;
      node.connect(master);
      node.start(0, offset);
      return node;
    }

    // odsluch pojedynczego sampla z listy
    function listen(node, info) { // pojedynczy dzwiek poza miksem
      audition = { node, li: null, path: null, t0: ctx.currentTime, ...info };
      node.onended = () => {
        if (audition && audition.node === node) stopAudition();
      };
      setPlayUI();
    }
    function stopAudition() {
      hearToken++;
      hearWait = false;
      if (audition) {
        try { audition.node.stop(); } catch {}
        if (audition.li) audition.li.classList.remove('playing');
        audition = null;
      }
      setPlayUI();
    }
    let previewBuf = null, previewRaf = 0;
    async function auditionSource(src, li, offset = 0) {
      const same = audition && audition.path === src.path && !offset;
      stopAudition();
      if (same) return;
      if (playing) stop();
      try {
        const buf = await loadBuffer(src.path);
        const node = playBuffer(buf, offset);
        listen(node, { li, path: src.path, src, t0: ctx.currentTime - offset, dur: buf.duration });
        if (li) li.classList.add('playing');
        showPreview(buf, src);
        cancelAnimationFrame(previewRaf);
        const step = () => {
          if (!audition || audition.node !== node) return (previewHead.hidden = true);
          previewHead.hidden = false;
          previewHead.style.left = `${clamp((ctx.currentTime - audition.t0) / audition.dur, 0, 1) * 100}%`;
          previewRaf = requestAnimationFrame(step);
        };
        step();
      } catch {
        deps.toast("Can't play this file.", true);
      }
    }
    // podglad: caly sampel w malym oknie pod lista
    function showPreview(buf, src) {
      previewBuf = { buf, src };
      previewName.textContent = `${src.name} · ${buf.duration.toFixed(2)} s`;
      drawPreview();
    }
    function drawPreview() {
      const w = previewWave.clientWidth, h = previewWave.clientHeight;
      if (!w || !h) return;
      const dpr = window.devicePixelRatio || 1;
      const W = Math.round(w * dpr), H = Math.round(h * dpr);
      previewWave.width = W; previewWave.height = H;
      const g = previewWave.getContext('2d');
      g.fillStyle = css('--tree') || bg;
      g.fillRect(0, 0, W, H);
      if (!previewBuf) return;
      waveInto(g, previewBuf.buf, W, H, fg);
    }
    // obrys fali (szczyty) do canvasu
    function waveInto(g, buf, W, H, color) {
      const data = buf.getChannelData(0), data2 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;
      const per = data.length / W;
      g.fillStyle = color;
      for (let x = 0; x < W; x++) {
        let mx = 0;
        const a = Math.floor(x * per), b = Math.min(data.length, Math.floor((x + 1) * per) + 1);
        for (let i = a; i < b; i += Math.max(1, Math.floor((b - a) / 48))) mx = Math.max(mx, Math.abs(data[i]), data2 ? Math.abs(data2[i]) : 0);
        const hh = Math.max(1, mx * (H / 2 - 1));
        g.fillRect(x, H / 2 - hh, 1, hh * 2);
      }
    }
    previewWave.addEventListener('pointerdown', (e) => {
      if (!previewBuf || e.button !== 0) return;
      const r = previewWave.getBoundingClientRect();
      const at = clamp((e.clientX - r.left) / r.width, 0, 0.999) * previewBuf.buf.duration;
      auditionSource(previewBuf.src, audition && audition.path === previewBuf.src.path ? audition.li : null, Math.max(at, 0.0001));
    });
    new ResizeObserver(() => drawPreview()).observe(previewWave);
    const showVol = () => {
      volSlider.value = String(Math.round(volume * 100));
      volVal.textContent = `${Math.round(volume * 100)}%`;
    };
    showVol();
    volSlider.addEventListener('input', () => {
      setVolume(Number(volSlider.value) / 100);
      showVol();
    });
    volRow.addEventListener('wheel', (e) => {
      e.preventDefault();
      setVolume(volume + (e.deltaY < 0 ? 0.05 : -0.05));
      showVol();
    }, { passive: false });

    // ---------- geometria ----------
    const lanesW = () => lanesEl.clientWidth || 600;
    const laneH = () => (lanesEl.clientHeight || 300) / LANES;
    const pps = () => lanesW() / viewDur;
    const timeAtX = (clientX) => viewStart + (clientX - lanesEl.getBoundingClientRect().left) / pps();
    const xOf = (t) => (t - viewStart) * pps(); // px od lewej krawedzi sciezek
    const viewEnd = () => viewStart + viewDur;
    const laneAtY = (clientY) => clamp(Math.floor((clientY - lanesEl.getBoundingClientRect().top) / laneH()), 0, LANES - 1);

    function fitDur() {
      const end = Math.max(contentEnd(), range ? range.b : 0);
      return Math.max(2, Math.ceil(end * 1.25 * 2) / 2);
    }
    function fitView(force = false) {
      if (userZoom && !force) return;
      userZoom = false;
      viewDur = fitDur();
      viewStart = 0;
    }

    // zoom wokol kursora: factor < 1 przybliza
    function zoomAt(clientX, factor) {
      const t = timeAtX(clientX);
      const full = Math.max(fitDur(), 2);
      const nd = clamp(viewDur * factor, 0.05, full * 4);
      if (nd >= full && factor > 1) return fitView(true), render();
      viewStart = Math.max(0, t - (t - viewStart) * (nd / viewDur));
      viewDur = nd;
      userZoom = true;
      render();
    }
    function panBy(px) {
      if (!userZoom) return;
      viewStart = Math.max(0, viewStart + px / pps());
      render();
    }
    function onWheelZoom(e) {
      e.preventDefault();
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return panBy(e.deltaX || e.deltaY);
      zoomAt(e.clientX, Math.pow(1.0015, e.deltaY));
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
      const px = w / viewDur;
      if (range) {
        // zakres: czerwony pasek na linijce
        const x0 = (range.a - viewStart) * px, x1 = (range.b - viewStart) * px;
        g.fillStyle = css('--red');
        g.fillRect(x0, h - 5, x1 - x0, 5);
      }
      g.fillStyle = css('--ruler-ink') || bg;
      g.font = `10px ${css('--px') || 'monospace'}`;
      g.textBaseline = 'middle';
      // gestosc kresek zalezy od zoomu: drobne co >= 8 px, podpisy co >= 56 px
      const STEPS = [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5, 10, 30, 60];
      const step = STEPS.find((s) => s * px >= 8) || 60;
      const label = STEPS.find((s) => s * px >= 56) || 60;
      const mid = STEPS.find((s) => s > step && s * px >= 20) || label;
      const dec = label >= 1 ? 0 : label >= 0.1 ? 1 : label >= 0.01 ? 2 : 3;
      const on = (t, s) => Math.abs(t / s - Math.round(t / s)) < 1e-6;
      for (let i = Math.floor(viewStart / step); i * step <= viewEnd() + 1e-9; i++) {
        const t = i * step;
        const x = Math.round((t - viewStart) * px);
        if (x < 0) continue;
        const big = on(t, label);
        const len = big ? h : on(t, mid) ? h * 0.55 : h * 0.3;
        g.fillRect(x, h - len, 1, len);
        if (big && x < w - 24) g.fillText(`${t.toFixed(dec)}s`, x + 4, h * 0.4);
      }
    }

    function drawRange() {
      rangeEl.hidden = !range;
      if (range) {
        rangeEl.style.left = `${xOf(range.a)}px`;
        rangeEl.style.width = `${(range.b - range.a) * pps()}px`;
      }
      updateHint();
    }

    function updateHint() {
      const pills = (list) => hint.replaceChildren(...list.map(([k, v]) => {
        const p = el('span', 'forge-pill');
        p.append(el('b', null, `[${k}]`), ` ${v}`);
        return p;
      }));
      if (held) pills([['HOLD', 'POUR'], ['← / →', 'FASTER / SLOWER'], ['SCROLL', '±5%'], ['ESC', 'PUT BACK']]);
      else if (knife) pills([['CLICK', 'CUT'], ['ESC', 'PUT BACK']]);
      else if (range) hint.textContent = `Range ${fmt(range.a)} – ${fmt(range.b)} · only this part plays and gets forged (Esc clears)`;
      else if (clips.length) {
        // krotkie pigulki zamiast zdania ucietego w polowie (reszta: tooltip klipu i "?")
        pills([...(deps.menu ? [['R-CLICK', 'MENU']] : []), ['R-DRAG', 'SELECT'], ['SHIFT + EDGE', 'STRETCH'], ['SCROLL', 'VOLUME'], ['CTRL + Z', 'UNDO'], ['R', 'REVERSE'], ['F', 'FIT']]);
      }
      else hint.textContent = 'Drag samples from the right onto the lanes';
    }

    function drawHead() {
      head.style.transform = `translateX(${Math.round(xOf(playhead))}px)`;
      timeEl.textContent = fmt(playhead);
    }

    const isSel = (c) => c === selected || picked.has(c);
    function drawClip(c) {
      const node = c.node;
      const px = pps();
      const lh = laneH();
      const len = dur(c);
      const w = Math.max(6, len * px);
      const left = (c.at - viewStart) * px;
      node.style.left = `${left}px`;
      node.style.width = `${w}px`;
      node.style.top = `${c.lane * lh + 6}px`;
      node.style.height = `${lh - 12}px`;
      node.classList.toggle('selected', isSel(c));
      node.classList.toggle('reversed', !!c.reverse);
      node.classList.toggle('stretched', rt(c) !== 1);
      const name = (c.reverse ? '◄ ' : '') + c.src.name + (rt(c) !== 1 ? `  ×${rt(c).toFixed(2)}` : '');
      c.label.textContent = c.gain ? `${name}  ${c.gain > 0 ? '+' : ''}${c.gain} dB` : name;

      // waveform + fade'y - rysujemy tylko widoczny kawalek klipu (przy zoomie klip bywa bardzo szeroki)
      const cv = c.canvas;
      const dpr = window.devicePixelRatio || 1;
      const v0 = clamp(-left, 0, w), v1 = clamp(lanesW() - left, v0, w);
      cv.style.left = `${v0 - 1}px`; // -1: od krawedzi ramki (border 1px), zeby nie wychodzil za prawy brzeg
      cv.style.width = `${Math.max(0, v1 - v0)}px`;
      const W = Math.max(1, Math.round((v1 - v0) * dpr)), H = Math.max(1, Math.round((lh - 12) * dpr));
      cv.width = W; cv.height = H;
      const g = cv.getContext('2d');
      g.fillStyle = css('--tree');
      g.fillRect(0, 0, W, H);
      const wet = drawLiquid(g, c, W, H, v0 * dpr, dpr);
      const ink = wet ? waveInk(c) : bg;
      const hl = ink === bg ? fg : contrast(ink, bg) > contrast(ink, fg) ? bg : fg; // to, co rysujemy na samej fali
      const tAt = (x) => ((v0 + x / dpr) / w) * len; // sekundy od poczatku klipu dla piksela canvasu
      const mid = H / 2;
      // pol wysokosci fali dowolnego klipu w chwili t0..t1 (sekundy na osi), z glosnoscia i fade'ami
      const heightAt = (k, t0, t1) => {
        const d1 = k.buf.getChannelData(0), d2 = k.buf.numberOfChannels > 1 ? k.buf.getChannelData(1) : null;
        const ksr = k.buf.sampleRate;
        let mx = 0;
        const a = Math.floor((k.start + (t0 - k.at) * rt(k)) * ksr), b = Math.min(d1.length, Math.floor((k.start + (t1 - k.at) * rt(k)) * ksr) + 1);
        for (let i = Math.max(0, a); i < b; i += Math.max(1, Math.floor((b - a) / 64))) {
          const v = Math.abs(d1[i]) + (d2 ? Math.abs(d2[i]) : 0);
          if (v > mx) mx = v;
        }
        if (d2) mx /= 2;
        const env = envAt(k, t0) / dbToLin(k.gain || 0);
        return Math.max(dpr, mx * (H / 2 - 2 * dpr) * Math.min(2, dbToLin(k.gain)) * (isFinite(env) ? env : 1));
      };
      const X = (t) => ((t / len) * w - v0) * dpr;
      const fd = fadesOf(c);
      // cross-fade: oba klipy maluja we wspolnym kawalku TO SAMO (obie fale naraz), wiec widac go
      // niezaleznie od tego, ktory klip lezy na wierzchu
      const xf = xfadesOf(c).map((o) => ({ ...o, x0: Math.max(0, X(o.a - c.at)), x1: Math.min(W, X(o.b - c.at)) })).filter((o) => o.x1 > o.x0);
      for (const o of xf) {
        g.fillStyle = fg;
        g.globalAlpha = 0.16;
        g.fillRect(o.x0, 0, o.x1 - o.x0, H);
        g.globalAlpha = 1;
      }
      for (let x = 0; x < W; x++) {
        const t0 = c.at + tAt(x), t1 = c.at + tAt(x + 1);
        const o = xf.find((q) => x >= q.x0 && x < q.x1);
        const own = heightAt(c, t0, t1);
        const other = o ? heightAt(o.x, t0, t1) : 0;
        const hi = Math.max(own, other);
        g.fillStyle = ink;
        g.fillRect(x, mid - hi, 1, hi * 2);
        if (o) { // tu graja oba: jasniejszy srodek
          const lo = Math.min(own, other);
          g.fillStyle = hl;
          g.globalAlpha = 0.45;
          g.fillRect(x, mid - lo, 1, lo * 2);
          g.globalAlpha = 1;
        }
      }
      // ciemny klin nad linia fade'u (wspolrzedne klipu przesuniete o widoczny poczatek); w cross-fadzie bez klina
      const autoIn = fd.fi > c.fadeIn + 1e-6, autoOut = fd.fo > c.fadeOut + 1e-6;
      g.fillStyle = bg;
      g.globalAlpha = 0.55;
      if (fd.fi > 0 && !autoIn) {
        g.beginPath(); g.moveTo(X(0), 0); g.lineTo(X(fd.fi), 0); g.lineTo(X(0), H); g.closePath(); g.fill();
      }
      if (fd.fo > 0 && !autoOut) {
        g.beginPath(); g.moveTo(X(len), 0); g.lineTo(X(len - fd.fo), 0); g.lineTo(X(len), H); g.closePath(); g.fill();
      }
      g.globalAlpha = 1;
      const line = (x0, x1) => {
        g.beginPath(); g.moveTo(x0, H); g.lineTo(x1, 0); g.stroke();
      };
      if (hl !== fg) { // ciemna fala: linia fade'u dostaje jasna obwodke
        g.strokeStyle = hl;
        g.lineWidth = 3 * dpr;
        if (fd.fi > 0 && !autoIn) line(X(0), X(fd.fi));
        if (fd.fo > 0 && !autoOut) line(X(len), X(len - fd.fo));
      }
      g.strokeStyle = fg;
      g.lineWidth = dpr;
      if (fd.fi > 0 && !autoIn) line(X(0), X(fd.fi));
      if (fd.fo > 0 && !autoOut) line(X(len), X(len - fd.fo));
      // cross-fade: wyrazny "X" (jeden schodzi, drugi wchodzi), przerywane brzegi i podpis
      for (const o of xf) {
        g.save();
        g.beginPath(); g.rect(o.x0, 0, o.x1 - o.x0, H); g.clip();
        const ramps = [];
        for (const k of [c, o.x]) {
          const kf = fadesOf(k), off = k.at - c.at;
          if (k.at < o.a - 1e-9) ramps.push([X(off + dur(k)), X(off + dur(k) - kf.fo)]); // wychodzacy
          else ramps.push([X(off), X(off + kf.fi)]); // wchodzacy
        }
        for (const [color, lw] of [[bg, 4 * dpr], [fg, 2 * dpr]]) {
          g.strokeStyle = color;
          g.lineWidth = lw;
          for (const r of ramps) line(r[0], r[1]);
        }
        g.lineWidth = 2 * dpr;
        g.setLineDash([3 * dpr, 3 * dpr]);
        for (const ex of [X(o.a - c.at), X(o.b - c.at)]) {
          g.beginPath(); g.moveTo(ex, 0); g.lineTo(ex, H); g.stroke();
        }
        g.setLineDash([]);
        g.font = `${12 * dpr}px ${css('--px') || 'monospace'}`;
        const tw = g.measureText('crossfade').width;
        if (tw + 60 * dpr < o.x1 - o.x0) {
          const cx = (o.x0 + o.x1) / 2;
          g.fillStyle = bg;
          g.fillRect(cx - tw / 2 - 4 * dpr, 2 * dpr, tw + 8 * dpr, 16 * dpr);
          g.fillStyle = fg;
          g.textBaseline = 'middle';
          g.fillText('crossfade', cx - tw / 2, 10 * dpr);
        }
        g.restore();
      }
      node.classList.toggle('xfade', fd.xfade);
      // nazwa klipu obok cross-fade'u, nie pod drugim klipem
      const inPx = overlapIn(c) * px, outPx = overlapOut(c) * px;
      const roomy = w - inPx - outPx >= 50;
      c.label.style.left = roomy && inPx ? `${inPx + 10}px` : '';
      c.label.style.maxWidth = roomy && (inPx || outPx) ? `${w - inPx - outPx - 20}px` : '';
      c.hIn.style.left = `${(c.fadeIn / len) * w - 1}px`;
      c.hOut.style.left = `${w - (c.fadeOut / len) * w - 1}px`;
      // czy klip byl przyciety (kreski na brzegach mowia: "tu jest jeszcze dzwiek")
      node.classList.toggle('cut-l', c.start > 0.0005);
      node.classList.toggle('cut-r', c.end < c.buf.duration - 0.0005);
      node.classList.toggle('wet', wet);
      node.classList.toggle('dark-wave', ink !== bg);
      const reads = `${c.src.name}, lane ${c.lane + 1}, ${c.at.toFixed(2)} to ${(c.at + len).toFixed(2)} seconds${isSel(c) ? ', selected' : ''}${wet ? `, potions: ${fxOf(c).map((p) => `${p.id} ${Math.round(p.mix * 100)}%`).join(', ')}` : ''}`;
      if (node.getAttribute('aria-label') !== reads) node.setAttribute('aria-label', reads);
      drawBadge(c, w);
      drawTail(c);
    }

    // ---------- mikstury na klipie ----------
    const PX = 3; // piksel warsztatu na ekranie
    const lerp = (a, b, t) => a + (b - a) * t;
    const potionInk = {};
    if (potionsOn) {
      for (const id of window.SKPotions.IDS) {
        const c = window.SKPotions.COLORS[id], m = window.SKPotionArt.mixColor;
        potionInk[id] = { main: m(c, '#ffffff', 0.12), dark: m(c, '#000000', 0.12), lite: m(c, '#ffffff', 0.6) };
      }
    }
    // Kolor fali na cieczy: zwykle kolor tla, ale gdy zlewa sie z mikstura (jasne motywy), taki, ktory ma co najmniej 3:1.
    const contrast = (a, b) => {
      const lum = (c) => {
        const v = window.SKPotionArt.rgb(c).map((x) => (x / 255 <= 0.03928 ? x / 255 / 12.92 : Math.pow((x / 255 + 0.055) / 1.055, 2.4)));
        return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
      };
      const x = lum(a), y = lum(b);
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    };
    const inkCache = new Map();
    function waveInk(c) {
      const ids = [...new Set(fxOf(c).map((p) => p.id))].sort(), tree = css('--tree'), key = [bg, fg, tree, ...ids].join();
      if (!inkCache.has(key)) {
        const on = ids.map((id) => potionInk[id].main);
        const least = (ink, list) => Math.min(...list.map((x) => contrast(ink, x)));
        inkCache.set(key, least(bg, on) >= 3 ? bg : [bg, fg, '#000000', '#ffffff'].sort((a, b) => least(b, [...on, tree]) - least(a, [...on, tree]))[0]);
      }
      return inkCache.get(key);
    }
    // ciecz w klipie: kazda mikstura to warstwa, wysokosc = procent (gdy razem > 100%, warstwy sie sciskaja)
    function drawLiquid(g, c, W, H, x0, dpr) {
      const fx = fxOf(c);
      if (!fx.length) return false;
      const S = PX * dpr, rows = Math.ceil(H / S), off = Math.floor(x0 / S), cols = Math.ceil((W + x0 - off * S) / S) + 1;
      const sum = fx.reduce((m, p) => m + p.mix, 0), k = rows / Math.max(1, sum);
      const art = document.createElement('canvas');
      art.width = cols; art.height = rows;
      const a = art.getContext('2d');
      const t = pour && pour.clips.includes(c) ? performance.now() / 160 : 0; // fala rusza sie tylko podczas lania
      for (let x = 0; x < cols; x++) {
        const wave = Math.sin((x + off) * 0.42 + t) * 0.9 + Math.sin((x + off) * 0.17 - t * 0.7) * 0.7;
        let y = rows, acc = 0;
        for (const p of fx) {
          acc += p.mix * k;
          const top = Math.round(rows - acc + (acc >= rows - 1 ? 0 : wave));
          const col = potionInk[p.id];
          for (let yy = Math.max(0, top); yy < y; yy++) {
            a.fillStyle = yy === top ? col.lite : BAYER[yy & 7][(x + off) & 7] < 0.72 ? col.main : col.dark;
            a.fillRect(x, yy, 1, 1);
          }
          y = Math.min(y, top);
        }
      }
      g.imageSmoothingEnabled = false;
      g.drawImage(art, off * S - x0, H - rows * S, cols * S, rows * S);
      return true;
    }
    // znaczek w rogu klipu: male fiolki; klik = co jest na klipie
    function drawBadge(c, w) {
      const list = potionsOn && !smallWin.matches ? c.fx || [] : []; // male okno: sam kolor na fali, lista pod prawym przyciskiem
      if (!list.length) {
        if (c.badge) { c.badge.remove(); c.badge = null; }
        return;
      }
      if (!c.badge) {
        const b = el('button', 'forge-badge');
        b.tabIndex = -1; // klawiatura: Enter na klipie otwiera to samo
        // mysz: klik otwiera liste, a przeciagniecie przesuwa klip (clipPointerDown) - na waskim klipie znaczek zajmuje cala powierzchnie
        b.addEventListener('dblclick', (e) => e.stopPropagation());
        b.addEventListener('click', (e) => { // detail 0: nacisniety programowo (czytnik ekranu)
          if (!e.detail && !held && !forging) toggleMix(c);
        });
        c.badge = b;
        c.node.append(b);
      }
      const tiny = w < 40; // waski klip: sama fiolka, wystaje poza brzegi
      c.badge.classList.toggle('tiny', tiny);
      const what = list.map((p) => `${cap(p.id)} ${Math.round(p.mix * 100)}%${p.on === false ? ' (off)' : ''}`).join(', ');
      if (c.badge.dataset.what !== what) {
        c.badge.dataset.what = what;
        c.badge.title = 'Click to change or wash off';
        c.badge.setAttribute('aria-label', `Potions on ${c.src.name}: ${what}`);
      }
      const few = w < 34 + list.length * 22, one = list.length === 1 && w > 80;
      const key = [...list.map((p) => p.id + (p.on === false ? '-' : '')), few, one && Math.round(list[0].mix * 100), fg, bg].join();
      if (c.badge.dataset.key === key) return;
      c.badge.dataset.key = key;
      c.badge.replaceChildren(...(few ? list.slice(-1) : list).map((p) => {
        const m = window.SKPotionArt.mini(p.id, fg);
        if (p.on === false) m.style.opacity = '0.35';
        return m;
      }));
      if (few && list.length > 1) c.badge.append(el('span', null, String(list.length)));
      else if (one) c.badge.append(el('span', null, `${Math.round(list[0].mix * 100)}%`));
    }
    // ogon: to, co wybrzmiewa za koncem klipu (rzadki dithering w kolorze ostatniej mikstury)
    function drawTail(c) {
      const tail = tailOf(c), px = pps(), wpx = tail * px;
      if (!(wpx >= PX * 2)) {
        if (c.tailEl) { c.tailEl.remove(); c.tailEl = null; }
        return;
      }
      if (!c.tailEl) {
        c.tailEl = el('canvas', 'forge-tail');
        c.node.append(c.tailEl);
      }
      const end = xOf(c.at + dur(c));
      const from = clamp(-end, 0, wpx), to = clamp(lanesW() - end, from, wpx); // tylko widoczna czesc
      const cols = Math.max(1, Math.floor((to - from) / PX)), rows = Math.max(1, Math.floor((laneH() - 12) / PX));
      const cv = c.tailEl;
      cv.width = cols; cv.height = rows;
      cv.style.left = `calc(100% + ${from}px)`;
      cv.style.width = `${cols * PX}px`;
      cv.style.height = `${rows * PX}px`;
      const g = cv.getContext('2d'), buf = c.wet.buf, sr = buf.sampleRate;
      const L = buf.getChannelData(0), R = buf.getChannelData(1), o = buf.length - tail * sr, gain = Math.min(2, dbToLin(c.gain));
      const fx = fxOf(c);
      g.fillStyle = potionInk[fx[fx.length - 1].id].main;
      for (let x = 0; x < cols; x++) {
        const a = Math.max(0, Math.floor(o + ((from + x * PX) / px) * sr)), b = Math.min(buf.length, Math.ceil(o + ((from + (x + 1) * PX) / px) * sr));
        let mx = 0;
        for (let i = a; i < b; i += Math.max(1, Math.floor((b - a) / 48))) mx = Math.max(mx, Math.abs(L[i]), Math.abs(R[i]));
        const h = Math.sqrt(mx * gain) * rows * 0.5; // pierwiastek: cichy ogon tez widac
        for (let y = 0; y < rows; y++) if (Math.abs(y + 0.5 - rows / 2) <= Math.max(0.6, h) && BAYER[y & 7][x & 7] < 0.5) g.fillRect(x, y, 1, 1);
      }
    }

    function render() {
      if (!visible) return;
      drawRuler();
      drawRange();
      for (const c of clips) drawClip(c);
      drawHead();
      syncTabStop();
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
      paintCabinet();
      paintScene();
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
      node.title = 'Drag = move · edges = trim · Shift + edge = stretch · top corners = fade · scroll = volume · double-click = render in place · right-click = more · R = reverse · Ctrl/Shift + click = select more · right-drag = box select · drag out of the app = WAV · Del = remove';
      c.node = node;
      node.setAttribute('role', 'group');
      node.setAttribute('aria-roledescription', 'clip');
      node.addEventListener('focus', () => { if (!isSel(c)) select(c); });
      lanesEl.append(node);
      node.addEventListener('pointerdown', (e) => clipPointerDown(e, c));
      node.addEventListener('wheel', (e) => {
        if (held) return potionWheel(e, c);
        if (e.ctrlKey || e.metaKey || e.shiftKey) return onWheelZoom(e); // Ctrl + kolko = zoom, Shift = przewijanie
        e.preventDefault();
        const steps = Math.max(1, Math.round(Math.abs(e.deltaY) / 100)); // 1 dB na zabek kolka
        c.gain = clamp(c.gain + (e.deltaY < 0 ? steps : -steps), -36, 12);
        if (!isSel(c)) select(c);
        drawLane(c);
        commit(`Volume of ${c.src.name}`, { key: `gain${c.id}` });
        restartIfPlaying();
      }, { passive: false });
      node.addEventListener('dblclick', () => { if (!held && !knife) renderInPlace(isSel(c) ? chosen() : [c]); });
      // prawy klik: menu klipu (otwiera je startMarquee, gdy mysz nie ruszyla); tu tylko klawisz menu / Shift + F10
      node.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if (e.button === 2) return;
        const r = node.getBoundingClientRect();
        clipMenu(c, r.left + 12, r.top + 12);
      });
      // blisko brzegu: uchwyt fade'u nad nim robi sie duzy i czytelny
      node.addEventListener('pointermove', (e) => {
        if (e.buttons) return;
        const r = node.getBoundingClientRect();
        const ox = e.clientX - r.left;
        node.classList.toggle('near-l', ox < NEAR);
        node.classList.toggle('near-r', r.width - ox < NEAR);
      });
      node.addEventListener('pointerleave', () => node.classList.remove('near-l', 'near-r'));
    }

    const byTime = () => [...clips].sort((a, b) => a.at - b.at || a.lane - b.lane);
    // Tab zatrzymuje sie na jednym klipie (zaznaczonym albo pierwszym), dalej strzalki
    function syncTabStop() {
      const stopAt = selected || byTime()[0];
      for (const c of clips) c.node.tabIndex = c === stopAt ? 0 : -1;
    }
    function stepClip(c, k) {
      const list = byTime();
      let to = null;
      if (k === 'ArrowLeft' || k === 'ArrowRight') to = list[list.indexOf(c) + (k === 'ArrowRight' ? 1 : -1)];
      else {
        const dir = k === 'ArrowDown' ? 1 : -1, mid = (x) => x.at + dur(x) / 2;
        for (let l = c.lane + dir; l >= 0 && l < LANES && !to; l += dir) to = list.filter((x) => x.lane === l).sort((a, b) => Math.abs(mid(a) - mid(c)) - Math.abs(mid(b) - mid(c)))[0];
      }
      if (!to) return;
      if (userZoom && (to.at >= viewEnd() || to.at + dur(to) <= viewStart)) {
        viewStart = Math.max(0, to.at - viewDur * 0.1);
        render();
      }
      select(to);
      to.node.focus();
    }
    let keyNav = false; // ostatnio klawiatura (Tab), nie mysz
    window.addEventListener('keydown', (e) => { if (e.key === 'Tab') keyNav = true; }, true);
    window.addEventListener('pointerdown', () => { keyNav = false; }, true);

    function paintSelection() {
      syncTabStop();
      for (const x of clips) x.node.classList.toggle('selected', isSel(x));
    }
    // mode: 'toggle' (Ctrl/Cmd) albo 'range' (Shift: wszystko w czasie miedzy klipami)
    function select(c, mode) {
      if (mode === 'toggle') {
        if (!picked.size && selected && selected !== c) picked.add(selected);
        if (picked.has(c)) picked.delete(c);
        else picked.add(c);
        selected = picked.has(c) ? c : [...picked].pop() || null;
        if (picked.size < 2) picked.clear();
      } else if (mode === 'range' && selected && selected !== c) {
        const a = Math.min(selected.at, c.at), b = Math.max(selected.at + dur(selected), c.at + dur(c));
        picked.clear();
        for (const x of clips) if (x.at < b && x.at + dur(x) > a) picked.add(x);
        selected = c;
      } else {
        if (!picked.has(c)) picked.clear();
        selected = c;
      }
      paintSelection();
      if (selected) drawClip(selected);
    }
    // zaznaczone klipy (jeden albo kilka)
    function chosen() {
      return picked.size ? clips.filter((x) => picked.has(x)) : selected ? [selected] : [];
    }

    function removeClips(list) {
      const focused = list.some((c) => c.node.contains(document.activeElement));
      for (const c of list) {
        c.node.remove();
        picked.delete(c);
        if (selected === c) selected = null;
      }
      clips = clips.filter((x) => !list.includes(x));
      if (picked.size < 2) picked.clear();
      changed();
      restartIfPlaying();
      if (focused && clips.length) byTime()[0].node.focus(); // klawiatura nie gubi miejsca
    }
    const namesOf = (list) => (list.length === 1 ? list[0].src.name : `${list.length} clips`);

    // ---------- historia: jedno Ctrl+Z na wszystko ----------
    // Migawka = klipy na sciezkach z ich ustawieniami. Po kazdej zmianie commit() porownuje ja z poprzednia.
    const CLIP_PROPS = ['src', 'start', 'end', 'at', 'lane', 'gain', 'fadeIn', 'fadeOut', 'reverse', 'rate', 'buf'];
    const undoStack = [], redoStack = []; // { label, key, t, withRange, before, after }
    let present = { range: null, items: [] };
    const takeSnap = () => ({ range: range && { ...range }, items: clips.map((c) => ({ c, p: CLIP_PROPS.map((k) => c[k]), fx: copyFx(c) })) });
    const sameSnap = (a, b) => a.items.length === b.items.length && a.items.every((x, i) => {
      const y = b.items[i];
      return x.c === y.c && x.p.every((v, k) => v === y.p[k]) && JSON.stringify(x.fx) === JSON.stringify(y.fx);
    });
    // key: kolejne drobne zmiany tego samego rodzaju (zabki kolka) skladaja sie w jeden krok
    function commit(label, { key = '', withRange = false } = {}) {
      const next = takeSnap();
      if (sameSnap(present, next)) {
        present = next;
        return null;
      }
      const t = performance.now();
      let step = undoStack[undoStack.length - 1];
      if (key && step && step.key === key && t - step.t < 1200 && !redoStack.length) Object.assign(step, { after: next, t, label });
      else {
        step = { label, key, t, withRange, before: present, after: next };
        undoStack.push(step);
        if (undoStack.length > 80) undoStack.shift();
      }
      redoStack.length = 0;
      present = next;
      return step;
    }
    function applySnap(snap, withRange) {
      closeMix();
      const keep = new Set(snap.items.map((x) => x.c));
      for (const c of clips) if (!keep.has(c)) c.node.remove();
      clips = snap.items.map(({ c, p, fx }) => {
        CLIP_PROPS.forEach((k, i) => { c[k] = p[i]; });
        c.fx = fx.map((x) => ({ ...x }));
        c.node.style.visibility = '';
        if (c.node.parentNode !== lanesEl) lanesEl.append(c.node);
        return c;
      });
      if (withRange) range = snap.range && { ...snap.range };
      if (selected && !keep.has(selected)) selected = null;
      for (const c of [...picked]) if (!keep.has(c)) picked.delete(c);
      if (picked.size < 2) picked.clear();
      present = takeSnap();
      changed();
      restartIfPlaying();
    }
    // w trakcie przeciagania, lania i kucia historia stoi
    const midEdit = () => forging || !!pour || !!document.body.dataset.forgeDrag || document.body.classList.contains('forge-marquee-on');
    function undo() {
      if (midEdit()) return;
      commit('Last change'); // nic niezapisanego nie moze zginac
      const step = undoStack.pop();
      if (!step) return deps.toast('Nothing to undo.');
      redoStack.push(step);
      stopAudition();
      applySnap(step.before, step.withRange);
      deps.toast(`Undone: ${step.label}.`, false, { icon: 'loop', label: 'Redo', onClick: redo });
    }
    function redo() {
      if (midEdit()) return;
      const step = redoStack.pop();
      if (!step) return deps.toast('Nothing to redo.');
      undoStack.push(step);
      stopAudition();
      applySnap(step.after, step.withRange);
      deps.toast(`Redone: ${step.label}.`);
    }
    // "Undo" w komunikacie: jesli od tamtej pory cos sie zmienilo, wracaja tylko usuniete klipy
    function bringBack(step) {
      if (midEdit()) return;
      if (undoStack[undoStack.length - 1] === step) return undo();
      const missing = step.before.items.filter((x) => !clips.includes(x.c));
      if (!missing.length) return;
      applySnap({ range, items: [...takeSnap().items, ...missing] }, false);
      present = { range, items: present.items.filter((x) => !missing.some((m) => m.c === x.c)) };
      commit(`Bring back ${namesOf(missing.map((x) => x.c))}`);
    }
    function deleteClips(list) {
      if (!list.length) return;
      const name = namesOf(list);
      removeClips(list);
      const step = commit(`Delete ${name}`);
      deps.toast(`${name} deleted.`, false, { icon: 'loop', label: 'Undo', onClick: () => bringBack(step) });
    }

    // R: odwrocenie klipu (dzwiek od tylu). Bufor odwracamy w pamieci, zapis i drag-out robi to samo w main.js.
    const mirrored = new WeakMap(); // bufor <-> jego odwrocona kopia
    function reverseBuffer(buf) {
      if (mirrored.has(buf)) return mirrored.get(buf);
      const out = audioCtx().createBuffer(buf.numberOfChannels, buf.length, buf.sampleRate);
      for (let ch = 0; ch < buf.numberOfChannels; ch++) out.copyToChannel(buf.getChannelData(ch).slice().reverse(), ch);
      mirrored.set(buf, out);
      mirrored.set(out, buf);
      return out;
    }
    function reverseClips(list) {
      if (!list.length) return deps.toast('Click a clip first, then press R to reverse it.');
      for (const c of list) {
        const d = c.buf.duration;
        c.buf = reverseBuffer(c.buf);
        [c.start, c.end] = [Math.max(0, d - c.end), Math.min(d, d - c.start)];
        c.reverse = !c.reverse;
        drawLane(c);
        c.node.classList.remove('just-cut');
        void c.node.offsetWidth;
        c.node.classList.add('just-cut');
      }
      commit(`Reverse ${namesOf(list)}`);
      restartIfPlaying();
    }

    // klipy wyciagniete poza Forge -> natywny drag pliku WAV (miks samych tych klipow)
    function dragClipsOut(list) {
      if (!deps.drag || !list.length) return;
      stop();
      const t0 = Math.min(...list.map((c) => c.at));
      deps.drag({
        name: list.length === 1 ? list[0].src.name.replace(/^Voice: /, 'Voice ') : `Forged clips ${String(forgeCount).padStart(2, '0')}`,
        clips: list.map((c) => clipReq(c, t0)),
      });
    }
    // czy kursor wyszedl poza Forge (sciezki + lista) - wtedy klip / sampel wychodzi z appki
    function outsideForge(ev) {
      const r = root.getBoundingClientRect();
      return ev.clientX < r.left - OUT_MARGIN || ev.clientX > r.right + OUT_MARGIN || ev.clientY < r.top - OUT_MARGIN || ev.clientY > r.bottom + OUT_MARGIN
        || ev.clientX < 0 || ev.clientY < 0 || ev.clientX > window.innerWidth || ev.clientY > window.innerHeight;
    }

    function changed() {
      syncWet();
      if (range && (range.whole || rangeStale)) fitRange();
      fitView();
      render();
      if (!pour) dockCabinet();
      if (mixFor && !clips.includes(mixFor.clip)) closeMix();
      deps.onChange();
    }

    function restartIfPlaying() {
      syncWet();
      if (playing || playWait) {
        stop(!clips.length);
        if (clips.length) play();
      }
    }

    async function addClip(src, at, lane, extra = {}, step = {}) {
      let buf;
      try {
        buf = await loadBuffer(src.path);
      } catch {
        deps.toast(`Can't read ${src.name}.`, true);
        return null;
      }
      const c = { id: nextId++, src, buf, start: 0, end: buf.duration, at: Math.max(0, at), lane, gain: 0, fadeIn: 0, fadeOut: 0, fx: [], ...extra };
      clips.push(c);
      makeClipNode(c);
      selected = c;
      changed();
      if (step) commit(step.label || `Add ${src.name}`, step);
      return c;
    }

    // przesuwanie / przycinanie / fade
    function clipPointerDown(e, c) {
      if (e.button !== 0 || forging || knife || held) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.ctrlKey || e.metaKey) return select(c, 'toggle');
      if (e.shiftKey) {
        const rr = c.node.getBoundingClientRect(), ex = e.clientX - rr.left, ed = Math.min(EDGE, rr.width / 4);
        const onEdge = e.target === c.trimL || e.target === c.trimR || ex < ed || rr.width - ex < ed;
        if (!onEdge) return select(c, 'range');
      }
      const wasGroup = picked.has(c) && picked.size > 1;
      select(c);
      const rect = c.node.getBoundingClientRect();
      const ox = e.clientX - rect.left, oy = e.clientY - rect.top;
      // strefy brzegow: nie wiecej niz cwierc klipu, zeby krotki klip dalo sie tez przesunac
      const edge = Math.min(EDGE, rect.width / 4), corner = Math.min(CORNER, rect.width / 3);
      let mode = 'move';
      const onBadge = !!c.badge && c.badge.contains(e.target);
      if (onBadge) mode = 'move';
      else if (e.target === c.hIn) mode = 'fadeIn';
      else if (e.target === c.hOut) mode = 'fadeOut';
      else if (e.target === c.trimL) mode = 'trimL';
      else if (e.target === c.trimR) mode = 'trimR';
      else if (oy < corner && ox < corner) mode = 'fadeIn';
      else if (oy < corner && rect.width - ox < corner) mode = 'fadeOut';
      else if (ox < edge) mode = 'trimL';
      else if (rect.width - ox < edge) mode = 'trimR';
      if (e.shiftKey && !onBadge) mode = ox < rect.width / 2 ? 'stretchL' : 'stretchR';
      const start = { x: e.clientX, at: c.at, s: c.start, e: c.end, lane: c.lane, fi: c.fadeIn, fo: c.fadeOut, r: rt(c) };
      // przesuwanie: cala zaznaczona grupa razem
      const group = mode === 'move' && wasGroup ? chosen() : [c];
      const from = new Map(group.map((x) => [x, { at: x.at, lane: x.lane }]));
      const minAt = Math.min(...group.map((x) => x.at));
      const minLane = Math.min(...group.map((x) => x.lane)), maxLane = Math.max(...group.map((x) => x.lane));
      let moved = false;
      document.body.classList.add('forge-dragging');
      document.body.dataset.forgeDrag = mode;
      c.node.setPointerCapture(e.pointerId);
      const restore = () => {
        for (const [x, p] of from) Object.assign(x, p);
      };
      const cleanup = () => {
        c.node.removeEventListener('pointermove', onMove);
        c.node.removeEventListener('pointerup', onUp);
        c.node.removeEventListener('pointercancel', onUp);
        try { c.node.releasePointerCapture(e.pointerId); } catch {}
        for (const x of group) x.node.classList.remove('to-trash', 'leaving');
        setTrashOpen(false);
        document.body.classList.remove('forge-dragging');
        delete document.body.dataset.forgeDrag;
      };
      const onMove = (ev) => {
        const dt = (ev.clientX - start.x) / pps();
        if (Math.abs(ev.clientX - start.x) > 2 || Math.abs(ev.clientY - e.clientY) > 2) moved = true;
        const len = start.e - start.s;
        if (mode === 'move') {
          // poza Forge: klip(y) wychodza z appki jako plik WAV
          if (moved && outsideForge(ev)) {
            restore();
            cleanup();
            render();
            return dragClipsOut(group);
          }
          const shift = Math.max(snapTime(start.at + dt, c) - start.at, -minAt);
          const dl = clamp(laneAtY(ev.clientY) - start.lane, -minLane, LANES - 1 - maxLane);
          for (const [x, p] of from) {
            x.at = Math.max(0, p.at + shift);
            x.lane = p.lane + dl;
          }
          const over = overTrash(ev);
          for (const x of group) {
            x.node.classList.toggle('to-trash', over);
            if (x !== c) drawClip(x);
          }
          redrawLanes(group, from);
          setTrashOpen(over);
        } else if (mode === 'trimL') {
          // przesuniecie na osi * tempo = przesuniecie w pliku
          const d = clamp(dt * start.r, -start.s, len - MIN_LEN);
          const d2 = Math.max(d, -start.at * start.r);
          c.start = start.s + d2;
          c.at = start.at + d2 / start.r;
        } else if (mode === 'trimR') {
          c.end = clamp(start.e + dt * start.r, start.s + MIN_LEN, c.buf.duration);
        } else if (mode === 'stretchR' || mode === 'stretchL') {
          // ten sam kawalek dzwieku, inna dlugosc na osi; lewy brzeg rozciaga w lewo (prawy koniec stoi)
          const d0 = len / start.r;
          const nd = mode === 'stretchR' ? d0 + dt : d0 - Math.max(dt, -start.at);
          let r = clamp(len / Math.max(MIN_LEN, nd), RATE_MIN, RATE_MAX);
          if (Math.abs(r - 1) < 0.015) r = 1; // przyciaganie do oryginalu
          c.rate = r;
          if (mode === 'stretchL') c.at = Math.max(0, start.at + d0 - len / r);
          c.fadeIn = start.fi * (start.r / r);
          c.fadeOut = start.fo * (start.r / r);
        } else if (mode === 'fadeIn') {
          c.fadeIn = clamp(start.fi + dt, 0, len - c.fadeOut);
        } else if (mode === 'fadeOut') {
          c.fadeOut = clamp(start.fo - dt, 0, len - c.fadeIn);
        }
        const l = dur(c);
        c.fadeIn = Math.min(c.fadeIn, l);
        c.fadeOut = Math.min(c.fadeOut, l - c.fadeIn);
        drawClip(c);
        if (mode !== 'move') redrawLanes([c], from);
      };
      const onUp = (ev) => {
        const trash = mode === 'move' && ev && ev.type === 'pointerup' && overTrash(ev);
        cleanup();
        if (trash) {
          restore();
          return throwAway(group);
        }
        if (!moved && onBadge && ev && ev.type === 'pointerup') toggleMix(c);
        if (!moved && wasGroup) { // klik (bez ruchu) w klip z grupy = tylko ten klip
          picked.clear();
          select(c);
        }
        if (moved) {
          changed();
          commit(`${{ move: 'Move', trimL: 'Trim', trimR: 'Trim', stretchL: 'Stretch', stretchR: 'Stretch' }[mode] || 'Fade'} ${namesOf(group)}`);
          restartIfPlaying();
        }
      };
      c.node.addEventListener('pointermove', onMove);
      c.node.addEventListener('pointerup', onUp);
      c.node.addEventListener('pointercancel', onUp);
    }

    // klip i sasiedzi na jego sciezce (w cross-fadzie rysuja tez jego fale)
    function drawLane(c) {
      for (const x of clips) if (x.lane === c.lane) drawClip(x);
    }

    // Klipy spoza listy (zaznaczenie z fali, wiersz z ogrodu): pt = miejsce upuszczenia, albo bez pt:
    // pierwsza pusta sciezka od zera, a gdy wszystkie zajete - za koncem najkrotszej.
    async function addClips(items, pt = null) {
      const p = pt ? { at: timeAtX(pt.clientX), lane: laneAtY(pt.clientY) } : null;
      const step = { key: `add${nextId}`, label: items.length === 1 ? `Add ${items[0].src.name}` : `Add ${items.length} clips` };
      for (let i = 0; i < items.length; i++) {
        const { src, start, end, fadeIn = 0, fadeOut = 0 } = items[i];
        const ends = Array.from({ length: LANES }, (_, l) => clips.reduce((m, c) => (c.lane === l ? Math.max(m, c.at + dur(c)) : m), 0));
        const lane = p ? (p.lane + i) % LANES : ends.indexOf(Math.min(...ends));
        const at = p ? (i < LANES ? p.at : ends[lane]) : ends[lane];
        const c = await addClip(src, at, lane, start != null ? { start, end, fadeIn, fadeOut } : {}, step);
        if (c && c.end > c.buf.duration) {
          c.end = c.buf.duration;
          drawLane(c);
          commit(step.label, step);
        }
      }
    }
    // podswietla sciezke pod kursorem (przeciaganie z reszty aplikacji); false = kursor poza sciezkami
    function hoverLane(pt) {
      const r = pt && lanesEl.getBoundingClientRect();
      const over = !!pt && pt.clientX >= r.left && pt.clientX <= r.right && pt.clientY >= r.top && pt.clientY <= r.bottom;
      laneEls.forEach((l, i) => l.classList.toggle('hover', over && i === laneAtY(pt.clientY)));
      return over;
    }

    // klipy na sciezkach, ktorych dotyczy zmiana (cross-fade sasiadow sie zmienia)
    function redrawLanes(group, from) {
      const lanes = new Set();
      for (const x of group) lanes.add(x.lane);
      for (const p of from.values()) lanes.add(p.lane);
      for (const x of clips) if (lanes.has(x.lane) && !group.includes(x)) drawClip(x);
    }

    // przyciaganie klipu do 0, do krawedzi innych klipow i do zakresu (8 px)
    function snapTime(t, self) {
      const tol = 8 / pps();
      const len = dur(self);
      const marks = [0];
      if (range) marks.push(range.a, range.b);
      for (const c of clips) if (c !== self) marks.push(c.at, c.at + dur(c));
      let best = t, bestD = tol;
      for (const m of marks) {
        if (Math.abs(t - m) < bestD) { best = m; bestD = Math.abs(t - m); }
        if (Math.abs(t + len - m) < bestD) { best = m - len; bestD = Math.abs(t + len - m); }
      }
      return best;
    }

    function deselect() {
      selected = null;
      picked.clear();
      for (const c of clips) c.node.classList.remove('selected');
    }

    function seekTo(t) {
      playhead = clamp(t, 0, viewEnd());
      if (playing) {
        stop();
        play();
      } else drawHead();
    }

    // prawy przycisk + przeciagniecie = zaznaczanie prostokatem (jak na pulpicie), ramka z "mrowkami".
    // Ctrl / Shift dodaje do juz zaznaczonych. Sam prawy klik w puste miejsce = odznacza.
    const marquee = el('div', 'forge-marquee');
    marquee.hidden = true;
    lanesEl.append(marquee);
    let marqueeCount = 0, cutCount = 0; // ile razy zaznaczono prostokatem 2+ klipy (samouczek)
    function startMarquee(e) {
      e.preventDefault();
      e.stopPropagation();
      stopAudition();
      const box = lanesEl.getBoundingClientRect();
      const sx = clamp(e.clientX - box.left, 0, box.width), sy = clamp(e.clientY - box.top, 0, box.height);
      const additive = e.ctrlKey || e.metaKey || e.shiftKey;
      const base = additive ? chosen() : [];
      let moved = false;
      lanesEl.setPointerCapture(e.pointerId);
      document.body.classList.add('forge-marquee-on');
      const onMove = (ev) => {
        const x = clamp(ev.clientX - box.left, 0, box.width), y = clamp(ev.clientY - box.top, 0, box.height);
        if (!moved && Math.hypot(x - sx, y - sy) < 4) return;
        moved = true;
        const a = { l: Math.min(sx, x), t: Math.min(sy, y), r: Math.max(sx, x), b: Math.max(sy, y) };
        marquee.hidden = false;
        Object.assign(marquee.style, { left: `${a.l}px`, top: `${a.t}px`, width: `${a.r - a.l}px`, height: `${a.b - a.t}px` });
        const hits = clips.filter((c) => {
          const r = c.node.getBoundingClientRect();
          const L = r.left - box.left, T = r.top - box.top;
          return L < a.r && L + r.width > a.l && T < a.b && T + r.height > a.t;
        });
        picked.clear();
        for (const c of [...base, ...hits]) picked.add(c);
        selected = hits[hits.length - 1] || base[base.length - 1] || null;
        if (picked.size < 2) picked.clear();
        paintSelection();
      };
      const onUp = () => {
        lanesEl.removeEventListener('pointermove', onMove);
        lanesEl.removeEventListener('pointerup', onUp);
        lanesEl.removeEventListener('pointercancel', onUp);
        try { lanesEl.releasePointerCapture(e.pointerId); } catch {}
        document.body.classList.remove('forge-marquee-on');
        marquee.hidden = true;
        if (!moved && !additive) {
          const c = clipAt(e);
          if (c) clipMenu(c, e.clientX, e.clientY);
          else deselect();
        }
        if (moved && picked.size > 1) {
          marqueeCount++;
          hint.textContent = `${picked.size} clips selected – drag one to move them all · Del removes them · R reverses them`;
        }
      };
      lanesEl.addEventListener('pointermove', onMove);
      lanesEl.addEventListener('pointerup', onUp);
      lanesEl.addEventListener('pointercancel', onUp);
    }
    lanesEl.addEventListener('contextmenu', (e) => e.preventDefault());

    // klik w pusta sciezke = playhead
    lanesEl.addEventListener('pointerdown', (e) => {
      if (held) return;
      if (e.button === 2 && !forging && !knife) return startMarquee(e);
      if (e.button !== 0 || forging) return;
      deselect();
      seekTo(timeAtX(e.clientX));
    });
    // kolko nad pusta sciezka albo linijka = zoom (nad klipem kolko to glosnosc klipu)
    lanesEl.addEventListener('wheel', (e) => {
      if (e.target.closest && e.target.closest('.forge-clip')) return;
      onWheelZoom(e);
    }, { passive: false });
    ruler.addEventListener('wheel', onWheelZoom, { passive: false });

    // linijka: klik = playhead, przeciagniecie = zakres, dwuklik = bez zakresu
    ruler.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || forging) return;
      e.preventDefault();
      const t0 = clamp(timeAtX(e.clientX), 0, viewEnd());
      const sx = e.clientX;
      let dragging = false;
      ruler.setPointerCapture(e.pointerId);
      const onMove = (ev) => {
        if (!dragging && Math.abs(ev.clientX - sx) < 4) return;
        dragging = true;
        const t1 = clamp(timeAtX(ev.clientX), 0, viewEnd());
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
          const raw = { a: range.a, b: range.b }, snapped = snapToSound(raw.a, raw.b);
          if (snapped) range = { ...snapped, raw };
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

    const listPicked = new Map(); // sciezka -> src (Ctrl / Shift + klik na liscie)
    let listAnchor = null;
    function itemNode(src) {
      const li = el('li', 'forge-item' + (listPicked.has(src.path) ? ' picked' : ''));
      li.dataset.path = src.path;
      li.append(el('span', 'forge-item-name', src.name), el('span', 'forge-item-sub', src.sub));
      li.title = 'Click to listen · drag onto a lane, or out of the app · Ctrl/Shift + click = select more';
      li.addEventListener('pointerdown', (e) => itemPointerDown(e, src, li));
      if (deps.menu) li.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        deps.menu(e.clientX, e.clientY, [deps.revealItem(src.path)]);
      });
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
        if (q) {
          list.append(el('li', 'forge-none', 'Nothing matches.'));
          return;
        }
        // pusty Forge: od razu droga do dzwiekow, nie tylko opis
        const none = el('li', 'forge-none', 'No sounds to forge yet. Free sounds from the garden and your Library folders show up here.');
        const btns = el('div', 'forge-none-btns');
        if (deps.getSounds) {
          const get = el('button', 'btn-primary forge-none-get', 'Get free sounds');
          get.addEventListener('click', () => deps.getSounds());
          btns.append(get);
        }
        if (deps.addFolder) {
          const add = el('button', 'btn-ghost forge-none-add', 'Add a folder');
          add.addEventListener('click', () => deps.addFolder());
          btns.append(add);
        }
        none.append(btns);
        list.append(none);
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

    function paintListPicked() {
      for (const li of list.querySelectorAll('.forge-item')) li.classList.toggle('picked', listPicked.has(li.dataset.path));
    }
    // Ctrl = dodaj / odejmij, Shift = zakres w kolejnosci listy (po filtrze)
    function pickInList(e, src) {
      if (e.shiftKey && listAnchor) {
        const order = entries.filter((x) => x.src).map((x) => x.src);
        const a = order.findIndex((s) => s.path === listAnchor), b = order.findIndex((s) => s.path === src.path);
        if (a >= 0 && b >= 0) {
          if (!(e.ctrlKey || e.metaKey)) listPicked.clear();
          for (const s of order.slice(Math.min(a, b), Math.max(a, b) + 1)) listPicked.set(s.path, s);
        }
      } else if (listPicked.has(src.path)) listPicked.delete(src.path);
      else listPicked.set(src.path, src);
      listAnchor = src.path;
      paintListPicked();
    }

    // przeciaganie sampla z listy na sciezke (wlasny "duszek", bez natywnego DnD);
    // poza Forge = natywny drag pliku do DAW / folderu
    function itemPointerDown(e, src, li) {
      if (e.button !== 0 || forging) return;
      e.preventDefault();
      if (e.ctrlKey || e.metaKey || e.shiftKey) return pickInList(e, src);
      sourceDrag(e, listPicked.size > 1 && listPicked.has(src.path) ? [...listPicked.values()] : [src], li, () => {
        if (listPicked.size) {
          listPicked.clear();
          paintListPicked();
        }
        listAnchor = src.path;
        auditionSource(src, li);
      });
    }

    // wspolne dla listy SAMPLES i plikow z VOICE: klik / upuszczenie na sciezce / wyjscie z appki
    function sourceDrag(e, srcs, node, onClick) {
      const sx = e.clientX, sy = e.clientY;
      let ghost = null;
      try { node.setPointerCapture(e.pointerId); } catch {}
      const done = () => {
        node.removeEventListener('pointermove', onMove);
        node.removeEventListener('pointerup', onUp);
        node.removeEventListener('pointercancel', onCancel);
        try { node.releasePointerCapture(e.pointerId); } catch {}
        laneEls.forEach((l) => l.classList.remove('hover'));
        document.body.classList.remove('forge-dragging');
        if (ghost) ghost.remove();
      };
      const onMove = (ev) => {
        if (!ghost && Math.hypot(ev.clientX - sx, ev.clientY - sy) > 4) {
          ghost = el('div', 'forge-ghost', srcs.length > 1 ? `${srcs.length} samples` : srcs[0].name);
          document.body.append(ghost);
          document.body.classList.add('forge-dragging');
        }
        if (!ghost) return;
        if (outsideForge(ev)) {
          done();
          if (srcs.length > 1 && deps.dragFiles) deps.dragFiles(srcs.map((s) => s.path));
          else if (deps.dragFile) deps.dragFile(srcs[0].path);
          return;
        }
        ghost.style.transform = `translate(${ev.clientX + 10}px, ${ev.clientY + 8}px)`;
        const r = lanesEl.getBoundingClientRect();
        const over = ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
        laneEls.forEach((l, i) => l.classList.toggle('hover', over && i === laneAtY(ev.clientY)));
      };
      const onUp = (ev) => {
        const wasDrag = !!ghost;
        done();
        if (!wasDrag) return onClick && onClick();
        const r = lanesEl.getBoundingClientRect();
        if (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) return;
        dropSources(srcs, timeAtX(ev.clientX), laneAtY(ev.clientY));
      };
      const onCancel = () => done();
      node.addEventListener('pointermove', onMove);
      node.addEventListener('pointerup', onUp);
      node.addEventListener('pointercancel', onCancel);
    }

    // kilka sampli naraz: kazdy na kolejnej sciezce (warstwy); piaty i dalsze - za poprzednimi
    async function dropSources(srcs, at, lane) {
      const ends = new Array(LANES).fill(at);
      let last = null;
      for (let i = 0; i < srcs.length; i++) {
        const l = (lane + i) % LANES;
        const c = await addClip(srcs[i], i < LANES ? at : ends[l], l);
        if (c) {
          ends[l] = c.at + dur(c);
          last = c;
        }
      }
      if (srcs.length > 1) {
        picked.clear();
        for (const c of clips.slice(-srcs.length)) picked.add(c);
        selected = last;
        paintSelection();
      }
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
      stopAudition();
      setClips([]);
      range = null;
      changed();
      const step = commit('Clear lanes', { withRange: true });
      deps.toast('Lanes cleared.', false, { icon: 'loop', label: 'Undo', onClick: () => bringBack(step) });
    });

    playBtn.addEventListener('click', togglePlay);

    // ---------- FORGE! ----------
    anvilBtn.addEventListener('mouseenter', () => paintAnvil(true));
    anvilBtn.addEventListener('mouseleave', () => paintAnvil(false));
    anvilBtn.addEventListener('click', () => {
      if (forging) return;
      if (!clips.length) return deps.toast('Drop some samples on the lanes first.');
      if (!inRange()) {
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

      box.append(el('p', 'forge-dialog-note', 'After forging you can add it to the garden, open it in your Library or drag it straight out.'));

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
        const name = nameIn.value.trim();
        if (!name) {
          err.textContent = 'Give the sound a name.';
          err.hidden = false;
          return;
        }
        close();
        forgeNow(name);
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
    function mixRequest(name) {
      const req = {
        name,
        clips: clips.map((c) => clipReq(c)),
      };
      if (range) req.range = { start: range.a, end: range.b };
      return req;
    }

    // klik albo klawisz w trakcie animacji: wszystko konczy sie od razu, dalej bez animacji
    const fxOn = () => !reducedMotion && !skipFx;
    function skipForgeFx() {
      if (!forging || skipFx) return;
      skipFx = true;
      for (const a of root.getAnimations({ subtree: true })) {
        try { a.finish(); } catch {}
      }
    }
    root.addEventListener('pointerdown', () => {
      if (forging) skipForgeFx();
    }, true);

    async function forgeNow(name) {
      forging = true;
      skipFx = false;
      root.classList.add('forging');
      stop();
      stopAudition();
      hideResult();
      closeMix();
      setCabinet(false);
      const saving = deps.save({ ...mixRequest(name), tags: [] });
      lastForge = mixRequest(name);
      const before = clips;

      let clones = [];
      if (fxOn()) {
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
        if (fxOn()) await strike(1);
        if (fxOn()) {
          for (const { k } of clones) k.animate([{ transform: getComputedStyle(k).transform }, { transform: `${getComputedStyle(k).transform} scaleY(0.4)`, opacity: 0.6 }], { duration: 120, fill: 'forwards' });
          await raise();
        }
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

      if (fxOn()) await strike(1.8);
      for (const { k } of clones) k.remove();
      forgeCount++;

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
      const merged = await addClip(src, 0, 0, {}, null);
      commit('FORGE! (the forged sound is kept)', { withRange: true });
      if (merged) {
        try { listen(playBuffer(merged.buf), { dur: merged.buf.duration }); } catch {}
        if (fxOn()) {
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
      // podpowiedz kategorii: ta, z ktorej pochodzi najwiecej uzytych klipow
      const votes = new Map();
      for (const c of before) for (const t of (c.src.tags || []).slice(0, 1)) votes.set(t, (votes.get(t) || 0) + 1);
      const guess = [...votes].sort((x, y) => y[1] - x[1]).map(([t]) => t).slice(0, 1);
      showResult(res, guess);
    }

    // ---------- render w miejscu ----------
    // Klip ze wszystkim, co na nim zrobiono (mikstury z ogonem, przyciecie, fade'y, tempo, odwrocenie), staje sie
    // zwyklym plikiem w "Forged" i zostaje na swoim miejscu na sciezce. Glosnosc zostaje do regulacji. Ctrl+Z cofa.
    const isPlain = (c) => !fxOf(c).length && !c.reverse && Math.abs(rt(c) - 1) < 1e-6 && c.fadeIn < 1e-3 && c.fadeOut < 1e-3 && c.start < 1e-3 && c.end > c.buf.duration - 1e-3;
    const usedNames = () => new Set((sourceList || []).map((s) => s.name));
    function freeName(base) {
      const used = usedNames();
      let name = base;
      for (let n = 2; used.has(name); n++) name = `${base} ${n}`;
      return name;
    }
    const rendering = new Set();
    async function renderInPlace(list) {
      if (forging || midEdit()) return;
      list = list.filter((c) => !rendering.has(c));
      const todo = list.filter((c) => !isPlain(c));
      if (!todo.length) {
        if (list.length) deps.toast('Nothing to render – this clip already sounds like its file.');
        return;
      }
      closeMix();
      const done = [];
      for (const c of todo) {
        rendering.add(c);
        c.node.classList.add('rendering');
        const was = CLIP_PROPS.map((k) => c[k]), fx = JSON.stringify(c.fx);
        // wlasne fade'y, bez cross-fade'u z sasiadami: ten dalej liczy sie na sciezce
        const req = { ...clipReq(c, c.at), gain: 0, fadeIn: c.fadeIn, fadeOut: c.fadeOut };
        let res = null, buf = null;
        try {
          res = await deps.save({ name: freeName(`${c.src.name.replace(/ rendered( \d+)?$/, '')} rendered`), clips: [req], tags: [], asIs: true });
          if (res && res.ok) buf = await loadBuffer(res.sound.path);
        } catch {}
        rendering.delete(c);
        c.node.classList.remove('rendering');
        if (res && res.ok) deps.onSaved(res);
        if (!buf) {
          deps.toast((res && res.error) || "Couldn't render this clip.", true);
          continue;
        }
        // klip zmieniony albo usuniety w miedzyczasie: plik zostaje w Forged, sciezki bez zmian
        if (!clips.includes(c) || !CLIP_PROPS.every((k, i) => c[k] === was[i]) || JSON.stringify(c.fx) !== fx) continue;
        const clash = (lane, len) => clips.some((x) => x !== c && x.lane === lane && x.at < c.at + len && x.at + dur(x) > c.at);
        const hit = clash(c.lane, dur(c));
        Object.assign(c, { src: { name: res.sound.name, path: res.sound.path, tags: c.src.tags }, buf, start: 0, end: buf.duration, fadeIn: 0, fadeOut: 0, reverse: false, rate: 1, fx: [] });
        if (!hit && clash(c.lane, dur(c))) { // ogon zaszedlby na sasiada i zrobil cross-fade: lepiej wolna sciezka
          for (let l = 0; l < LANES; l++) if (!clash(l, dur(c))) { c.lane = l; break; }
        }
        done.push(c);
      }
      if (!done.length) return;
      const step = commit(`Render ${namesOf(done)}`);
      changed();
      if (!reducedMotion) for (const c of done) c.node.animate([{ filter: 'brightness(4)' }, { filter: 'none' }], { duration: 320, easing: 'steps(4)' });
      deps.toast(`Rendered in place: ${namesOf(done)}. The file is in Forged.`, false, { icon: 'loop', label: 'Undo', onClick: () => bringBack(step) });
      if (playing) restartIfPlaying();
      else hearClip(done[0]);
    }

    // ---------- warianty: to samo, ale za kazdym razem troche inaczej (kroki, uderzenia, monety w grze) ----------
    const VARIATIONS = 5;
    let lastForge = null; // ostatnio wykuty miks (przycisk VARIATIONS na karcie wyniku)
    let varying = false;
    async function makeVariations(req, name) {
      if (!req || varying) return;
      varying = true;
      deps.toast(`Making ${VARIATIONS} variations…`);
      const rnd = (a) => (Math.random() * 2 - 1) * a;
      // wysokosci rozlozone rowno od -0.9 do +0.9 poltonu i potasowane: zadne dwa nie wyjda takie same
      const semis = Array.from({ length: VARIATIONS }, (_, i) => (i / (VARIATIONS - 1)) * 1.8 - 0.9).sort(() => Math.random() - 0.5);
      const out = [];
      let error = '';
      for (let i = 0; i < VARIATIONS; i++) {
        const k = Math.pow(2, semis[i] / 12);
        const r = { name: `${name} v${i + 1}`, tags: [], clips: req.clips.map((c, j) => ({
          ...c,
          rate: clamp((c.rate || 1) * k * Math.pow(2, rnd(0.15) / 12), 0.25, 4),
          at: Math.max(0, c.at + (j ? rnd(0.012) : 0)),
          gain: clamp(c.gain + rnd(1), -60, 24),
          ...(c.fx ? { fx: c.fx.map((p) => ({ id: p.id, mix: clamp(p.mix * (1 + rnd(0.3)), 0.01, 1) })) } : {}),
        })) };
        const res = await deps.save(r).catch(() => null);
        if (res && res.ok) {
          out.push(res);
          deps.onSaved(res);
        } else error = (res && res.error) || "Couldn't make the variations.";
      }
      varying = false;
      if (!out.length) return deps.toast(error, true);
      if (visible) showVariations(name, out);
      deps.toast(`${out.length} variations of ${name} are in Forged.`);
    }
    function showVariations(name, list) {
      hideResult();
      const box = el('div', 'forge-result');
      box.setAttribute('role', 'status');
      const grip = el('span', 'forge-result-grip', `DRAG ALL ${list.length} OUT`);
      grip.draggable = true;
      grip.title = 'Drag all variations into your DAW, Unity, Unreal or a folder';
      grip.addEventListener('dragstart', (e) => {
        e.preventDefault();
        if (deps.dragFiles) deps.dragFiles(list.map((r) => r.sound.path));
      });
      const label = el('span', 'forge-result-label');
      label.append(el('b', null, name), document.createTextNode(' · listen:'));
      if (smallWin.matches) setCabinet(false);
      const row = el('div', 'forge-result-row');
      row.append(grip, label);
      list.forEach((r, i) => {
        const b = el('button', 'forge-btn forge-result-btn forge-var', String(i + 1));
        b.title = `Listen to ${r.sound.name}`;
        b.setAttribute('aria-label', b.title);
        b.addEventListener('click', () => auditionSource({ name: r.sound.name, path: r.sound.path }, null));
        row.append(b);
      });
      const closeBtn = el('button', 'forge-result-close', '×');
      closeBtn.title = 'Close';
      closeBtn.setAttribute('aria-label', 'Close');
      closeBtn.addEventListener('click', hideResult);
      row.append(closeBtn);
      box.append(row);
      main.insertBefore(box, ruler);
      resultEl = box;
    }

    // ---------- menu klipu ----------
    function clipMenu(c, x, y) {
      if (forging || held || knife) return;
      if (!isSel(c)) select(c);
      const wet = potionsOn && c.fx && c.fx.length;
      if (!deps.menu) return wet ? toggleMix(c) : undefined;
      const list = chosen(), n = list.length > 1 ? ` (${list.length})` : '';
      deps.menu(x, y, [
        { icon: 'forge', label: `Render in place${n}`, onClick: () => renderInPlace(list) },
        ...(wet ? [{ icon: 'flask', label: 'Potions on this clip', onClick: () => { if (!mixFor || mixFor.clip !== c) toggleMix(c); } }] : []),
        ...(potionsOn ? [{ icon: 'dice', label: `Roll random potions${n}`, onClick: () => rollMix(list) }] : []),
        { icon: 'grip', label: `Make ${VARIATIONS} variations`, onClick: () => makeVariations({ clips: [clipReq(c, c.at)] }, c.src.name) },
        { icon: 'arrow', label: `Reverse${n}`, onClick: () => reverseClips(list) },
        ...(Math.abs(c.gain) > 0.01 ? [{ icon: 'volume', label: 'Volume back to 0 dB', onClick: () => {
          for (const k of list) k.gain = 0;
          commit(`Volume of ${namesOf(list)}`);
          render();
          restartIfPlaying();
        } }] : []),
        ...(deps.revealItem ? [deps.revealItem(c.src.path)] : []),
        { icon: 'trash', label: `Delete${n}`, onClick: () => deleteClips(list) },
      ]);
    }

    // ---------- po wykuciu: ADD TO GARDEN / SHOW IN LIBRARY / przeciagnij ----------
    let resultEl = null;
    let lastTags = [];
    function hideResult() {
      if (resultEl) resultEl.remove();
      resultEl = null;
    }
    const categoryPicker = (value) => SKCategoryPicker(deps.categories, value);
    function showResult(res, guess = []) {
      hideResult();
      const sound = res.sound;
      const box = el('div', 'forge-result');
      box.setAttribute('role', 'status');
      const grip = el('span', 'forge-result-grip', 'DRAG ME OUT');
      grip.draggable = true;
      grip.title = 'Drag the forged sound into your DAW, Unity, Unreal or a folder';
      grip.addEventListener('dragstart', (e) => {
        e.preventDefault();
        deps.dragFile(sound.path);
      });
      const label = el('span', 'forge-result-label');
      label.append(el('b', null, sound.name), document.createTextNode(` · ${res.seconds.toFixed(2)} s`));
      const gardenBtn = el('button', 'forge-btn forge-result-btn', 'ADD TO GARDEN');
      const libBtn = el('button', 'forge-btn forge-result-btn', 'SHOW IN LIBRARY');
      const closeBtn = el('button', 'forge-result-close', '×');
      closeBtn.title = 'Close';
      closeBtn.setAttribute('aria-label', 'Close');
      const row = el('div', 'forge-result-row');
      const varBtn = el('button', 'forge-btn forge-result-btn', `${VARIATIONS} VARIATIONS`);
      varBtn.title = `Make ${VARIATIONS} slightly different versions – so footsteps, hits and coins never sound the same twice`;
      varBtn.addEventListener('click', () => makeVariations(lastForge, sound.name));
      row.append(grip, label, varBtn, gardenBtn, libBtn, closeBtn);
      box.append(row);

      // rozwijane kategorie (jedna + "add another"), zapamietane z ostatniego razu
      const picker = el('div', 'forge-tag-picker');
      picker.hidden = true;
      const selects = el('div', 'forge-tag-rows');
      const addRow = (v) => {
        const r = el('div', 'forge-tag-row');
        const sel = categoryPicker(v);
        r.append(sel);
        if (selects.children.length) {
          const rm = el('button', 'forge-result-close', '×');
          rm.title = 'Remove this category';
          rm.addEventListener('click', () => r.remove());
          r.append(rm);
        }
        selects.append(r);
        return sel;
      };
      const more = el('button', 'forge-link', '+ another category');
      more.addEventListener('click', () => {
        if (selects.children.length < 4) addRow().querySelector('select').focus();
      });
      const save = el('button', 'btn-primary forge-go', 'ADD');
      const perr = el('span', 'forge-error');
      perr.hidden = true;
      const pfoot = el('div', 'forge-tag-foot');
      pfoot.append(more, perr, save);
      picker.append(el('span', 'forge-field-label', 'Put it in the garden under (pick as deep as you like)'), selects, pfoot);
      box.append(picker);

      let taggedTo = null;
      gardenBtn.addEventListener('click', () => {
        if (taggedTo) return deps.showInGarden(taggedTo);
        if (!picker.hidden) return (picker.hidden = true);
        if (!selects.children.length) (guess.length ? guess : lastTags.length ? lastTags : [null]).forEach((t) => addRow(t));
        picker.hidden = false;
        selects.querySelector('select').focus();
      });
      save.addEventListener('click', async () => {
        const tags = [...new Set([...selects.querySelectorAll('.forge-tag-picker-row')].map((x) => x.value()).filter(Boolean))];
        if (!tags.length) return;
        save.disabled = true;
        const r = await deps.tag({ file: sound.file, tags });
        save.disabled = false;
        if (!r || !r.ok) {
          perr.textContent = (r && r.error) || "Couldn't add it to the garden.";
          perr.hidden = false;
          return;
        }
        lastTags = tags;
        deps.onTagged(r);
        picker.hidden = true;
        gardenBtn.textContent = 'IN THE GARDEN ✓';
        gardenBtn.classList.add('done');
        taggedTo = tags[0];
        gardenBtn.title = 'Show it in the garden';
      });
      libBtn.addEventListener('click', () => deps.showInLibrary(sound));
      closeBtn.addEventListener('click', hideResult);
      main.insertBefore(box, ruler);
      resultEl = box;
    }

    // ---------- MIKSTURY: szafka, butelka w rece, nalewanie ----------
    const Art = window.SKPotionArt;
    const POTIONS = potionsOn ? window.SKPotions.IDS : [];
    const cap = (id) => id[0].toUpperCase() + id.slice(1);
    const POUR_MIN = 40, POUR_START = 62, POUR_MAX = 130; // stopnie: od kiedy leci, kat na start, najwiekszy
    let cabOpen = false;
    let held = null; // butelka w rece: { id, x, y, angle, fill, mode: 'drag' | 'carry', target... }
    let pour = null; // nalewanie: { clips, ax, ay, before, t0, added }
    let pourCount = 0;
    let mixFor = null; // otwarte okienko "co jest na klipie"
    let drops = [];

    function paintScene() {
      if (!Art) return;
      const w = Math.ceil(foot.clientWidth / PX), h = Math.ceil(foot.clientHeight / PX);
      if (!w || !h) return;
      const f = foot.getBoundingClientRect();
      const under = (node, r) => {
        const b = node.getBoundingClientRect();
        return { x: (b.left + b.width / 2 - f.left) / PX, y: 5, r };
      };
      const shadows = [under(anvilCanvas, 27), under(trashCanvas, 10)];
      if (potionsOn) shadows.push(under(cabCanvas, 15));
      Art.scene(sceneCanvas, w, h, { fg, bg, shadows });
    }
    function paintCabinet() {
      if (!potionsOn) return;
      paintInto(cabCanvas, Art.cabinet(cabOpen, fg, bg));
      for (const p of shelf) p.paint(0, 0);
      paintBrews();
    }

    // okno szafki: polka z butelkami. Pod butelka tylko kolor - co robi, slychac po wylaniu.
    const panel = el('div', 'forge-potions');
    panel.hidden = true;
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-label', 'Potions');
    const panelTop = el('div', 'forge-potions-top');
    const panelClose = el('button', 'forge-result-close', '×');
    panelClose.title = 'Close (P)';
    panelClose.setAttribute('aria-label', 'Close potions');
    panelClose.addEventListener('click', () => setCabinet(false));
    const rollBtn = el('button', 'forge-potions-roll');
    if (window.pixelIcon) rollBtn.append(window.pixelIcon('dice'));
    rollBtn.title = 'Roll a random mix onto the selected clip';
    rollBtn.setAttribute('aria-label', 'Roll random potions onto the selected clip');
    rollBtn.addEventListener('click', () => {
      if (forging || held) return;
      if (!chosen().length) return deps.toast('Select a clip first, then roll.');
      rollMix(chosen());
    });
    panelTop.append(panelClose, el('span', 'forge-potions-title', 'POTIONS'), rollBtn);
    const shelfEl = el('div', 'forge-shelf');
    panel.append(panelTop, shelfEl, el('p', 'forge-potions-note', 'Take a bottle, hold it over a clip and pour. Pull left to pour faster.'));
    // wylosowane albo zapamietane mikstury na klipy (zastepuja to, co na nich bylo)
    function applyMix(list, mix, label) {
      if (forging || midEdit() || !list.length) return;
      for (const c of list) c.fx = mix.map((p) => ({ id: p.id, mix: p.mix, on: true }));
      commit(`${label} on ${namesOf(list)}`);
      if (mixFor) closeMix();
      afterPotion(list[0]);
      sayEl.textContent = `${mix.map((p) => `${cap(p.id)} ${Math.round(p.mix * 100)}%`).join(', ')} on ${namesOf(list)}`;
    }
    function rollMix(list) {
      const ids = [...POTIONS].sort(() => Math.random() - 0.5).slice(0, 1 + Math.floor(Math.random() * 3));
      applyMix(list, ids.map((id) => ({ id, mix: Math.round(12 + Math.random() * 53) / 100 })), 'Random potions');
    }
    // wlasne mieszanki ("SAVE MIX" na liscie mikstur klipu): male kolby na koncu polki, do 4
    const BREWS_MAX = 4;
    let brews = [];
    try {
      const saved = JSON.parse(localStorage.getItem('sk-brews') || '[]');
      if (Array.isArray(saved)) {
        brews = saved.map((m) => (Array.isArray(m) ? m : []).filter((p) => p && POTIONS.includes(p.id) && p.mix > 0 && p.mix <= 1).map((p) => ({ id: p.id, mix: p.mix }))).filter((m) => m.length).slice(0, BREWS_MAX);
      }
    } catch {}
    const keepBrews = () => {
      localStorage.setItem('sk-brews', JSON.stringify(brews));
      drawBrews();
      dockCabinet(true);
    };
    const brewCells = [];
    function saveBrew(c) {
      const mix = fxOf(c).map((p) => ({ id: p.id, mix: Math.round(p.mix * 100) / 100 }));
      if (!mix.length) return;
      if (brews.some((m) => JSON.stringify(m) === JSON.stringify(mix))) return deps.toast('This mix is already on your shelf.');
      const full = brews.length >= BREWS_MAX, before = brews;
      brews = [...brews, mix].slice(-BREWS_MAX);
      setCabinet(true);
      keepBrews();
      deps.toast(full ? 'Mix saved on your shelf – the oldest one made room.' : 'Mix saved on your shelf.', false, full ? { icon: 'loop', label: 'Undo', onClick: () => { brews = before; keepBrews(); } } : undefined);
    }
    function dropBrew(mix) {
      const before = brews;
      brews = brews.filter((m) => m !== mix);
      keepBrews();
      deps.toast('Mix removed from the shelf.', false, { icon: 'loop', label: 'Undo', onClick: () => { brews = before; keepBrews(); } });
    }
    function paintBrews() {
      for (const b of brewCells) Art.brew(b.cv.getContext('2d'), b.mix, fg);
    }
    function drawBrews() {
      for (const b of brewCells.splice(0)) b.cell.remove();
      for (const mix of brews) {
        const b = el('button', 'forge-potion forge-brew');
        const what = mix.map((p) => `${cap(p.id)} ${Math.round(p.mix * 100)}%`).join(', ');
        b.title = 'Your mix: click = onto the selected clip, or drag it onto one · right-click = remove';
        b.setAttribute('aria-label', `Your mix: ${what}`);
        const cv = el('canvas', 'forge-potion-art');
        cv.width = 14; cv.height = 36;
        b.append(cv);
        b.addEventListener('pointerdown', (e) => brewDown(e, b, cv, mix));
        b.addEventListener('click', (e) => { if (!e.detail) pourBrew(mix); }); // klawiatura
        b.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
          if (e.key === 'Delete') { e.preventDefault(); e.stopPropagation(); dropBrew(mix); }
        });
        b.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          const gone = { icon: 'trash', label: 'Remove this mix', onClick: () => dropBrew(mix) };
          if (deps.menu) deps.menu(e.clientX, e.clientY, [gone]);
          else gone.onClick();
        });
        const cell = el('div', 'forge-potion-cell');
        cell.append(b);
        shelfEl.append(cell);
        brewCells.push({ cell, cv, mix });
      }
      paintBrews();
    }
    function pourBrew(mix) {
      if (!chosen().length) return deps.toast('Select a clip first, or drag the mix onto one.');
      applyMix(chosen(), mix, 'Your mix');
    }
    function brewDown(e, b, cv, mix) {
      if (e.button !== 0 || forging || held) return;
      e.preventDefault();
      let ghost = null, over = null;
      const mark = (c) => {
        if (over) over.node.classList.remove('pour-target');
        over = c;
        if (over) over.node.classList.add('pour-target');
      };
      try { b.setPointerCapture(e.pointerId); } catch {}
      const onMove = (ev) => {
        if (!ghost && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 5) return;
        if (!ghost) {
          ghost = el('canvas', 'forge-brew-ghost');
          ghost.width = 14; ghost.height = 36;
          ghost.getContext('2d').drawImage(cv, 0, 0);
          document.body.append(ghost);
        }
        Object.assign(ghost.style, { left: `${ev.clientX}px`, top: `${ev.clientY}px` });
        mark(clipAt({ target: document.elementFromPoint(ev.clientX, ev.clientY) || root }) || null); // ev.target to butelka (pointer capture)
      };
      const end = (ev) => {
        b.removeEventListener('pointermove', onMove);
        b.removeEventListener('pointerup', end);
        b.removeEventListener('pointercancel', end);
        const c = over;
        mark(null);
        if (ghost) ghost.remove();
        if (ev.type !== 'pointerup') return;
        if (!ghost) return pourBrew(mix);
        if (!c) return deps.toast('Drop it on a clip.');
        if (!isSel(c)) select(c);
        applyMix(isSel(c) ? chosen() : [c], mix, 'Your mix');
      };
      b.addEventListener('pointermove', onMove);
      b.addEventListener('pointerup', end);
      b.addEventListener('pointercancel', end);
    }

    const CELL = { w: 28, h: 36 };
    const shelf = POTIONS.map((id) => {
      const b = el('button', 'forge-potion');
      b.dataset.potion = id;
      b.style.setProperty('--potion', window.SKPotions.COLORS[id]);
      b.setAttribute('aria-label', `${cap(id)} potion`); // na ekranie bez nazw: sam kolor i ksztalt butelki
      const cv = el('canvas', 'forge-potion-art');
      cv.width = CELL.w; cv.height = CELL.h;
      b.append(cv);
      b.title = 'Drag it over a clip, or click to carry it · keyboard: Enter pours 10%, arrows up / down 5%';
      const cell = el('div', 'forge-potion-cell');
      cell.style.setProperty('--potion', window.SKPotions.COLORS[id]);
      cell.append(b);
      shelfEl.append(cell);
      const g = cv.getContext('2d');
      const item = {
        id, node: b, lift: 0,
        paint(t, dt) {
          g.clearRect(0, 0, CELL.w, CELL.h);
          const hot = b.matches(':hover') || b.matches(':focus-visible');
          item.lift += ((hot ? 3 : 0) - item.lift) * Math.min(1, dt * 14);
          const y = 20 - Math.round(item.lift);
          if (held && held.id === id) return Art.ghost(g, id, CELL.w / 2, 20, fg);
          if (!reducedMotion) Art.aura(g, id, CELL.w / 2, y, t, hot ? 1.25 : 0.9);
          Art.bottle(g, id, CELL.w / 2, y, { fill: 0.72, t: reducedMotion ? 0 : t, fg, bg });
        },
      };
      b.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || forging) return;
        e.preventDefault();
        e.stopPropagation();
        if (held) {
          const same = held.id === id;
          putBack();
          if (same) return;
        }
        takePotion(id, e);
      });
      b.addEventListener('keydown', (e) => { // klawiatura: Enter = porcja na zaznaczone klipy, strzalki = po 5%
        const arrow = { ArrowUp: 1, ArrowDown: -1 }[e.key];
        if ((e.key !== 'Enter' && e.key !== ' ' && !arrow) || forging || held) return;
        e.preventDefault();
        e.stopPropagation();
        const list = chosen();
        if (!list.length) return deps.toast('Select a clip first, then pour.');
        if (arrow) return stepPotion(list, id, arrow);
        beginPour(list, id);
        splash(0.1);
        endPour();
      });
      return item;
    });
    if (potionsOn) main.insertBefore(panel, foot); // male okno: polka w ukladzie, miedzy sciezkami a kowadlem

    // Duze okno: szafka wisi nad sciezkami. Gdy zaslonilaby klip (i zawsze w malym oknie), staje polka w ukladzie.
    drawBrews();
    const smallWin = window.matchMedia('(max-width: 1060px), (max-height: 720px)');
    function dockCabinet(reset = false) {
      if (!cabOpen) return;
      if (reset) panel.classList.remove('docked');
      if (panel.classList.contains('docked') && !smallWin.matches) return; // raz odsunieta zostaje tak do zamkniecia
      const p = panel.getBoundingClientRect();
      const under = clips.some((c) => {
        const r = c.node.getBoundingClientRect();
        return r.left < p.right && r.right > p.left && r.top < p.bottom && r.bottom > p.top;
      });
      panel.classList.toggle('docked', smallWin.matches || under);
    }
    smallWin.addEventListener('change', () => {
      if (smallWin.matches && cabOpen) hideResult();
      dockCabinet(true);
      render();
    });
    function setCabinet(open) {
      if (!potionsOn || cabOpen === open) return;
      cabOpen = open;
      cabBtn.setAttribute('aria-expanded', String(open));
      cabBtn.classList.toggle('open', open);
      if (!open) {
        putBack();
        if (panel.contains(document.activeElement)) (selected ? selected.node : cabBtn).focus();
      }
      panel.hidden = !open;
      paintCabinet();
      if (open) {
        if (smallWin.matches) hideResult(); // male okno: karta wyniku i polka naraz wypchnelyby kowadlo za ramke
        dockCabinet(true);
        runPotions();
      }
    }
    cabBtn.addEventListener('click', () => { if (!forging) setCabinet(!cabOpen); });

    // warstwa na butelke w rece, strumien i krople (nad wszystkim, nie lapie myszy)
    const pourCanvas = el('canvas', 'forge-pour');
    const pourTip = el('div', 'forge-pour-tip');
    pourTip.hidden = true;
    if (potionsOn) fx.append(pourCanvas, pourTip);

    // czytnik ekranu: co sie wlasnie zmienilo
    const sayEl = el('div', 'forge-say');
    sayEl.setAttribute('role', 'status');
    root.append(sayEl);
    const sayMix = (list, id) => { sayEl.textContent = `${cap(id)} ${Math.round(mixOf(list[0], id) * 100)}% on ${namesOf(list)}`; };
    const copyFx = (c) => (c.fx || []).map((p) => ({ ...p }));
    const mixOf = (c, id) => ((c.fx || []).find((p) => p.id === id) || { mix: 0 }).mix;
    function addPotion(c, id, amount) {
      c.fx = c.fx || [];
      let p = c.fx.find((q) => q.id === id);
      if (!p) c.fx.push((p = { id, mix: 0, on: true }));
      p.mix = clamp(p.mix + amount, 0, 1);
      p.on = true;
      if (p.mix <= 0.004 && amount <= 0) c.fx = c.fx.filter((q) => q !== p);
      drawClip(c);
    }

    function takePotion(id, e) {
      dropKnife();
      closeMix();
      stopAudition();
      const r = root.getBoundingClientRect(), now = performance.now();
      held = {
        id, mode: 'drag', down: true, target: null, inside: true,
        x: (e.clientX - r.left) / PX, y: (e.clientY - r.top) / PX, // kursor w pikselach warsztatu
        cx: e.clientX, cy: e.clientY, sx: e.clientX, sy: e.clientY,
        stillAt: now, angle: 0, fill: 0.72, k: 0, vx: 0,
      };
      root.classList.add('potion-on');
      root.style.setProperty('--potion', window.SKPotions.COLORS[id]);
      for (const [type, fn] of potionEvents) window.addEventListener(type, fn, true);
      updateHint();
      runPotions();
    }
    function putBack() {
      if (!held) return;
      if (pour) endPour();
      for (const [type, fn] of potionEvents) window.removeEventListener(type, fn, true);
      setTarget(null);
      held = null;
      pourTip.hidden = true;
      root.classList.remove('potion-on');
      updateHint();
      for (const p of shelf) p.paint(performance.now() / 1000, 0);
    }
    function setTarget(c) {
      if (!held || held.target === c) return;
      for (const x of held.marks || []) x.node.classList.remove('pour-target');
      held.target = c;
      held.marks = c ? targetsOf(c) : []; // zaznaczona grupa dostaje miksture cala, wiec cala jest obrysowana
      held.stillAt = performance.now();
      for (const x of held.marks) x.node.classList.add('pour-target');
    }

    const potionEvents = [
      ['pointermove', (ev) => {
        if (!held) return;
        const r = root.getBoundingClientRect();
        if (Math.hypot(ev.clientX - held.cx, ev.clientY - held.cy) > 1.5) held.stillAt = performance.now();
        held.cx = ev.clientX; held.cy = ev.clientY;
        held.x = (ev.clientX - r.left) / PX; held.y = (ev.clientY - r.top) / PX;
        held.inside = ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
        if (!pour) setTarget(clipAt(ev));
      }],
      ['pointerdown', (ev) => {
        if (!held || held.mode !== 'carry') return;
        const overClip = ev.button === 0 ? clipAt(ev) : null;
        if (overClip) {
          ev.preventDefault();
          ev.stopPropagation();
          held.down = true;
          setTarget(overClip);
          beginPour(targetsOf(overClip), held.id, ev);
        } else if (!panel.contains(ev.target)) { // klik gdziekolwiek indziej = butelka wraca na polke
          if (lanesEl.contains(ev.target) || ev.button === 2) {
            ev.preventDefault();
            ev.stopPropagation();
            if (ev.button === 0) spill(ev);
          }
          putBack();
        }
      }],
      ['pointerup', (ev) => {
        if (!held || !held.down) return;
        held.down = false;
        if (pour) {
          if (performance.now() - pour.t0 < 180) splash(Math.max(0, 0.1 - pour.added)); // szybkie klikniecie = jedna porcja
          endPour();
          if (held.mode === 'drag') putBack();
          return;
        }
        if (held.mode !== 'drag') return;
        if (Math.hypot(ev.clientX - held.sx, ev.clientY - held.sy) < 6) { // klik w butelke: zostaje w rece (jak noz)
          held.mode = 'carry';
          return;
        }
        const c = clipAt(ev); // upuszczona na klip bez czekania: chlup, jedna wieksza porcja
        if (c) {
          beginPour(targetsOf(c), held.id, ev);
          splash(0.3);
          endPour();
        } else if (!overShelf(ev)) spill(ev);
        putBack();
      }],
      ['pointercancel', () => putBack()],
      ['blur', (ev) => { if (ev.target === window) putBack(); }],
      ['contextmenu', (ev) => { ev.preventDefault(); ev.stopPropagation(); putBack(); }],
    ];
    const overShelf = (ev) => [panel, cabBtn].some((n) => {
      const r = n.getBoundingClientRect();
      return r.width && ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
    });
    // pudlo: na pustej sciezce zostaje kaluza, a komunikat mowi, gdzie lac
    function spill(ev) {
      const r = root.getBoundingClientRect(), l = lanesEl.getBoundingClientRect();
      if (!reducedMotion && ev.clientX > l.left && ev.clientX < l.right && ev.clientY > l.top && ev.clientY < l.bottom) {
        const x = (ev.clientX - r.left) / PX, y = (l.top - r.top + (laneAtY(ev.clientY) + 1) * laneH()) / PX - 2;
        for (let i = 0; i < 16; i++) drop(x + (Math.random() - 0.5) * 5, (ev.clientY - r.top) / PX - Math.random() * 12, (Math.random() - 0.5) * 8, 20 + Math.random() * 30, held.id, false, y);
        puddles.push({ x, y, id: held.id, age: -0.15 });
      }
      deps.toast(clips.length ? 'Pour it on a clip.' : 'Drop a sample on a lane first, then pour on it.');
    }
    let puddles = [];
    const targetsOf = (c) => (picked.has(c) && picked.size > 1 ? chosen() : [c]);

    function beginPour(list, id, ev) {
      const ok = list.filter((c) => dur(c) <= window.SKPotions.MAX_CLIP);
      if (ok.length < list.length) deps.toast('Too long for a potion – cut the clip to 2 minutes or less first.');
      if (!ok.length) {
        if (held) held.down = false;
        return;
      }
      pour = { id, clips: ok, hold: 0, resume: false, mute: false, t0: performance.now(), added: 0, ax: ev ? ev.clientX : 0, ay: ev ? ev.clientY : 0 };
    }
    function splash(amount) {
      if (!pour || !amount) return;
      pour.added += amount;
      for (const c of pour.clips) addPotion(c, pour.id, amount);
      if (!held || held.bx == null) return;
      const s = streamEnds();
      for (let i = 0; i < 26; i++) drop(s.x + (Math.random() - 0.5) * 8, s.y - 1, (Math.random() - 0.5) * 60, -20 - Math.random() * 45, held.id, true);
    }
    function endPour() {
      if (!pour) return;
      const done = pour;
      pour = null;
      stopLive();
      for (const c of done.clips) drawClip(c); // fala w cieczy sie uspokaja
      const lead = done.clips.includes(held && held.target) ? held.target : done.clips[0];
      if (done.added <= 0) {
        if (done.resume && visible) play();
        return;
      }
      commit(`Potion on ${namesOf(done.clips)}`);
      pourCount++;
      if (visible && !done.mute) afterPotion(lead, done.resume);
      else changed();
      sayMix(done.clips, done.id);
    }
    // po zmianie: miks gra dalej od polanego klipu, a w ciszy od razu slychac sam klip
    function afterPotion(c, resume = false) {
      changed();
      if (playing || playWait || resume) {
        if (resume || playhead < c.at || playhead >= c.at + dur(c)) playhead = c.at; // inaczej zmiany nie byloby slychac
        stop();
        play();
      } else hearClip(c);
    }
    function hearClip(c) {
      stopAudition();
      const token = ++hearToken;
      hearWait = true;
      setPlayUI();
      Promise.all(syncWet()).then(() => {
        if (token !== hearToken) return;
        hearWait = false;
        if (!visible || playing || pour || !clips.includes(c)) return setPlayUI();
        const wet = wetOf(c);
        const ac = audioCtx(), node = ac.createBufferSource(), gn = ac.createGain();
        node.buffer = wet ? wet.buf : c.buf;
        gn.gain.value = dbToLin(c.gain);
        node.connect(gn).connect(master);
        if (wet) node.start();
        else {
          node.playbackRate.value = rt(c);
          node.start(0, c.start, c.end - c.start);
        }
        listen(node, { dur: node.buffer.duration });
      });
    }

    function hearDry(c) {
      if (playing) stop();
      stopAudition();
      const d = drySlice(c), ac = audioCtx(), node = ac.createBufferSource(), gn = ac.createGain();
      const buf = ac.createBuffer(d.length, d[0].length, c.buf.sampleRate);
      d.forEach((ch, i) => buf.copyToChannel(ch, i));
      node.buffer = buf;
      gn.gain.value = dbToLin(c.gain);
      node.connect(gn).connect(master);
      node.start();
      listen(node, { dur: buf.duration, dry: true });
    }

    // ---------- odsluch na zywo: klip gra w petli, a mikstura zmienia go w trakcie lania ----------
    const LIVE_SEC = 3, LIVE_GAP = 0.8; // dlugi klip: kawalek od miejsca, w ktore sie leje; po nim chwila na ogon
    function startLive(c) {
      const len = dur(c), long = len > LIVE_SEC * 1.4, sr = c.buf.sampleRate;
      const peak = (chans) => chans.reduce((m, d) => d.reduce((x, v) => Math.max(x, Math.abs(v)), m), 0);
      let from = long ? clamp(timeAtX(pour.ax) - c.at - 0.1, 0, len - LIVE_SEC) : 0;
      let chans = drySlice(c, from, long ? LIVE_SEC : len);
      if (long && peak(chans) < 0.02) { // cisza w tym miejscu: najglosniejszy kawalek
        const d = c.buf.getChannelData(0);
        let best = 0, at = 0;
        for (let i = Math.floor(c.start * sr); i < Math.min(d.length, c.end * sr); i += 64) if (Math.abs(d[i]) > best) { best = Math.abs(d[i]); at = i; }
        from = clamp((at / sr - c.start) / rt(c) - 0.2, 0, len - LIVE_SEC);
        chans = drySlice(c, from, LIVE_SEC);
      }
      if (long) for (const d of chans) { // kawalek ze srodka klipu: bez trzaskow na brzegach
        const n = Math.round(0.012 * sr);
        for (let i = 0; i < n; i++) { d[i] *= i / n; d[d.length - 1 - i] *= i / n; }
      }
      const bus = audioCtx().createGain();
      bus.gain.value = dbToLin(c.gain);
      bus.connect(master);
      live = { c, chans, sr, bus, loop: chans[0].length / sr + LIVE_GAP, t0: 0, key: null, busy: false, node: null, swaps: 0 };
      setPlayUI();
    }
    function liveTick(now) {
      if (!pour || pour.mute || now - pour.t0 < 110) return; // krotkie klikniecie: bez petli
      if (!live) {
        stopAudition();
        if (playing || playWait) {
          pour.resume = true;
          stop();
        }
        startLive(pourClip());
      }
      const me = live, fx = fxOf(me.c).map((p) => ({ id: p.id, mix: Math.round(p.mix * 100) / 100 })), key = JSON.stringify(fx);
      if (me.busy || key === me.key) return;
      me.busy = true;
      me.key = key;
      window.SKPotions.applyAsync(me.chans, me.sr, fx).then(({ chans }) => {
        me.busy = false;
        if (live === me) swapLive(me, chans);
      }, () => { me.busy = false; });
    }
    // nowa wersja wchodzi w tym samym miejscu petli, krotkim przenikaniem
    function swapLive(me, chans) {
      const ac = audioCtx(), size = Math.round(me.loop * me.sr), buf = ac.createBuffer(2, size, me.sr), end = Math.round(0.08 * me.sr);
      for (let ch = 0; ch < 2; ch++) {
        const d = buf.getChannelData(ch), x = chans[Math.min(ch, chans.length - 1)];
        d.set(x.subarray(0, size));
        for (let i = 0; i < end; i++) d[size - 1 - i] *= i / end;
      }
      const at = ac.currentTime + 0.01, node = ac.createBufferSource(), g = ac.createGain();
      node.buffer = buf;
      node.loop = true;
      node.connect(g).connect(me.bus);
      if (!me.node) me.t0 = at;
      else {
        g.gain.setValueAtTime(0, at);
        g.gain.linearRampToValueAtTime(1, at + 0.03);
        me.node.g.gain.setValueAtTime(1, at);
        me.node.g.gain.linearRampToValueAtTime(0, at + 0.03);
        me.node.node.stop(at + 0.04);
      }
      node.start(at, (at - me.t0) % me.loop);
      me.node = { node, g };
      me.swaps++;
      liveSwaps++;
    }
    let liveSwaps = 0; // do testow
    function stopLive() {
      if (!live) return;
      const { bus, node } = live, ac = audioCtx();
      live = null;
      bus.gain.setTargetAtTime(0, ac.currentTime, 0.012);
      if (node) node.node.stop(ac.currentTime + 0.08);
      setTimeout(() => bus.disconnect(), 200);
      setPlayUI();
    }

    // kolko z butelka w rece: dokladne dolewanie i odlewanie po 5%
    let wheelTimer = 0;
    function stepPotion(list, id, dir) {
      for (const c of list) {
        if (dur(c) > window.SKPotions.MAX_CLIP) continue;
        addPotion(c, id, Math.round((mixOf(c, id) + dir * 0.05) * 20) / 20 - mixOf(c, id));
      }
      commit(`Potion on ${namesOf(list)}`, { key: `step${id}${list.map((c) => c.id)}` });
      clearTimeout(wheelTimer);
      wheelTimer = setTimeout(() => {
        if (!clips.includes(list[0])) return;
        afterPotion(list[0]);
        sayMix(list, id);
      }, 350);
    }
    function potionWheel(e, c) {
      e.preventDefault();
      e.stopPropagation();
      if (!pour) stepPotion(targetsOf(c), held.id, e.deltaY < 0 ? 1 : -1);
    }

    // ---------- animacja: butelka, strumien, krople ----------
    function drop(x, y, vx, vy, id, free, floor) {
      if (drops.length < 240) drops.push({ x, y, vx, vy, id, free, floor, life: 1 });
    }
    function bottleMouth() { // wylot szyjki w pikselach warsztatu
      const m = Art.mouth(held.angle);
      return { x: held.bx + m.x, y: held.by + m.y };
    }
    const pourClip = () => (pour ? (pour.clips.includes(held && held.target) ? held.target : pour.clips[0]) : held && held.target);
    function streamEnds() { // gdzie spada ciecz: na powierzchnie w klipie
      const m = bottleMouth(), c = pourClip();
      if (!c) return { x: m.x, y: m.y + 20 };
      const b = c.node.getBoundingClientRect(), r = root.getBoundingClientRect();
      const level = Math.min(1, fxOf(c).reduce((s, p) => s + p.mix, 0));
      return { x: m.x - 1, y: Math.max(m.y + 4, (b.bottom - r.top - level * b.height) / PX) };
    }
    let potRaf = 0, potLast = 0;
    function runPotions() {
      if (potRaf) return;
      potLast = performance.now();
      potRaf = requestAnimationFrame(potStep);
    }
    function potStep(now) {
      if (now - potLast < 24) { // ok. 40 klatek/s wystarczy na pixel-art
        potRaf = requestAnimationFrame(potStep);
        return;
      }
      const dt = Math.min(0.05, (now - potLast) / 1000), t = now / 1000;
      potLast = now;
      if (!visible || (!held && !drops.length && !puddles.length && !cabOpen)) {
        potRaf = 0;
        pourCanvas.getContext('2d').clearRect(0, 0, pourCanvas.width, pourCanvas.height);
        return;
      }
      potRaf = requestAnimationFrame(potStep);
      if (cabOpen) for (const p of shelf) p.paint(t, dt);
      const W = Math.ceil(root.clientWidth / PX), H = Math.ceil(root.clientHeight / PX);
      if (pourCanvas.width !== W || pourCanvas.height !== H) {
        pourCanvas.width = W; pourCanvas.height = H;
        pourCanvas.style.width = `${W * PX}px`;
        pourCanvas.style.height = `${H * PX}px`;
      }
      const g = pourCanvas.getContext('2d');
      g.clearRect(0, 0, W, H);
      const rr = root.getBoundingClientRect();

      if (held) {
        // z polki prosto nad klip: zaczyna lac sama, gdy reka sie zatrzyma
        if (!pour && held.down && held.mode === 'drag' && held.target && now - held.stillAt > 170) beginPour(targetsOf(held.target), held.id, { clientX: held.cx, clientY: held.cy });
        let want = held.target ? 34 : clamp(held.vx * 0.25, -16, 16);
        if (pour) {
          // ciagnij w lewo albo w dol = mocniejszy przechyl, w prawo albo w gore = prostujesz butelke
          const pull = ((pour.ax - held.cx) + (held.cy - pour.ay)) / 110;
          want = clamp(POUR_START + pull * (pull > 0 ? POUR_MAX - POUR_START : POUR_START), 0, POUR_MAX);
        }
        held.angle += ((want * Math.PI) / 180 - held.angle) * Math.min(1, dt * 11);
        held.k += ((held.target || pour ? 1 : 0) - held.k) * Math.min(1, dt * 12);
        // butelka: w drodze pod kursorem, nad klipem unosi sie PONAD niego, zeby nie zaslaniac fali
        const px = pour ? (pour.ax - rr.left) / PX : held.x, over = pourClip();
        if (over) {
          const top = (over.node.getBoundingClientRect().top - rr.top) / PX - 13;
          held.top = held.top == null || held.k < 0.05 ? top : held.top + (top - held.top) * Math.min(1, dt * 14);
        }
        const m = Art.mouth(held.angle);
        const tx = px + (2 - m.x) * held.k, ty = Math.max(14, held.y + ((held.top == null ? held.y : held.top) - held.y) * held.k);
        held.vx = held.bx == null ? 0 : lerp(held.vx, (held.bx - tx) / Math.max(dt, 0.01), 0.3);
        held.bx = tx; held.by = ty;

        const flow = pour ? clamp(((held.angle * 180) / Math.PI - POUR_MIN) / (POUR_MAX - POUR_MIN), 0, 1) : 0;
        liveTick(now);
        if (flow > 0) {
          // poczatek powoli (male dawki), a na 25, 50 i 75% chwila przerwy, zeby latwo bylo puscic w punkt
          let add = now < pour.hold ? 0 : (0.06 + flow * 0.9) * dt * lerp(0.3, 1, clamp((now - pour.t0) / 1400, 0, 1));
          const was = mixOf(pourClip(), pour.id), stopAt = [0.25, 0.5, 0.75].find((v) => was < v - 1e-6 && was + add >= v);
          if (stopAt && flow < 0.55) {
            add = stopAt - was;
            pour.hold = now + 280;
          }
          const full = pour.clips.every((c) => mixOf(c, pour.id) >= 1);
          for (const c of pour.clips) addPotion(c, pour.id, add);
          if (!full) pour.added += add;
          held.fill = Math.max(0.2, held.fill - add * 0.45);
          const mo = bottleMouth(), n = 2 + Math.round(flow * 5), surface = streamEnds().y; // tu konczy sie strumien, takze po puszczeniu butelki
          for (let i = 0; i < n; i++) drop(mo.x - 1 + (Math.random() - 0.5) * (1 + flow * 2.5), mo.y + Math.random() * 3, -6 - flow * 12 + (Math.random() - 0.5) * 4, 20 + Math.random() * 20, held.id, false, surface);
        } else if (!pour) held.fill += (0.72 - held.fill) * Math.min(1, dt * 2);
      }

      // krople: spadaja na powierzchnie cieczy, tam pryskaja
      const end = held ? streamEnds() : null;
      for (const d of [...drops]) {
        d.px = d.x; d.py = d.y;
        d.vy += 260 * dt;
        d.x += d.vx * dt; d.y += d.vy * dt;
        d.life -= dt * (d.free ? 1.9 : 0.8);
        if (d.floor && d.y >= d.floor) {
          d.life = 0;
          if (Math.random() < 0.4) drop(d.x, d.floor - 1, (Math.random() - 0.5) * 40, -14 - Math.random() * 24, d.id, true);
          continue;
        }
        if (!d.free && end && d.y >= end.y) {
          d.life = 0;
          if (Math.random() < 0.3) drop(d.x, end.y - 1, (Math.random() - 0.5) * 46, -18 - Math.random() * 34, d.id, true);
        }
      }
      drops = drops.filter((d) => d.life > 0 && d.y < H);
      for (const d of drops) {
        g.fillStyle = d.free ? potionInk[d.id].lite : potionInk[d.id].main;
        const py = d.py == null ? d.y : d.py;
        const y0 = Math.round(Math.min(py, d.y)), y1 = Math.round(Math.max(py, d.y));
        g.fillRect(Math.round(d.x), y0, d.free ? 1 : 2, d.free ? 1 : Math.max(1, y1 - y0));
      }
      for (const q of puddles) {
        q.age += dt;
        const w = Math.round(Math.min(1, Math.max(0, q.age) * 5) * 13 * Math.min(1, (2.2 - q.age) * 1.4));
        if (w < 1) continue;
        g.fillStyle = potionInk[q.id].main;
        g.fillRect(Math.round(q.x - w), Math.round(q.y), w * 2, 1);
        g.fillRect(Math.round(q.x - w * 0.7), Math.round(q.y) - 1, Math.round(w * 1.4), 1);
        g.fillStyle = potionInk[q.id].lite;
        g.fillRect(Math.round(q.x - w * 0.5), Math.round(q.y) - 1, Math.max(1, Math.round(w * 0.5)), 1);
      }
      puddles = puddles.filter((q) => q.age < 2.2);
      if (held && held.inside) Art.bottle(g, held.id, held.bx, held.by, { angle: held.angle, fill: held.fill, t, corked: !held.target && !pour, fg, bg });

      // dymek: kolor i ile go juz jest
      const c = held && pourClip();
      pourTip.hidden = !c;
      if (!c) return;
      const pct = Math.round(mixOf(c, held.id) * 100);
      const many = pour ? pour.clips.length : held.marks.length;
      const text = `${pct}%${pct === 100 ? ' FULL' : ''}${many > 1 ? ` · ${many} clips` : ''}`;
      const tip = pour ? (pourCount < 4 ? '← faster · slower →' : '') : held.mode === 'carry' ? 'Hold to pour · scroll ±5%' : 'Hold still to pour';
      if (pourTip.dataset.text !== text + tip) {
        pourTip.dataset.text = text + tip;
        const barEl = el('span', 'forge-pour-bar'), fillEl = el('i');
        fillEl.style.width = `${pct}%`;
        barEl.append(fillEl);
        pourTip.replaceChildren(el('b', null, text), barEl, ...(tip ? [el('span', 'forge-pour-sub', tip)] : []));
      }
      // dymek nad klipem, obok butelki - fala zostaje odslonieta
      const x = clamp(held.bx * PX + 66, 8, root.clientWidth - pourTip.offsetWidth - 8);
      const y = clamp(c.node.getBoundingClientRect().top - rr.top - pourTip.offsetHeight - 8, 4, root.clientHeight - 70);
      pourTip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    }

    // ---------- co jest na klipie (klik w znaczek) ----------
    function closeMix() {
      if (!mixFor) return;
      const { box, away, clip } = mixFor;
      const inside = box.contains(document.activeElement);
      mixFor = null;
      box.remove();
      window.removeEventListener('pointerdown', away, true);
      if (inside && keyNav && clips.includes(clip)) clip.node.focus();
    }
    function toggleMix(c) {
      const same = mixFor && mixFor.clip === c;
      closeMix();
      if (same) return;
      const box = el('div', 'forge-mix');
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-label', 'Potions on this clip');
      const away = (e) => {
        if (!box.contains(e.target) && !(c.badge && c.badge.contains(e.target))) closeMix();
      };
      mixFor = { clip: c, box, away };
      window.addEventListener('pointerdown', away, true);
      const change = (what, fn) => { // zmien, zapamietaj (Ctrl+Z), narysuj, zagraj
        fn();
        commit(`${what} on ${c.src.name}`);
        draw();
        if (mixFor && keyNav && !box.contains(document.activeElement)) box.querySelector('button, input').focus();
        afterPotion(c);
      };
      const draw = () => {
        if (!c.fx.length) return closeMix();
        const rows = c.fx.map((p, i) => {
          const name = cap(p.id); // tylko dla czytnika ekranu
          const row = el('div', 'forge-mix-row' + (p.on === false ? ' off' : ''));
          row.dataset.potion = p.id;
          row.style.setProperty('--potion', window.SKPotions.COLORS[p.id]);
          const on = el('button', 'forge-mix-on');
          on.title = p.on === false ? 'Turn it on' : 'Turn it off for a moment';
          on.setAttribute('aria-label', `${name} on / off`);
          on.setAttribute('aria-pressed', String(p.on !== false));
          on.append(Art.mini(p.id, fg));
          on.addEventListener('click', () => change('Potion on / off', () => { p.on = p.on === false; }));
          const sl = el('input', 'forge-voice-slider forge-mix-slider');
          Object.assign(sl, { type: 'range', min: 1, max: 100, step: 1 });
          sl.value = String(Math.round(p.mix * 100));
          sl.setAttribute('aria-label', `${name} amount`);
          const val = el('span', 'forge-mix-val', `${sl.value}%`);
          sl.addEventListener('input', () => {
            p.mix = Number(sl.value) / 100;
            val.textContent = `${sl.value}%`;
            drawClip(c);
          });
          sl.addEventListener('change', () => {
            commit(`Potion on ${c.src.name}`, { key: `mix${c.id}${p.id}` });
            afterPotion(c);
            sayMix([c], p.id);
          });
          const up = el('button', 'forge-mix-btn', '▲');
          up.title = 'Pour this one earlier (the order changes the sound)';
          up.setAttribute('aria-label', `Move ${name} earlier`);
          up.disabled = i === 0;
          up.addEventListener('click', () => change('Potion order', () => c.fx.splice(i - 1, 0, ...c.fx.splice(i, 1))));
          const rm = el('button', 'forge-mix-btn', '×');
          rm.title = 'Wash this potion off';
          rm.setAttribute('aria-label', `Wash off ${name}`);
          rm.addEventListener('click', () => change('Wash off a potion', () => { c.fx = c.fx.filter((q) => q !== p); }));
          row.append(on, sl, val, up, rm);
          return row;
        });
        const wash = el('button', 'forge-btn forge-mix-wash', 'WASH OFF ALL');
        wash.addEventListener('click', () => change('Wash off all', () => { c.fx = []; }));
        // przytrzymaj = klip bez mikstur, pusc = z miksturami (porownanie A/B)
        const dry = el('button', 'forge-btn forge-mix-wash forge-mix-dry', 'HOLD: DRY');
        dry.title = 'Hold to hear the clip without potions, let go to hear it with them';
        const dryOn = () => {
          if (dry.classList.contains('on')) return;
          dry.classList.add('on');
          hearDry(c);
        };
        const dryOff = () => {
          if (!dry.classList.contains('on')) return;
          dry.classList.remove('on');
          hearClip(c);
        };
        dry.addEventListener('pointerdown', (e) => {
          if (e.button !== 0) return;
          try { dry.setPointerCapture(e.pointerId); } catch {}
          dryOn();
        });
        for (const t of ['pointerup', 'pointercancel', 'blur']) dry.addEventListener(t, dryOff);
        dry.addEventListener('keydown', (e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          e.stopPropagation();
          dryOn();
        });
        dry.addEventListener('keyup', dryOff);
        const keep = el('button', 'forge-btn forge-mix-wash', 'SAVE MIX');
        keep.title = 'Put this mix on your shelf, ready for other clips';
        keep.addEventListener('click', () => saveBrew(c));
        const acts = el('div', 'forge-mix-acts');
        acts.append(dry, keep, wash);
        box.replaceChildren(...rows, acts);
      };
      draw();
      root.append(box);
      const r = root.getBoundingClientRect(), b = (c.badge || c.node).getBoundingClientRect();
      if (keyNav) box.querySelector('input').focus();
      const x = clamp(b.right - r.left - box.offsetWidth, 12, root.clientWidth - box.offsetWidth - 12);
      const below = b.bottom - r.top + 8;
      const floor = cabOpen ? lanesEl.getBoundingClientRect().bottom - r.top : root.clientHeight - 12; // otwarta polka zostaje odslonieta
      const y = below + box.offsetHeight > floor ? b.top - r.top - box.offsetHeight - 8 : below;
      Object.assign(box.style, { left: `${x}px`, top: `${Math.max(12, y)}px` });
    }

    // ---------- klawisze (gdy zakladka Forge jest otwarta) ----------
    // ---------- SMIETNIK ----------
    // duzy hitbox: wystarczy rzucic klip "w okolice" kosza
    function overTrash(ev) {
      const r = trashEl.getBoundingClientRect();
      return ev.clientX >= r.left - 70 && ev.clientX <= r.right + 70 && ev.clientY >= r.top - 80 && ev.clientY <= r.bottom + 40;
    }
    function paintTrash(open) {
      paintInto(trashCanvas, oneBit(TW, TH, (g) => drawTrash(g, open), fg, bg));
    }
    function setTrashOpen(open) {
      if (trashEl.classList.contains('open') === open) return;
      trashEl.classList.toggle('open', open);
      paintTrash(open);
    }
    function throwAway(list) {
      list = [].concat(list);
      const name = namesOf(list);
      removeClips(list);
      for (const c of list) c.node.classList.remove('to-trash');
      const step = commit(`Delete ${name}`);
      setTrashOpen(true);
      trashEl.classList.remove('gulp');
      void trashEl.offsetWidth;
      trashEl.classList.add('gulp');
      setTimeout(() => setTrashOpen(false), 260);
      deps.toast(`${name} went to the trash.`, false, { icon: 'loop', label: 'Undo', onClick: () => bringBack(step) });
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
      putBack();
      knife = true;
      stopAudition();
      root.style.setProperty('--knife-cursor', knifeCursor);
      root.classList.add('knife-on');
      knifeBtn.classList.add('held');
      updateHint();
      window.addEventListener('pointerdown', knifeDown, true);
      window.addEventListener('contextmenu', knifeMenu, true);
    }
    function dropKnife() {
      if (!knife) return;
      knife = false;
      root.classList.remove('knife-on');
      knifeBtn.classList.remove('held');
      updateHint();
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
      if (ev.button === 2) ev.stopPropagation(); // prawy klik tylko odklada noz (bez zaznaczania prostokatem)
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
      const cut = c.start + off * rt(c);
      if (off < MIN_LEN || (c.end - cut) / rt(c) < MIN_LEN) {
        deps.toast('Too close to the edge of the clip to cut there.');
        return false;
      }
      cutCount++;
      const oldEnd = c.end, oldFadeOut = c.fadeOut;
      c.end = cut;
      c.fadeOut = 0;
      c.fadeIn = Math.min(c.fadeIn, dur(c));
      const c2 = { ...c, id: nextId++, start: cut, end: oldEnd, at: c.at + off, fadeIn: 0, fadeOut: Math.min(oldFadeOut, (oldEnd - cut) / rt(c)) };
      for (const k of ['node', 'canvas', 'label', 'hIn', 'hOut', 'trimL', 'trimR', 'badge', 'tailEl', 'wet', 'wetJob']) delete c2[k];
      c2.fx = copyFx(c); // obie polowki zostaja polane, ale kazda osobno
      clips.push(c2);
      makeClipNode(c2);
      drawClip(c);
      select(c2);
      changed();
      commit(`Cut ${c.src.name}`);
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
    const addVoiceBtn = el('button', 'forge-clear forge-voice-btn', 'Generate');
    addVoiceBtn.title = 'Make a WAV file from the text – it shows up below: click to listen, drag onto a lane or out of the app';
    const btnRow = el('div', 'forge-voice-btns');
    btnRow.append(speakBtn, addVoiceBtn);
    // wygenerowane pliki (ostatnie 6): waveform + nazwa, jak sample z listy
    const voiceFiles = el('ul', 'forge-voice-files');
    const voiceHelp = el('div', 'forge-voice-help',
      'English spelling rules. If a word sounds wrong, spell it the way it sounds ("nite", "kassel") or type phonemes in brackets: [HH AH0 L OW1].');
    voicePane.append(voiceText, presetRow, ...sliderRows, btnRow, voiceFiles, voiceHelp);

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
        const name = `Voice: ${text.length > 24 ? text.slice(0, 23) + '…' : text}`;
        const src = { path: res.path, name, sub: 'Voice', group: 'Voice' };
        let buf;
        try {
          buf = await loadBuffer(res.path);
        } catch {
          return deps.toast("Couldn't read the voice file.", true);
        }
        const li = el('li', 'forge-voice-file');
        li.title = 'Click to listen · drag onto a lane, or out of the app into your DAW or a folder';
        const cv = el('canvas', 'forge-voice-wave');
        li.append(cv, el('span', 'forge-item-name', text), el('span', 'forge-item-sub', `${buf.duration.toFixed(2)} s`));
        li.addEventListener('pointerdown', (e) => {
          if (e.button !== 0 || forging) return;
          e.preventDefault();
          sourceDrag(e, [src], li, () => auditionSource(src, li));
        });
        voiceFiles.prepend(li);
        while (voiceFiles.children.length > 6) voiceFiles.lastChild.remove();
        requestAnimationFrame(() => {
          const dpr = window.devicePixelRatio || 1;
          const W = Math.round((cv.clientWidth || 200) * dpr), H = Math.round((cv.clientHeight || 28) * dpr);
          cv.width = W; cv.height = H;
          const g = cv.getContext('2d');
          g.fillStyle = css('--tree') || bg;
          g.fillRect(0, 0, W, H);
          waveInto(g, buf, W, H, fg);
        });
        auditionSource(src, li);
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
      if (e.key === 'Escape') stopAudition(); // Esc zawsze ucisza odsluch
      if (e.key === 'Escape' && mixFor && mixFor.box.contains(e.target)) {
        closeMix();
        return true;
      }
      if (e.target.closest && e.target.closest('input, textarea, select')) return false;
      // Tabem na przycisku: Spacja i Enter naciskaja przycisk, nie Play
      if (keyNav && (e.code === 'Space' || e.key === 'Enter') && e.target.closest && e.target.closest('button') && root.contains(e.target)) return true;
      const onClip = !held && !knife && !forging && !e.ctrlKey && !e.metaKey && !e.altKey && clips.find((c) => c.node === e.target);
      if (onClip && e.key.startsWith('Arrow')) {
        e.preventDefault();
        stepClip(onClip, e.key);
        return true;
      }
      if (onClip && e.key === 'Enter') { // lista mikstur, a na suchym klipie: polka z butelkami
        e.preventDefault();
        if (onClip.fx.length) toggleMix(onClip);
        else if (potionsOn) {
          setCabinet(true);
          shelf[0].node.focus();
        }
        return true;
      }
      if (forging) {
        skipForgeFx();
        return true;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
        return true;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && ['z', 'y'].includes(e.key.toLowerCase())) {
        e.preventDefault();
        if (e.key.toLowerCase() === 'y' || e.shiftKey) redo();
        else undo();
        return true;
      }
      if (e.key.toLowerCase() === 'p' && potionsOn && !e.ctrlKey && !e.metaKey && !e.altKey) {
        setCabinet(!cabOpen);
        return true;
      }
      if (e.key === 'Escape' && (held || mixFor || (!knife && (playing || playWait || cabOpen)))) {
        if (held) putBack();
        else if (mixFor) closeMix();
        else if (playing || playWait) stop(true);
        else setCabinet(false);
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
      if ((e.key === 'Delete' || e.key === 'Backspace') && (selected || picked.size)) {
        if (!midEdit()) deleteClips(chosen());
        return true;
      }
      if (e.key.toLowerCase() === 'r' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        reverseClips(chosen());
        return true;
      }
      if (e.key.toLowerCase() === 'f' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        fitView(true);
        render();
        return true;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && clips.length) {
        e.preventDefault(); // bez zaznaczania tekstu calego okna
        picked.clear();
        for (const c of clips) picked.add(c);
        selected = clips[clips.length - 1];
        paintSelection();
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

    if (window.applyPixelIcons) window.applyPixelIcons(bar); // ikona Play od razu, nie dopiero po pierwszym graniu
    const ro = new ResizeObserver(() => render());
    ro.observe(lanesEl);
    new ResizeObserver(() => paintScene()).observe(foot);
    paintStatic();
    updateHint();

    return {
      show() {
        visible = true;
        document.body.classList.add('forge-on');
        refreshSources();
        paintStatic();
        applySink();
        requestAnimationFrame(() => {
          paintScene();
          render();
        });
        if (cabOpen) runPotions();
        cancelAnimationFrame(loopRaf);
        last = performance.now();
        loopRaf = requestAnimationFrame(loop);
      },
      hide() {
        visible = false;
        document.body.classList.remove('forge-on');
        cancelAnimationFrame(loopRaf);
        if (pour) pour.mute = true;
        putBack();
        stop();
        stopAudition();
        dropKnife();
        closeMix();
        if (deps.hideToast) deps.hideToast(); // "Undone…", "Lanes cleared": w innej zakladce nic juz nie mowi
      },
      refreshPalette() {
        paintStatic();
        render();
        drawPreview();
      },
      refreshSources,
      remeasure() {
        itemH = 0;
        renderWindow(true);
      },
      onKey,
      applySink,
      addClips,
      hoverLane,
      clipCount: () => clips.length,
      stretchedCount: () => clips.filter((c) => rt(c) !== 1).length,
      sourceCount: () => (sourceList || []).length,
      cutCount: () => cutCount,
      marqueeCount: () => marqueeCount,
      knifeHeld: () => knife,
      potionHeld: () => (held ? held.id : null),
      pourCount: () => pourCount,
      cabinetOpen: () => cabOpen,
      // do testow
      potions: () => clips.map(copyFx),
      names: () => clips.map((c) => c.src.name),
      lanes: () => clips.map((c) => c.lane),
      brews: () => brews.map((m) => m.map((p) => ({ ...p }))),
      hearing: () => (audition ? { dry: !!audition.dry, dur: audition.dur } : null),
      tails: () => clips.map(tailOf),
      pouring: () => !!pour,
      busy: () => !!playWait || clips.some((c) => c.wetJob),
      isPlaying: () => !!playing,
      sounding,
      live: () => (live ? { clip: live.c.src.name, loop: live.loop, swaps: live.swaps, key: live.key } : null),
      liveSwaps: () => liveSwaps,
      undoSteps: () => undoStack.map((s) => s.label),
      waveContrast: () => clips.map((c) => Math.min(...fxOf(c).map((p) => contrast(waveInk(c), potionInk[p.id].main)))),
      xfadeCount: () => xfadeCount(),
      selectedCount: () => chosen().length,
      request: () => mixRequest('test'), // do testow
      view: () => ({ viewStart, viewDur, userZoom, lanesW: lanesW(), rulerW: ruler.clientWidth }), // do testow
    };
  }

  // Edytor kategorii: kategoria -> podkategoria -> szczegol (kolejne listy pojawiaja sie, gdy jest z czego wybrac).
  // Wartosc = najglebszy wybrany wezel; "Any" na danym poziomie = sam rodzic.
  function SKCategoryPicker(categories, value) {
    const tree = categories().map((b) => ({ id: b.id, label: b.label, children: b.leaves }));
    const wrap = el('div', 'forge-tag-picker-row');
    // sciezka do wartosci startowej (moze byc glebiej niz drzewko - wtedy najblizszy rodzic)
    const path = [];
    (function find(nodes) {
      for (const n of nodes) {
        if (value && (value === n.id || value.startsWith(n.id + '.'))) {
          path.push(n.id);
          if (n.children && n.children.length) find(n.children);
          return;
        }
      }
    })(tree);
    if (!path.length && tree[0]) path.push(tree[0].id, ...(tree[0].children && tree[0].children[0] ? [tree[0].children[0].id] : []));
    const levels = ['Category', 'Type', 'Detail', 'More'];
    function draw() {
      wrap.replaceChildren();
      let nodes = tree;
      for (let depth = 0; nodes && nodes.length && depth < 4; depth++) {
        const sel = el('select', 'px-select forge-tag-select');
        sel.setAttribute('aria-label', levels[depth]);
        if (depth > 0) sel.append(new Option(`Any ${levels[depth].toLowerCase()}`, ''));
        for (const n of nodes) sel.append(new Option(n.label, n.id));
        sel.value = path[depth] || '';
        const d = depth, level = nodes; // petla nadpisuje "nodes" - handler musi miec swoj poziom
        sel.addEventListener('change', () => {
          path.length = d;
          if (sel.value) {
            path.push(sel.value);
            // pierwsza podkategoria od razu (kategoria sama w sobie to za szeroko)
            const node = level.find((n) => n.id === sel.value);
            if (d === 0 && node && node.children && node.children[0]) path.push(node.children[0].id);
          }
          draw();
          const next = wrap.querySelectorAll('select')[d + 1];
          if (next) next.focus();
        });
        wrap.append(sel);
        const chosen = nodes.find((n) => n.id === path[depth]);
        nodes = chosen ? chosen.children : null;
      }
    }
    draw();
    wrap.value = () => path[path.length - 1] || '';
    return wrap;
  }

  window.SKForge = { create, categoryPicker: SKCategoryPicker };
})();
