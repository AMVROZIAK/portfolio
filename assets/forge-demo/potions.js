// potions.js
// Mikstury z Forge: piec kolorow, kazdy to inny lancuch obrobki dzwieku.
// Ten sam kod liczy podglad (w oknie) i zapis WAV / drag-out (wav.js w procesie glownym),
// wiec plik brzmi dokladnie tak, jak w podgladzie. Wszystko jest w sekundach i hercach
// (nie w probkach), a losowosc ma stale ziarno - wynik nie zalezy od komputera.
//
// SKPotions.apply(kanaly, sampleRate, [{ id, mix }]) -> { chans: [L, R], tail }
//   wynik jest zawsze stereo i moze byc dluzszy od wejscia (ogon); tail = ile sekund doszlo.
//
// UWAGA: w interfejsie pokazujemy TYLKO kolory. Co robi ktora mikstura, user odkrywa uchem.

(() => {
  const IDS = ['blue', 'red', 'green', 'yellow', 'purple'];
  const COLORS = { blue: '#3b82f6', red: '#ef4444', green: '#22c55e', yellow: '#eab308', purple: '#a855f7' };
  const MAX_TAIL = 12; // s, na jedna miksture
  const MAX_CLIP = 120; // s: dluzszych klipow nie polewamy (liczyloby sie za dlugo)

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

  // losowe liczby ze stalym ziarnem (mulberry32)
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ---------- klocki ----------
  // linia opozniajaca z odczytem miedzy probkami (Hermite 3. rzedu - bez przytlumiania gory)
  class Delay {
    constructor(len) {
      let n = 8;
      while (n < len + 8) n *= 2;
      this.b = new Float32Array(n);
      this.m = n - 1;
      this.w = 0;
    }
    write(x) { this.b[this.w] = x; this.w = (this.w + 1) & this.m; }
    // d = ile probek temu (1 = ostatnio zapisana)
    tap(d) { return this.b[(this.w - d) & this.m]; }
    read(d) {
      const i = Math.floor(d), f = d - i, b = this.b, m = this.m, p = this.w - i;
      const a0 = b[(p + 1) & m], a1 = b[p & m], a2 = b[(p - 1) & m], a3 = b[(p - 2) & m];
      const c1 = 0.5 * (a2 - a0), c2 = a0 - 2.5 * a1 + 2 * a2 - 0.5 * a3, c3 = 0.5 * (a3 - a0) + 1.5 * (a1 - a2);
      return ((c3 * f + c2) * f + c1) * f + a1;
    }
  }
  // filtr jednobiegunowy: lp() = dol, hp() = gora
  class Pole {
    constructor(freq, sr) { this.k = 1 - Math.exp((-2 * Math.PI * Math.min(freq, sr * 0.45)) / sr); this.z = 0; }
    lp(x) { return (this.z += this.k * (x - this.z)); }
    hp(x) { return x - this.lp(x); }
  }

  function peakOf(chans) {
    let p = 0;
    for (const c of chans) for (let i = 0; i < c.length; i++) { const v = Math.abs(c[i]); if (v > p) p = v; }
    return p;
  }
  function rmsOf(chans, n = chans[0].length) {
    let s = 0;
    for (const c of chans) for (let i = 0; i < n; i++) s += c[i] * c[i];
    return Math.sqrt(s / (n * chans.length));
  }
  function scale(chans, g) {
    for (const c of chans) for (let i = 0; i < c.length; i++) c[i] *= g;
  }
  function extend(ch, n) {
    const out = new Float32Array(n);
    out.set(ch.subarray(0, Math.min(n, ch.length)));
    return out;
  }
  // suchy + mokry (mokry wyrownany glosnoscia do suchego, zeby procent nie byl po prostu "glosniej")
  function blend(dry, wet, dryG, wetG, rmsIn) {
    const n = dry[0].length;
    const rw = rmsOf(wet, n);
    const g = rw > 1e-7 ? Math.min(4, rmsIn / rw) * wetG : wetG;
    return wet.map((w, c) => {
      const d = dry[c] || dry[0];
      const out = new Float32Array(w.length);
      for (let i = 0; i < w.length; i++) out[i] = (i < n ? d[i] * dryG : 0) + w[i] * g;
      return out;
    });
  }

  // Poglos plytowy wg opublikowanego ukladu J. Dattorro ("Effect Design, Part 1", 1997).
  class Plate {
    constructor(sr, { decay = 0.6, damp = 6000, band = 9000, pre = 0.008 } = {}) {
      const s = sr / 29761;
      const D = (n) => new Delay(Math.ceil(n * s) + 40);
      this.s = s;
      this.sr = sr;
      this.decay = decay;
      this.pre = D(pre * 29761 + 4);
      this.preN = Math.max(1, Math.round(pre * sr));
      this.bw = new Pole(band, sr);
      this.dc = new Pole(30, sr);
      this.inAp = [[142, 0.75], [107, 0.75], [379, 0.625], [277, 0.625]].map(([n, g]) => ({ d: D(n), n: Math.round(n * s), g }));
      const side = (mod, d1, ap, d2) => ({
        mod: D(mod), modN: mod * s, d1: D(d1), d1n: Math.round(d1 * s), lp: new Pole(damp, sr),
        ap: D(ap), apN: Math.round(ap * s), d2: D(d2), d2n: Math.round(d2 * s), out: 0,
      });
      this.a = side(672, 4453, 1800, 3720);
      this.b = side(908, 4217, 2656, 3163);
      this.ph = 0;
      this.L = 0;
      this.R = 0;
    }
    side(t, x, lfo) {
      const { s, decay } = this;
      const v = t.mod.read(t.modN + lfo * 10 * s);
      const u = x + 0.7 * v; // dyfuzor z wolna modulacja: ogon nie "dzwoni" metalicznie
      t.mod.write(u);
      const y1 = v - 0.7 * u;
      const d = t.d1.tap(t.d1n);
      t.d1.write(y1);
      const z = t.lp.lp(d) * decay;
      const w = t.ap.tap(t.apN);
      const q = z + 0.5 * w;
      t.ap.write(q);
      const o = t.d2.tap(t.d2n);
      t.d2.write(w - 0.5 * q);
      return o;
    }
    step(x) {
      this.pre.write(this.dc.hp(x));
      let v = this.bw.lp(this.pre.tap(this.preN));
      for (const p of this.inAp) {
        const d = p.d.tap(p.n);
        const u = v - p.g * d;
        p.d.write(u);
        v = d + p.g * u;
      }
      this.ph += (2 * Math.PI * 0.9) / this.sr;
      const a = this.a, b = this.b, outA = a.out, outB = b.out;
      a.out = this.side(a, v + this.decay * outB, Math.sin(this.ph));
      b.out = this.side(b, v + this.decay * outA, Math.cos(this.ph * 0.83));
      const T = (d, n) => d.tap(Math.max(1, Math.round(n * this.s)));
      this.L = 0.6 * (T(b.d1, 266) + T(b.d1, 2974) - T(b.ap, 1913) + T(b.d2, 1996) - T(a.d1, 1990) - T(a.ap, 187) - T(a.d2, 1066));
      this.R = 0.6 * (T(a.d1, 353) + T(a.d1, 3627) - T(a.ap, 1228) + T(a.d2, 2673) - T(b.d1, 2111) - T(b.ap, 335) - T(b.d2, 121));
    }
  }

  // ---------- BLUE ----------
  function blue(L, R, sr, m) {
    const n = L.length, inDur = n / sr;
    const tail = 0.8 + m * 5;
    const N = n + Math.round(tail * sr);
    const gl = new Float32Array(N), gr = new Float32Array(N);
    const rnd = rng(0xb1e);
    // chmura ziaren: krotkie wycinki z tego, co przed chwila zagralo (po koncu klipu - z jego ostatniej czesci)
    const rate = lerp(26, 52, m), size0 = 0.07, size1 = lerp(0.13, 0.24, m);
    const spray = lerp(0.06, 0.4, m);
    const after = lerp(0.15, 1.1, m);
    for (let t = 0; t < inDur + after; t += (0.5 + rnd()) / rate) {
      const len = lerp(size0, size1, rnd());
      const r = rnd();
      const pitch = (r < 0.62 ? 1 : r < 0.86 ? 2 : 0.5) * Math.pow(2, (rnd() - 0.5) * 0.03);
      const back = rnd() * spray;
      const src = clamp(Math.min(t, inDur) - back, 0, Math.max(0, inDur - 0.01));
      const pan = rnd(), fade = t > inDur ? 1 - (t - inDur) / after : 1;
      const gL = Math.cos((pan * Math.PI) / 2) * fade, gR = Math.sin((pan * Math.PI) / 2) * fade;
      const frames = Math.floor(len * sr), o = Math.floor(t * sr), rev = rnd() < 0.18;
      const w = (2 * Math.PI) / frames;
      for (let i = 0; i < frames && o + i < N; i++) {
        const p = src * sr + (rev ? frames - i : i) * pitch;
        const k = Math.floor(p);
        if (k + 1 >= n) { if (rev) continue; else break; }
        const f = p - k, env = 0.5 - 0.5 * Math.cos(w * i);
        gl[o + i] += (L[k] + (L[k + 1] - L[k]) * f) * env * gL;
        gr[o + i] += (R[k] + (R[k + 1] - R[k]) * f) * env * gR;
      }
    }
    scale([gl, gr], 1 / Math.sqrt(Math.max(1, rate * ((size0 + size1) / 2) * 0.5)));
    const plate = new Plate(sr, { decay: lerp(0.35, 0.82, m), damp: lerp(4200, 6500, m), band: 9500, pre: 0.012 });
    const toPlate = lerp(0.35, 0.8, m), cloud = lerp(0.8, 0.55, m);
    for (let i = 0; i < N; i++) {
      const dry = i < n ? (L[i] + R[i]) * 0.18 : 0;
      plate.step((gl[i] + gr[i]) * 0.5 * toPlate + dry);
      gl[i] = gl[i] * cloud + plate.L;
      gr[i] = gr[i] * cloud + plate.R;
    }
    return [[gl, gr], lerp(1, 0.35, m * m), lerp(0.12, 0.95, Math.pow(m, 0.8))];
  }

  // ---------- RED ----------
  // 4x nadprobkowanie wokol przesteru: bez "cyfrowych" gwizdow od skladowych ponad pasmem
  const FIR = (() => {
    const len = 63, h = new Float64Array(len), c = (len - 1) / 2, fc = 0.23 / 2; // odciecie ~0.92 pasma zrodla
    let sum = 0;
    for (let i = 0; i < len; i++) {
      const x = i - c;
      const s = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
      h[i] = s * (0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (len - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (len - 1)));
      sum += h[i];
    }
    return h.map((v) => v / sum);
  })();
  function drive4x(x, fn) {
    const n = x.length, T = FIR.length, out = new Float32Array(n);
    // w gore: 4 fazy filtra
    const M = 4, up = new Float32Array(n * M + T);
    for (let i = 0; i < n * M + T; i++) {
      let a = 0;
      for (let k = i % M; k < T; k += M) {
        const j = (i - k) / M;
        if (j < 0) break;
        if (j < n) a += x[j] * FIR[k];
      }
      up[i] = fn(a * M);
    }
    // w dol, z wyrownaniem opoznienia obu filtrow (T - 1 probek)
    for (let i = 0; i < n; i++) {
      let a = 0;
      const p = i * M + T - 1;
      for (let k = 0; k < T; k++) { const j = p - k; if (j < up.length) a += up[j] * FIR[k]; }
      out[i] = a;
    }
    return out;
  }
  function red(L, R, sr, m) {
    const pk = Math.max(1e-6, peakOf([L, R]));
    const g = Math.pow(10, lerp(3, 34, Math.pow(m, 0.9)) / 20) / pk;
    const bias = 0.12 + 0.18 * m, off = Math.tanh(bias);
    const sat = (x) => Math.tanh(x + bias) - off; // lekka asymetria = cieplejsze, parzyste harmoniczne
    const crush = smooth(0.25, 1, m);
    const hold = Math.min(1, lerp(26000, 5200, Math.pow(crush, 0.7)) / sr);
    const steps = Math.pow(2, lerp(13, 4.2, crush) - 1);
    const out = [L, R].map((ch) => {
      const pre = new Pole(140, sr), dc = new Pole(18, sr), top = new Pole(lerp(16000, 9000, m), sr);
      const a = new Float32Array(ch.length);
      for (let i = 0; i < ch.length; i++) a[i] = (pre.hp(ch[i]) + pre.z * lerp(1, 0.6, m)) * g; // mniej dolu w przester = bas nie charczy
      const b = drive4x(a, sat);
      let phase = 1, held = 0;
      const wet = 0.85 * crush;
      for (let i = 0; i < b.length; i++) {
        const x = dc.hp(b[i]);
        phase += hold;
        if (phase >= 1) { phase -= 1; held = Math.round(x * steps) / steps; }
        b[i] = top.lp(x + (held - x) * wet);
      }
      return b;
    });
    return [out, lerp(1, 0, smooth(0, 0.35, m)), lerp(0.25, 1, smooth(0, 0.35, m))];
  }

  // ---------- GREEN ----------
  function green(L, R, sr, m) {
    const time = 0.29, fb = lerp(0.3, 0.78, m);
    const tail = Math.min(MAX_TAIL, time * (Math.log(0.002) / Math.log(fb)) + 0.8);
    const n = L.length, N = n + Math.round(tail * sr);
    const a = new Delay(time * sr * 1.1), b = new Delay(time * sr * 1.1);
    const la = new Pole(3400, sr), lb = new Pole(3000, sr), ha = new Pole(190, sr), hb = new Pole(190, sr);
    const plate = new Plate(sr, { decay: lerp(0.3, 0.6, m), damp: 3800, band: 6000, pre: 0.004 });
    const wl = new Float32Array(N), wr = new Float32Array(N);
    const space = lerp(0.12, 0.4, m);
    const base = time * sr, wow = 0.0011 * sr, flut = 0.00012 * sr;
    for (let i = 0; i < N; i++) {
      const t = i / sr;
      const w = Math.sin(2 * Math.PI * 0.55 * t) * wow + Math.sin(2 * Math.PI * 5.3 * t) * flut;
      const ea = a.read(base + w), eb = b.read(base - w);
      // petla jak tasma: kazde powtorzenie ciemniejsze i lekko nasycone; odbija sie lewo - prawo
      const x = i < n ? (L[i] + R[i]) * 0.5 : 0;
      a.write(Math.tanh(ha.hp(la.lp(x + eb * fb)) * 1.15) / 1.15);
      b.write(Math.tanh(hb.hp(lb.lp(ea * Math.sqrt(fb))) * 1.15) / 1.15);
      plate.step((ea + eb) * 0.5);
      wl[i] = ea + eb * 0.25 + plate.L * space;
      wr[i] = eb * 0.95 + ea * 0.25 + plate.R * space;
    }
    // echo gra obok suchego dzwieku, wiec poziom dobieramy po szczytach, nie po sredniej w trakcie klipu
    const pw = peakOf([wl, wr]), pd = peakOf([L, R]);
    if (pw > 1e-7) scale([wl, wr], pd / pw);
    return [[wl, wr], 1, lerp(0.14, 0.8, Math.pow(m, 0.85)), true];
  }

  // ---------- YELLOW ----------
  function yellow(L, R, sr, m) {
    const n = L.length, dur = n / sr, slap = 0.105;
    const N = n + Math.round((slap + 0.15 + m * 0.5) * sr);
    const fb = lerp(0.35, 0.86, m);
    const period = clamp(dur * 1.6, 0.9, 5); // przemiatanie slychac tez na krotkim dzwieku
    const lo = 0.00035 * sr, hi = lerp(0.0035, 0.0075, m) * sr, ratio = hi / lo;
    const fl = [L, R].map((ch, c) => {
      const d = new Delay(hi + 16), dc = new Pole(40, sr), damp = new Pole(11000, sr);
      const out = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        const ph = (i / sr / period) * 2 * Math.PI + (c ? 0.5 * Math.PI : 0);
        const del = lo * Math.pow(ratio, 0.5 + 0.5 * Math.cos(ph));
        const x = i < n ? ch[i] : 0;
        const e = d.read(Math.max(1, del));
        d.write(Math.tanh(dc.hp(damp.lp(x + e * fb))));
        out[i] = x * 0.6 + e;
      }
      return out;
    });
    // jedno odbicie, na krzyz miedzy kanalami
    const s = Math.round(slap * sr), g = lerp(0.12, 0.6, m);
    const lpL = new Pole(4200, sr), lpR = new Pole(4200, sr);
    const out = [new Float32Array(N), new Float32Array(N)];
    for (let i = 0; i < N; i++) {
      const j = i - s;
      out[0][i] = fl[0][i] + (j >= 0 ? lpL.lp(fl[1][j]) * g : 0);
      out[1][i] = fl[1][i] + (j >= 0 ? lpR.lp(fl[0][j]) * g : 0);
    }
    return [out, lerp(1, 0.15, smooth(0, 0.8, m)), lerp(0.2, 1, smooth(0, 0.8, m))];
  }

  // ---------- PURPLE ----------
  function purple(L, R, sr, m) {
    const n = L.length, N = n + Math.round(0.06 * sr);
    const d = new Delay(0.06 * sr);
    const haas = lerp(0.002, 0.016, m) * sr;
    const low = new Pole(220, sr); // bas zostaje na srodku
    const dr = new Delay(0.03 * sr), dl = new Delay(0.03 * sr);
    const wl = new Float32Array(N), wr = new Float32Array(N);
    const V = [[0.0113, 0.31, 0, 1], [0.0171, 0.43, 2.1, -1], [0.0234, 0.37, 4.2, 0.55], [0.0282, 0.53, 1.1, -0.55]]
      .map(([t, f, ph, pan]) => ({ t: t * sr, w: (2 * Math.PI * f) / sr, ph, gl: Math.sqrt((1 - pan) / 2), gr: Math.sqrt((1 + pan) / 2) }));
    const depth = lerp(0.0004, 0.0021, m) * sr, amt = lerp(0.18, 0.62, m), side = lerp(0.5, 1, m);
    for (let i = 0; i < N; i++) {
      const l = i < n ? L[i] : 0, r = i < n ? R[i] : 0, mid = (l + r) * 0.5;
      const bass = low.lp(mid);
      const hl = l - bass, hr = r - bass;
      dl.write(hl);
      dr.write(hr);
      // Haas: prawy kanal spozniony o kilka-kilkanascie ms, wyrownany glosnoscia, zeby obraz nie uciekal w lewo
      const late = dr.read(Math.max(1, haas));
      let a = bass + hl * 0.92, b = bass + (hr * (1 - side) + late * side) * 1.1;
      d.write(hl * 0.5 + hr * 0.5);
      for (const v of V) {
        const x = d.read(v.t + Math.sin(i * v.w + v.ph) * depth) * amt;
        a += x * v.gl;
        b += x * v.gr;
      }
      wl[i] = a;
      wr[i] = b;
    }
    return [[wl, wr], lerp(1, 0, smooth(0, 0.4, m)), lerp(0.3, 1, smooth(0, 0.4, m))];
  }

  const FX = { blue, red, green, yellow, purple };

  // ogon: cisza na koncu odpada, ostatnie milisekundy schodza do zera
  function trimTail(chans, n, sr, peak) {
    const th = Math.max(2e-5, peak * Math.pow(10, -60 / 20));
    let end = chans[0].length;
    while (end > n && Math.abs(chans[0][end - 1]) < th && Math.abs(chans[1][end - 1]) < th) end--;
    if (end > n) end = Math.min(chans[0].length, end + Math.round(0.01 * sr));
    const f = Math.min(end - n, Math.round(0.04 * sr));
    return chans.map((c) => {
      const o = c.slice(0, end);
      for (let i = 0; i < f; i++) o[end - 1 - i] *= i / f;
      return o;
    });
  }

  function active(stack) {
    return (Array.isArray(stack) ? stack : []).filter((p) => p && FX[p.id] && p.on !== false && p.mix > 0.004);
  }

  function apply(chans, sr, stack) {
    const list = active(stack);
    let cur = [chans[0], chans[1] || chans[0]];
    const n0 = chans[0].length;
    if (!list.length || !n0) return { chans: cur.map((c) => c.slice()), tail: 0 };
    for (const p of list) {
      const n = cur[0].length, pk = peakOf(cur);
      if (pk < 1e-6) break;
      const rms = rmsOf(cur);
      const [wet, dryG, wetG, raw] = FX[p.id](cur[0], cur[1], sr, clamp(p.mix, 0, 1));
      let out;
      if (raw) {
        out = wet.map((w, c) => {
          for (let i = 0; i < w.length; i++) w[i] = w[i] * wetG + (i < n ? cur[c][i] * dryG : 0);
          return w;
        });
      } else out = blend(cur, wet, dryG, wetG, rms);
      // zaden kolor nie robi sie glosniejszy od oryginalu (albo od 0.95, gdy oryginal byl cichy)
      const po = peakOf(out), top = Math.max(0.95, pk);
      if (po > top) scale(out, top / po);
      cur = trimTail(out, n, sr, Math.min(po, top));
    }
    return { chans: cur, tail: (cur[0].length - n0) / sr };
  }

  // ---------- watek w tle (podglad w oknie): liczenie nie zacina animacji ----------
  let worker = null, jobs = null, nextJob = 1;
  function applyAsync(chans, sr, stack) {
    if (worker === null) {
      try {
        worker = new Worker(window.SK_POTIONS_URL || 'potions.js'); // pokazowy Forge na stronie trzyma plik gdzie indziej
        jobs = new Map();
        worker.onmessage = (e) => {
          const j = jobs.get(e.data.id);
          jobs.delete(e.data.id);
          if (j) e.data.error ? j.no(new Error(e.data.error)) : j.ok(e.data.res);
        };
        worker.onerror = () => {
          worker = false; // bez watku: liczymy na miejscu
          for (const j of jobs.values()) { try { j.ok(apply(...j.args)); } catch (err) { j.no(err); } }
          jobs.clear();
        };
      } catch {
        worker = false;
      }
    }
    if (!worker) return Promise.resolve().then(() => apply(chans, sr, stack));
    return new Promise((ok, no) => {
      const id = nextJob++;
      jobs.set(id, { ok, no, args: [chans, sr, stack] });
      worker.postMessage({ id, chans, sr, stack });
    });
  }

  const api = { IDS, COLORS, MAX_CLIP, apply, applyAsync, active };
  if (typeof window !== 'undefined') window.SKPotions = api;
  else if (typeof importScripts === 'function') {
    self.onmessage = (e) => {
      const { id, chans, sr, stack } = e.data;
      try {
        const res = apply(chans, sr, stack);
        self.postMessage({ id, res }, res.chans.map((c) => c.buffer));
      } catch (err) {
        self.postMessage({ id, error: String((err && err.message) || err) });
      }
    };
  }
  if (typeof module !== 'undefined') module.exports = api;
})();
