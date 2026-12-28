// Pokazowy Forge na stronie: ten sam forge.js co w aplikacji, ale dzwieki z serwera
// i miks w przegladarce (bez zapisu na dysk, bez generatora glosu).
(async () => {
  const BASE = 'assets/forge-demo/';
  const PACKS = { 'cosy-ui': 'Cosy UI', 'scifi-ui': 'Sci-Fi UI', 'scifi-weapon-toolkit': 'Sci-Fi Weapon Toolkit' };
  const APP_URL = 'sample-kingdom.html#download';
  const root = document.getElementById('tab-forge');
  const toastEl = document.getElementById('toast');

  const list = await (await fetch(BASE + 'sounds.json')).json();
  const sources = list.map((s) => ({
    name: s.file.replace(/\.wav$/i, ''),
    sub: PACKS[s.pack] || s.pack,
    group: 'pack:' + s.pack,
    path: BASE + 'sounds/' + s.pack + '/' + s.file,
  }));
  const forged = []; // wykute w tej sesji (blob URL), na gorze listy

  let toastTimer = 0;
  function toast(text, isError = false, action = null) {
    toastEl.replaceChildren(Object.assign(document.createElement('span'), { textContent: text }));
    if (action) {
      const btn = document.createElement('button');
      btn.className = 'toast-action';
      if (action.icon) btn.append(pixelIcon(action.icon));
      btn.append(Object.assign(document.createElement('span'), { textContent: action.label }));
      btn.addEventListener('click', action.onClick);
      toastEl.append(btn);
    }
    toastEl.classList.toggle('error', isError);
    toastEl.hidden = false;
    requestAnimationFrame(() => toastEl.classList.add('show'));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.classList.remove('show');
      setTimeout(() => (toastEl.hidden = true), 250);
    }, action ? 7000 : 3200);
  }

  // ---------- miks jak w aplikacji (wav.js mixWav), tylko na AudioBufferach ----------
  let decodeCtx = null;
  const decoded = new Map();
  function decode(url) {
    if (!decoded.has(url)) {
      decodeCtx = decodeCtx || new AudioContext();
      decoded.set(url, fetch(url).then((r) => r.arrayBuffer()).then((b) => decodeCtx.decodeAudioData(b)));
    }
    return decoded.get(url);
  }
  function fades(chans, rate, fadeIn, fadeOut) {
    const n = chans[0].length;
    const fi = Math.min(n, Math.round(fadeIn * rate));
    const fo = Math.min(n - fi, Math.round(fadeOut * rate));
    for (const ch of chans) {
      for (let i = 0; i < fi; i++) ch[i] *= i / fi;
      for (let i = 0; i < fo; i++) ch[n - 1 - i] *= i / fo;
    }
  }
  async function mix(req) {
    const bufs = await Promise.all(req.clips.map((c) => decode(c.path)));
    const rate = bufs[0].sampleRate; // decodeAudioData daje jedna czestotliwosc (kontekstu)
    const wet = (c) => Array.isArray(c.fx) && c.fx.length > 0 && !!window.SKPotions; // polany mikstura: zawsze stereo
    const channels = bufs.some((b) => b.numberOfChannels > 1) || req.clips.some(wet) ? 2 : 1;
    const range = req.range || null;
    const t0 = range ? range.start : Math.min(...req.clips.map((c) => c.at));
    let total = range ? Math.max(1, Math.round((range.end - range.start) * rate)) : 0;
    const parts = await Promise.all(req.clips.map(async (c, k) => {
      const b = bufs[k], pace = c.rate > 0 ? c.rate : 1;
      let r = pace;
      const a = c.reverse ? Math.max(0, b.duration - c.end) : c.start, z = c.reverse ? Math.max(0, b.duration - c.start) : c.end;
      const from = Math.min(b.length - 1, Math.round(a * rate));
      const to = Math.min(b.length, Math.max(from + 1, Math.round(z * rate)));
      let ch = [];
      for (let i = 0; i < Math.min(2, b.numberOfChannels); i++) ch.push(b.getChannelData(i).slice(from, to));
      if (c.reverse) for (const d of ch) d.reverse();
      if (c.tone > 0 && window.SKWarp && Math.abs(c.tone / pace - 1) > 1e-4) { // Keep length: wysokosc osobno od dlugosci
        ch = await window.SKWarp.stretchAsync(ch, rate, c.tone / pace, c.tone);
        r = c.tone;
      }
      if (Math.abs(r - 1) > 1e-6) ch = ch.map((d) => Float32Array.from({ length: Math.max(1, Math.round(d.length / r)) }, (_, i) => {
        const p = i * r, n = Math.floor(p), f = p - n;
        return (d[n] || 0) * (1 - f) + (d[n + 1] || 0) * f;
      }));
      fades(ch, rate, Math.max(c.fadeIn || 0, 0.0005), Math.max(c.fadeOut || 0, 0.005));
      if (c.eq && window.SKEq) ch = window.SKEq.apply(ch, rate, c.eq);
      if (wet(c)) ch = (await window.SKPotions.applyAsync(ch, rate, c.fx)).chans;
      if (channels === 2 && ch.length === 1) ch = [ch[0], ch[0]];
      const offset = Math.round((c.at - t0) * rate);
      if (!range) total = Math.max(total, offset + ch[0].length);
      return { ch, offset, g: Math.pow(10, (Number(c.gain) || 0) / 20) };
    }));
    const out = [];
    for (let c = 0; c < channels; c++) out.push(new Float32Array(total));
    for (const { ch, offset, g } of parts) {
      for (let c = 0; c < channels; c++) {
        const src = ch[c], dst = out[c];
        const i0 = Math.max(0, -offset), i1 = Math.min(src.length, total - offset);
        for (let i = i0; i < i1; i++) dst[offset + i] += src[i] * g;
      }
    }
    if (range) fades(out, rate, 0.0005, 0.005);
    let peak = 0;
    for (const ch of out) for (let i = 0; i < ch.length; i++) peak = Math.max(peak, Math.abs(ch[i]));
    if (peak > 0.99) {
      const k = Math.pow(10, -0.3 / 20) / peak;
      for (const ch of out) for (let i = 0; i < ch.length; i++) ch[i] *= k;
    }
    return { blob: wavBlob(out, rate), seconds: total / rate };
  }
  function wavBlob(chans, rate) {
    const n = chans[0].length, nc = chans.length, bytes = n * nc * 2;
    const v = new DataView(new ArrayBuffer(44 + bytes));
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + bytes, true); str(8, 'WAVE'); str(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nc, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * nc * 2, true); v.setUint16(32, nc * 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, bytes, true);
    let o = 44;
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < nc; c++) {
        const s = Math.max(-1, Math.min(1, chans[c][i]));
        v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
        o += 2;
      }
    }
    return new Blob([v], { type: 'audio/wav' });
  }

  const getApp = () => {
    try { window.top.location.href = APP_URL; } catch { window.open(APP_URL, '_blank', 'noopener'); }
  };

  // ---------- menu klipu pod prawym przyciskiem (jak w aplikacji) ----------
  let menuEl = null;
  const menuOutside = (e) => { if (menuEl && !menuEl.contains(e.target)) closeMenu(); };
  const menuKeys = (e) => {
    const items = [...menuEl.querySelectorAll('button')], i = items.indexOf(document.activeElement);
    if (e.key === 'Escape') closeMenu();
    else if (e.key === 'ArrowDown') items[(i + 1) % items.length].focus();
    else if (e.key === 'ArrowUp') items[(i - 1 + items.length) % items.length].focus();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  function closeMenu() {
    if (!menuEl) return;
    menuEl.remove();
    menuEl = null;
    window.removeEventListener('pointerdown', menuOutside, true);
    window.removeEventListener('keydown', menuKeys, true);
    window.removeEventListener('blur', closeMenu);
    window.removeEventListener('resize', closeMenu);
  }
  function openMenu(x, y, items) {
    closeMenu();
    menuEl = Object.assign(document.createElement('div'), { className: 'ctx-menu' });
    menuEl.setAttribute('role', 'menu');
    for (const item of items) {
      const b = Object.assign(document.createElement('button'), { className: 'ctx-item' });
      b.setAttribute('role', 'menuitem');
      b.append(pixelIcon(item.icon), Object.assign(document.createElement('span'), { textContent: item.label }));
      b.addEventListener('click', () => { closeMenu(); item.onClick(); });
      menuEl.append(b);
    }
    document.body.append(menuEl);
    const r = menuEl.getBoundingClientRect();
    menuEl.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
    menuEl.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 4))}px`;
    window.addEventListener('pointerdown', menuOutside, true);
    window.addEventListener('keydown', menuKeys, true);
    window.addEventListener('blur', closeMenu);
    window.addEventListener('resize', closeMenu);
    menuEl.querySelector('button').focus({ preventScroll: true });
  }

  const forge = SKForge.create(root, {
    menu: openMenu,
    sources: () => forged.concat(sources),
    groupHeader: (key) => (key === 'forged'
      ? { label: 'Forged', art: pixelIcon('forge') }
      : { label: PACKS[key.slice(5)] || key, art: pixelIcon('unlock') }),
    categories: () => [
      { id: 'ui', label: 'UI', leaves: [{ id: 'ui.click', label: 'Clicks' }, { id: 'ui.notify', label: 'Notifications' }, { id: 'ui.reward', label: 'Rewards' }] },
      { id: 'combat', label: 'Combat', leaves: [{ id: 'combat.weapon', label: 'Weapons' }, { id: 'combat.impact', label: 'Impacts' }, { id: 'combat.magic', label: 'Magic' }] },
      { id: 'world', label: 'World', leaves: [{ id: 'world.machine', label: 'Machines' }, { id: 'world.ambience', label: 'Ambience' }] },
    ],
    audioUrl: (path) => path,
    noVoice: true,
    save: async (req) => {
      try {
        const { blob, seconds } = await mix(req);
        const name = req.name.trim().slice(0, 80);
        const path = URL.createObjectURL(blob);
        forged.unshift({ name, sub: 'Forged', group: 'forged', path });
        return { ok: true, seconds, sound: { name, path, tags: req.tags } };
      } catch (err) {
        return { ok: false, error: "Couldn't forge in this browser: " + err.message };
      }
    },
    onSaved: (res) => {
      forge.refreshSources();
      toast(`Forged ${res.sound.name} (${res.seconds.toFixed(2)} s). In the app it lands in your garden as a WAV.`, false, {
        icon: 'arrow',
        label: 'Get the app',
        onClick: getApp,
      });
    },
    toast,
    onChange: () => {},
  });
  forge.show();
  window.forgeDemo = forge; // do testow

  window.addEventListener('keydown', (e) => {
    if (forge.onKey(e)) return;
    if (e.code === 'Space' && e.target === document.body) e.preventDefault();
  });
  document.getElementById('demo-get').addEventListener('click', (e) => {
    e.preventDefault();
    getApp();
  });
})();
