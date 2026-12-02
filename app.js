'use strict';
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.min.js', location.href).href;

const $ = id => document.getElementById(id);
const viewer = $('viewer');

const store = {
  get(k, d) { try { const v = localStorage.getItem('pdfvoice.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('pdfvoice.' + k, JSON.stringify(v)); } catch (e) {} }
};

const state = {
  pdf: null,
  pages: [],          // {num, vp1:{width,height}, blocks, wrap, canvas, hlLayer, renderedKey, rendering}
  scale: 1.3,
  reading: null,      // {page, block, sentence}
  playing: false,
  follow: store.get('follow', true),
  statusbar: store.get('statusbar', false),
  utter: null,
  silentStreak: 0,
};

/* ---------------- voices (searchable custom dropdown) ---------------- */
let voices = [];
let chosenVoiceName = store.get('voice', null);
const vDisp = v => v.name.replace(/^Microsoft /, '').replace(/ Online \(Natural\)/, ' ✦');
const isNat = v => /Online.*Natural/i.test(v.name);
function currentVoice() {
  return voices.find(v => v.name === chosenVoiceName) || null;
}
function defaultVoice() {
  return voices.find(v => /Sonia Online \(Natural\).*English \(United Kingdom\)/.test(v.name)) ||
    voices.find(v => isNat(v) && /English \(United Kingdom\)/.test(v.name)) ||
    voices.find(v => isNat(v) && /English \(United States\)/.test(v.name)) ||
    voices.find(v => isNat(v) && v.lang.startsWith('en')) ||
    voices.find(v => v.lang.startsWith('en')) || voices[0] || null;
}
function syncVoiceBox() {
  const v = currentVoice();
  if (v && document.activeElement !== $('voiceSel')) $('voiceSel').value = vDisp(v);
}
function refreshVoices() {
  voices = speechSynthesis.getVoices();
  if (!voices.length) return;
  if (!currentVoice()) {
    const d = defaultVoice();
    if (d) chosenVoiceName = d.name;
  }
  syncVoiceBox();
}
speechSynthesis.onvoiceschanged = refreshVoices;
refreshVoices();

const drop = $('voiceDrop');
let dropItems = [], dropSel = -1;
function renderDrop(filter) {
  const q = (filter || '').trim().toLowerCase();
  dropItems = voices
    .filter(v => !q || v.name.toLowerCase().includes(q) || v.lang.toLowerCase().includes(q))
    .sort((a, b) => (isNat(b) - isNat(a)) || a.name.localeCompare(b.name));
  dropSel = -1;
  drop.innerHTML = '';
  if (!dropItems.length) { drop.style.display = 'none'; return; }
  let lastNat = null;
  dropItems.forEach((v, i) => {
    if (isNat(v) !== lastNat) {
      lastNat = isNat(v);
      const h = document.createElement('div');
      h.className = 'vhead';
      h.textContent = lastNat ? 'Natural (online)' : 'Local';
      drop.appendChild(h);
    }
    const d = document.createElement('div');
    d.className = 'vopt';
    d.textContent = vDisp(v);
    if (v.name === chosenVoiceName) d.classList.add('sel');
    d.dataset.i = i;
    // mousedown (not click) so it fires before the input's blur hides the list
    d.addEventListener('mousedown', e => { e.preventDefault(); commitVoice(v); });
    drop.appendChild(d);
  });
  drop.style.display = 'block';
}
function commitVoice(v) {
  chosenVoiceName = v.name;
  store.set('voice', v.name);
  drop.style.display = 'none';
  $('voiceSel').blur();
  $('voiceSel').value = vDisp(v);
  if (state.playing) { stopUtterance(); state.playing = true; speakCurrent(); }
}
$('voiceSel').addEventListener('focus', () => { $('voiceSel').select(); renderDrop(''); });
$('voiceSel').addEventListener('input', () => renderDrop($('voiceSel').value));
$('voiceSel').addEventListener('blur', () => setTimeout(() => { drop.style.display = 'none'; syncVoiceBox(); }, 120));
$('voiceSel').addEventListener('keydown', e => {
  const opts = [...drop.querySelectorAll('.vopt')];
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault(); e.stopPropagation();
    if (!opts.length) return;
    dropSel = (dropSel + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length;
    opts.forEach((o, i) => o.classList.toggle('sel', i === dropSel));
    opts[dropSel].scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const idx = dropSel >= 0 ? +opts[dropSel].dataset.i : (dropItems.length ? 0 : -1);
    if (idx >= 0) commitVoice(dropItems[idx]);
  } else if (e.key === 'Escape') {
    drop.style.display = 'none';
    $('voiceSel').blur();
  }
});

/* ---------------- loading ---------------- */
$('openBtn').onclick = () => $('fileInput').click();
$('fileInput').onchange = e => {
  const f = e.target.files[0];
  if (f) f.arrayBuffer().then(buf => loadPdfData(buf, f.name, 'f:' + f.name + ':' + f.size));
};
$('urlInput').onkeydown = e => {
  if (e.key !== 'Enter') return;
  openUrl($('urlInput').value.trim());
};
async function openUrl(url) {
  if (!url) return;
  setStatus('Fetching ' + url + ' …');
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    loadPdfData(await r.arrayBuffer(), url.split('/').pop() || url, url);
  } catch (err) {
    const isExt = location.protocol === 'chrome-extension:' || location.protocol === 'moz-extension:';
    setStatus('Could not fetch (' + err.message + ') — ' + (url.startsWith('file:')
      ? (isExt ? 'enable “Allow access to file URLs” for PDF Voice in the extension settings, or open it with 📂.' : 'open local files with 📂 instead.')
      : (isExt ? 'try opening it with 📂.' : 'the site may block cross-origin requests. Download it and open with 📂.')));
  }
}
viewer.addEventListener('dragover', e => { e.preventDefault(); $('drop') && $('drop').classList.add('over'); });
viewer.addEventListener('dragleave', () => { $('drop') && $('drop').classList.remove('over'); });
viewer.addEventListener('drop', e => {
  e.preventDefault();
  const f = e.dataTransfer.files && e.dataTransfer.files[0];
  if (f) f.arrayBuffer().then(buf => loadPdfData(buf, f.name, 'f:' + f.name + ':' + f.size));
});

/* ---------------- resume (per-PDF position, capped LRU) ---------------- */
let docKey = null;
const RESUME_MAX = 50;
function resumeAll() { return store.get('resume', {}); }
function saveResume() {
  if (!docKey || !state.pages.length) return;
  const all = resumeAll();
  const entry = all[docKey] || {};
  const r = state.reading;
  if (r) {
    const b = state.pages[r.page] && state.pages[r.page].blocks && state.pages[r.page].blocks[r.block];
    const sn = b && b.sentences[r.sentence];
    Object.assign(entry, { page: r.page, block: r.block, sentence: r.sentence, text: sn ? sn.text.slice(0, 80) : '' });
  }
  entry.scrollPage = currentTopPage();
  entry.ts = Date.now();
  all[docKey] = entry;
  const keys = Object.keys(all);
  if (keys.length > RESUME_MAX) {
    keys.sort((a, b) => (all[a].ts || 0) - (all[b].ts || 0));
    for (const k of keys.slice(0, keys.length - RESUME_MAX)) delete all[k];
  }
  store.set('resume', all);
}
function currentTopPage() {
  const vt = viewer.getBoundingClientRect().top;
  for (const rec of state.pages) {
    if (rec.wrap.getBoundingClientRect().bottom > vt + 40) return rec.num - 1;
  }
  return 0;
}
async function restoreReading(saved) {
  const rec = state.pages[saved.page];
  if (!rec) return;
  for (let i = 0; i < 50 && !rec.blocks; i++) await new Promise(res => setTimeout(res, 200));
  if (!rec.blocks || state.reading) return; // user already started reading something
  let { block, sentence } = saved;
  const match = (bi, si) => {
    const sn = rec.blocks[bi] && rec.blocks[bi].sentences[si];
    return sn && (!saved.text || sn.text.startsWith(saved.text));
  };
  if (!match(block, sentence) && saved.text) {
    // extraction may have shifted indices (e.g. after an update) — find the sentence by text
    outer:
    for (let bi = 0; bi < rec.blocks.length; bi++)
      for (let si = 0; si < rec.blocks[bi].sentences.length; si++)
        if (rec.blocks[bi].sentences[si].text.startsWith(saved.text)) { block = bi; sentence = si; break outer; }
  }
  if (!rec.blocks[block] || !rec.blocks[block].sentences[sentence]) return;
  state.reading = { page: saved.page, block, sentence };
  state.playing = false;
  updateButtons();
  refreshHighlight();
  scrollToCurrent(true);
  setStatus('Resumed where you left off — press Space or ▶ to continue.');
}
let scrollSaveTimer = null;
viewer.addEventListener('scroll', () => {
  clearTimeout(scrollSaveTimer);
  scrollSaveTimer = setTimeout(saveResume, 1500);
}, { passive: true });
window.addEventListener('beforeunload', saveResume);

async function loadPdfData(data, name, key) {
  stopReading();
  docKey = key || null;
  setStatus('Loading ' + name + ' …');
  const pdf = await pdfjsLib.getDocument({ data }).promise;
  state.pdf = pdf;
  state.pages = [];
  viewer.innerHTML = '';
  $('docName').textContent = name + ' · ' + pdf.numPages + ' p.';
  document.title = name + ' – PDF Voice';

  // first page decides fit-width scale
  const first = await pdf.getPage(1);
  const vp1f = first.getViewport({ scale: 1 });
  state.scale = Math.min(1.8, Math.max(0.7, (viewer.clientWidth - 90) / vp1f.width));

  const jobs = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const vp1 = page.getViewport({ scale: 1 });
    const wrap = document.createElement('div');
    wrap.className = 'pageWrap';
    wrap.dataset.page = n;
    const canvas = document.createElement('canvas');
    const textLayer = document.createElement('div');
    textLayer.className = 'textLayer';
    const hlLayer = document.createElement('div');
    hlLayer.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:2;';
    const linkLayer = document.createElement('div');
    linkLayer.className = 'linkLayer';
    const num = document.createElement('span');
    num.className = 'pageNum'; num.textContent = n;
    wrap.append(canvas, textLayer, hlLayer, linkLayer, num);
    viewer.appendChild(wrap);
    const rec = { num: n, page, vp1: { width: vp1.width, height: vp1.height }, blocks: null, wrap, canvas, textLayer, hlLayer, linkLayer, renderedKey: 0, rendering: false };
    state.pages.push(rec);
    sizeWrap(rec);
    observer.observe(wrap);
    jobs.push(extractBlocks(rec)); // async, not awaited; builds click overlays when done
  }
  Promise.all(jobs).then(() => { if (state.pdf === pdf) nmBuild(pdf); }).catch(() => {});
  $('pageTotal').textContent = '/ ' + pdf.numPages;
  $('pageNo').disabled = false;
  syncPageNo();
  setStatus('Click a paragraph to start reading.');

  const saved = docKey ? resumeAll()[docKey] : null;
  if (saved) {
    const target = state.pages[saved.block != null ? saved.page : (saved.scrollPage || 0)];
    if (target) requestAnimationFrame(() => target.wrap.scrollIntoView({ block: 'start' }));
    if (saved.block != null) restoreReading(saved);
  }
}

function sizeWrap(rec) {
  rec.wrap.style.width = (rec.vp1.width * state.scale) + 'px';
  rec.wrap.style.height = (rec.vp1.height * state.scale) + 'px';
}

/* ---------------- rendering (lazy) ---------------- */
const observer = new IntersectionObserver(entries => {
  for (const en of entries) {
    const rec = state.pages[+en.target.dataset.page - 1];
    if (en.isIntersecting && rec) renderPage(rec);
  }
}, { root: viewer, rootMargin: '900px' });

const renderKey = () => state.scale * (window.devicePixelRatio || 1);
async function renderPage(rec) {
  const key = renderKey();
  if (rec.renderedKey === key) return;
  if (rec.rendering) {
    // a stale render would waste the worker and delay the right one — cancel it;
    // its finally-recheck then starts the render for the current key
    if (rec.renderingKey !== key && rec.renderTask) rec.renderTask.cancel();
    return;
  }
  rec.rendering = true;
  rec.renderingKey = key;
  try {
    const dpr = window.devicePixelRatio || 1;
    const vp = rec.page.getViewport({ scale: state.scale * dpr });
    // render offscreen, then swap in one go — resizing the live canvas first
    // would blank the page for the whole (async) render
    const off = document.createElement('canvas');
    off.width = vp.width; off.height = vp.height;
    rec.renderTask = rec.page.render({ canvasContext: off.getContext('2d'), viewport: vp });
    try {
      await rec.renderTask.promise;
    } catch (e) {
      // real failure (not a cancel): keep the old bitmap, don't retry-loop
      const cancelled = e && (e.name === 'RenderingCancelledException' || /cancel/i.test(String(e.message || e)));
      if (!cancelled) rec.renderedKey = key;
      return;
    }
    rec.canvas.width = vp.width; rec.canvas.height = vp.height;
    rec.canvas.style.width = (vp.width / dpr) + 'px';
    rec.canvas.style.height = (vp.height / dpr) + 'px';
    rec.canvas.getContext('2d').drawImage(off, 0, 0);
    rec.renderedKey = key;
    positionOverlays(rec);
    await renderSelectionLayers(rec);
  } finally {
    rec.rendering = false;
    rec.renderTask = null;
    if (rec.renderedKey !== renderKey()) renderPage(rec); // scale/zoom changed meanwhile
  }
}
// browser zoom changes devicePixelRatio — re-render crisp once the zoom settles
let zoomRenderTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(zoomRenderTimer);
  zoomRenderTimer = setTimeout(() => {
    for (const rec of state.pages) if (isNear(rec.wrap)) renderPage(rec);
  }, 250);
});

// selectable text + clickable links (used in mouse mode)
async function renderSelectionLayers(rec) {
  const vp = rec.page.getViewport({ scale: state.scale });
  rec.textLayer.innerHTML = '';
  rec.textLayer.style.setProperty('--scale-factor', vp.scale);
  try {
    const tc = rec.textContent || (rec.textContent = await rec.page.getTextContent());
    await pdfjsLib.renderTextLayer({ textContentSource: tc, container: rec.textLayer, viewport: vp }).promise;
  } catch (e) {}
  rec.linkLayer.innerHTML = '';
  try {
    const annots = rec.annots || (rec.annots = await rec.page.getAnnotations());
    for (const a of annots) {
      if (a.subtype !== 'Link' || (!a.url && !a.dest)) continue;
      const r = vp.convertToViewportRectangle(a.rect);
      const el = document.createElement('a');
      el.style.cssText = `left:${Math.min(r[0], r[2])}px;top:${Math.min(r[1], r[3])}px;width:${Math.abs(r[2] - r[0])}px;height:${Math.abs(r[3] - r[1])}px;`;
      if (a.url) {
        el.href = a.url; el.target = '_blank'; el.rel = 'noopener'; el.title = a.url;
      } else {
        el.href = '#';
        el.title = 'Go to destination';
        el.onclick = async e => {
          e.preventDefault();
          try {
            const dest = typeof a.dest === 'string' ? await state.pdf.getDestination(a.dest) : a.dest;
            const idx = await state.pdf.getPageIndex(dest[0]);
            state.pages[idx].wrap.scrollIntoView({ block: 'start', behavior: 'smooth' });
          } catch (err) {}
        };
      }
      rec.linkLayer.appendChild(el);
    }
  } catch (e) {}
}

function setScale(s) {
  state.scale = Math.min(3, Math.max(0.5, s));
  for (const rec of state.pages) { sizeWrap(rec); positionOverlays(rec); }
  for (const rec of state.pages) if (isNear(rec.wrap)) renderPage(rec);
  refreshHighlight();
}
function isNear(el) {
  const r = el.getBoundingClientRect();
  return r.bottom > -900 && r.top < innerHeight + 900;
}
$('zoomIn').onclick = () => setScale(state.scale * 1.15);
$('zoomOut').onclick = () => setScale(state.scale / 1.15);

/* page indicator */
function syncPageNo() {
  if (document.activeElement !== $('pageNo'))
    $('pageNo').value = state.pages.length ? currentTopPage() + 1 : '';
}
$('pageNo').onkeydown = e => {
  if (e.key === 'Enter') {
    const n = Math.min(state.pages.length, Math.max(1, parseInt($('pageNo').value, 10) || 1));
    if (state.pages[n - 1]) state.pages[n - 1].wrap.scrollIntoView({ block: 'start' });
    $('pageNo').blur();
  } else if (e.key === 'Escape') $('pageNo').blur();
};
$('pageNo').onblur = syncPageNo;
let pageNoRaf = 0;
viewer.addEventListener('scroll', () => {
  if (pageNoRaf) return;
  pageNoRaf = requestAnimationFrame(() => { pageNoRaf = 0; syncPageNo(); });
}, { passive: true });

/* ---------------- text extraction ---------------- */
async function extractBlocks(rec) {
  const tc = rec.textContent || (rec.textContent = await rec.page.getTextContent());
  const vp = rec.page.getViewport({ scale: 1 });
  // items -> positioned runs
  const runs = [];
  for (const it of tc.items) {
    const str = it.str;
    if (!str || !str.trim()) continue;
    const tx = pdfjsLib.Util.transform(vp.transform, it.transform);
    // skip non-horizontal text (rotated margin stamps, watermarks, figure axis labels)
    if (Math.abs(tx[1]) > 0.25 * Math.abs(tx[0])) continue;
    const fh = Math.hypot(tx[2], tx[3]) || Math.abs(tx[3]) || 10;
    runs.push({ str, x: tx[4], top: tx[5] - fh * 0.85, w: it.width, h: fh, base: tx[5], f: it.fontName });
  }
  if (!runs.length) { rec.blocks = []; return; }

  // group into raw lines by baseline
  runs.sort((a, b) => a.base - b.base || a.x - b.x);
  const rawLines = [];
  for (const r of runs) {
    const ln = rawLines[rawLines.length - 1];
    if (ln && Math.abs(r.base - ln.base) < Math.max(2, ln.h * 0.45)) {
      ln.runs.push(r);
      ln.h = Math.max(ln.h, r.h);
    } else {
      rawLines.push({ base: r.base, h: r.h, runs: [r] });
    }
  }
  // a figure or caption set beside the text column leaves only a SMALL gap, but at
  // the same x in many consecutive lines — word gaps never align like that. Find
  // such vertical seams first and split at them too.
  const seamX = new Map(); // raw-line index -> [seam x…]
  {
    const lineGaps = rawLines.map(ln => {
      ln.runs.sort((a, b) => a.x - b.x);
      const gaps = []; let pe = -1e9;
      for (const r of ln.runs) {
        if (pe > -1e8 && r.x - pe >= 3.5) gaps.push({ a: pe, b: r.x });
        pe = Math.max(pe, r.x + r.w);
      }
      return gaps;
    });
    for (let i = 0; i < rawLines.length; i++) {
      for (const g of lineGaps[i]) {
        if (g.used) continue;
        let lo = g.a, hi = g.b, lastBase = rawLines[i].base;
        const members = [[i, g]];
        for (let j = i + 1; j < rawLines.length; j++) {
          if (rawLines[j].base - lastBase > 30) break;
          const m = lineGaps[j].find(x => !x.used && Math.min(hi, x.b) - Math.max(lo, x.a) > 2);
          if (!m) continue;
          lo = Math.max(lo, m.a); hi = Math.min(hi, m.b);
          members.push([j, m]);
          lastBase = rawLines[j].base;
        }
        const span = members[members.length - 1][0] - i + 1;
        // a real side column has an aligned LEFT edge: the gap ends must line up.
        // Stacked math operators also align small gaps, but raggedly.
        const ends = members.map(m => m[1].b);
        const ragged = Math.max(...ends) - Math.min(...ends) > 3;
        if (!ragged && members.length >= 4 && hi - lo >= 3 && members.length >= span * 0.7) {
          for (const [li, mg] of members) {
            mg.used = true;
            if (!seamX.has(li)) seamX.set(li, []);
            seamX.get(li).push((lo + hi) / 2);
          }
        }
      }
    }
  }

  // split each raw line at large horizontal gaps (column gutters, side-by-side cells);
  // a gap wider than ~1.4em is never normal word spacing. The em is judged from the
  // two runs beside the gap, not the whole line: one tall math glyph (integral, big
  // paren) would otherwise raise the threshold past the column gutter and glue the
  // columns. A sizable gap across the page center is always a gutter — columns never
  // reach across it, and spanning text crosses it with ordinary word spacing.
  // A gutter is empty, though: a narrow hole with a big operator or delimiter hanging
  // in it (those sit on raised baselines of their own) is inline math, not a gutter.
  const cx0 = vp.width / 2;
  const lines = [];
  for (let li = 0; li < rawLines.length; li++) {
    const ln = rawLines[li];
    const seams = seamX.get(li);
    ln.runs.sort((a, b) => a.x - b.x);
    // (a raised script fills such a hole too, but the line above could end in one
    // right at a column gutter — so scripts never bridge across the page center)
    const near = rawLines.slice(Math.max(0, li - 4), li + 5).filter(o => o !== ln)
      .flatMap(o => o.runs).filter(q => q.base > ln.base - ln.h * 1.6 && q.base < ln.base + ln.h * 0.8);
    const hung = near.filter(q => q.str.trim().length <= 3 && /[∑∏∫()\[\]{}]/.test(q.str));
    const scripts = near.filter(q => q.h < ln.h * 0.8 && q.str.trim().length <= 6);
    let cur = null, prevEnd = -1e9, prevH = ln.h;
    for (const r of ln.runs) {
      const gap = r.x - prevEnd;
      const inGap = q => q.x + q.w / 2 > prevEnd && q.x + q.w / 2 < r.x;
      const bridged = cur && gap < ln.h * 3.2 &&
        (hung.some(inGap) || (!(prevEnd < cx0 && r.x > cx0) && scripts.some(inGap)));
      const centerGutter = gap > 10 && prevEnd < cx0 && r.x > cx0;
      const seamCut = gap > 3 && seams && seams.some(sx => prevEnd < sx - 0.5 && r.x > sx + 0.5);
      if (!cur || ((gap > Math.max(10, Math.min(prevH, r.h) * 1.4) || centerGutter) && !bridged) || seamCut) {
        cur = { base: ln.base, h: r.h, runs: [], li };
        lines.push(cur);
      }
      cur.runs.push(r);
      cur.h = Math.max(cur.h, r.h);
      if (r.x + r.w > prevEnd) { prevEnd = r.x + r.w; prevH = r.h; }
    }
  }
  for (const ln of lines) {
    ln.x0 = ln.runs[0].x;
    ln.x1 = Math.max(...ln.runs.map(r => r.x + r.w));
    ln.top = Math.min(...ln.runs.map(r => r.top));
  }

  // group lines into blocks: a line may continue ANY open block that is
  // vertically adjacent and shares its column (x-overlap), since segments
  // of different columns interleave in reading order of the lines array
  lines.sort((a, b) => a.base - b.base || a.x0 - b.x0);
  // the body line height, weighted by text: a figure full of tick labels and a page
  // of formula shards must not outvote the prose
  let med = 10;
  {
    const hs = lines.map(l => [l.h, l.runs.reduce((s, r) => s + r.str.length, 0)]).sort((p, q) => p[0] - q[0]);
    const half = hs.reduce((s, it) => s + it[1], 0) / 2;
    let acc = 0;
    for (const [h, w] of hs) { acc += w; if (acc >= half) { med = h; break; } }
  }
  const capRe = /^(figure|fig\.|table|algorithm|listing)\s*\d/i;
  for (const ln of lines) {
    const t = ln.runs.map(r => r.str).join(' ').trim();
    ln.cap = capRe.test(t);
    ln.alnum = (t.match(/[A-Za-zÀ-ÿ0-9]/g) || []).length;
    ln.mathy = isMathy({ text: t });
    // the baseline most of the text sits on: ln.base is the topmost one, which a
    // footnote mark or superscript drags up
    const byBase = ln.runs.slice().sort((p, q) => p.base - q.base);
    const half = byBase.reduce((a, r) => a + r.str.length, 0) / 2;
    let acc = 0;
    ln.mb = byBase[byBase.length - 1].base;
    for (const r of byBase) { acc += r.str.length; if (acc >= half) { ln.mb = r.base; break; } }
  }
  // the page's body leading: the most common baseline distance between a body-size
  // line and the line below it
  let lead0 = 0;
  {
    const votes = new Map();
    for (let i = 0; i < lines.length; i++) {
      const a = lines[i];
      if (Math.abs(a.h - med) > med * 0.08) continue;
      for (let j = i + 1; j < lines.length && j < i + 40; j++) {
        const c = lines[j], d = c.mb - a.mb;
        if (d > med * 2.2) break;
        if (d < med * 0.6 || Math.abs(c.h - med) > med * 0.08) continue;
        if (Math.min(a.x1, c.x1) - Math.max(a.x0, c.x0) < 0.5 * Math.min(a.x1 - a.x0, c.x1 - c.x0)) continue;
        const k = Math.round(d * 2) / 2;
        votes.set(k, (votes.get(k) || 0) + 1);
        break;
      }
    }
    let best = 0;
    for (const [k, n] of votes) if (n > best) { best = n; lead0 = k; }
  }
  const blocks = [];
  for (const ln of lines) {
    let home = null;
    if (ln.cap) {
      // "…as shown in / Figure 2. The curves…": a line that continues a full
      // text line at the block's own leading and left edge is running text, not a
      // caption that happens to follow it
      const b = blocks.slice(-80).reverse().find(b => {
        const last = b.lines[b.lines.length - 1];
        if (b.cap || b.lines.length < 2 || Math.abs(ln.h - last.h) > 0.08 * Math.max(ln.h, last.h)) return false;
        const ds = b.lines.slice(1).map((l, k) => l.mb - b.lines[k].mb);
        return Math.abs(ln.mb - last.mb - (ds.length >= 3 ? median(ds) : Math.min(...ds))) < 1.5 &&
          Math.abs(ln.x0 - last.x0) < 3 && last.x1 > b.x1 - 8 && !/[.:!?]$/.test(last.runs[last.runs.length - 1].str.trim());
      });
      if (b) ln.cap = false;
    }
    if (!ln.cap) { // a caption start always opens its own block
      // (equation shards open many small blocks, so look well back)
      for (let i = blocks.length - 1; i >= 0 && i >= blocks.length - 80; i--) {
        const b = blocks[i];
        const last = b.lines[b.lines.length - 1];
        const gap = ln.top - (last.top + last.h);
        if (gap > med * 0.9 || gap < -med * 0.6) continue;
        // caption blocks only keep lines of their own font size (captions run
        // ~10% smaller than body, which a loose tolerance would merge) — and
        // equation rows run ~10% smaller than the prose around them, so the
        // general tolerance must stay below that too (prose itself is constant)
        const hTol = b.cap ? 0.06 : 0.08;
        if (Math.abs(ln.h - last.h) > hTol * Math.max(ln.h, last.h)) continue;
        const overlap = Math.min(b.x1, ln.x1) - Math.max(b.x0, ln.x0);
        if (overlap <= 0.5 * Math.min(b.x1 - b.x0, ln.x1 - ln.x0)) continue;
        // a block keeps its leading: a display equation, or a paragraph set off by
        // extra space, is a block of its own however small the gap — and a line of
        // the other kind (formula vs. text) gets even less slack
        if (b.lines.length >= 2) {
          // (the first gap of a block is often a heading's, so trust the smallest
          // until there are enough to take a median)
          const ds = b.lines.slice(1).map((l, k) => l.mb - b.lines[k].mb);
          const dev = ln.mb - last.mb - (ds.length >= 3 ? median(ds) : Math.min(...ds));
          if (dev > 4 || (ln.mathy !== last.mathy && Math.abs(dev) > 2.5)) continue;
        } else if (ln.mathy !== last.mathy && gap > med * 0.45) continue;
        // a short line continues a wide one (or the reverse) only from the same left
        // edge — the last line of a paragraph — or centered on it, like a title.
        // Equation shards float anywhere, often exactly one leading away
        // (and a line of equation labels is shifted only a little, but off the
        // page's leading as well)
        // (a line cut in two at a wide gap — a run-in heading, then text — still
        // starts where its first part starts, for the text line that follows it at
        // the body leading)
        const tol = Math.max(12, med * 2.2);
        const body = Math.abs(ln.h - med) <= med * 0.08 && Math.abs(last.h - med) <= med * 0.08;
        const onLead = body && lead0 && Math.abs(ln.mb - last.mb - lead0) <= 2;
        const lastX0 = !onLead ? last.x0 : Math.min(last.x0,
          ...lines.filter(o => o.li === last.li && o.x0 < last.x0 && o.x0 > ln.x0 - tol).map(o => o.x0));
        const wl = ln.x1 - ln.x0, wp = last.x1 - lastX0;
        if (Math.min(wl, wp) < 0.6 * Math.max(wl, wp)) {
          const edge = Math.abs(ln.x0 - lastX0), cen = Math.abs((ln.x0 + ln.x1) - (lastX0 + last.x1)) / 2;
          if (edge > tol && cen > 5) continue;
          if (edge > 3 && cen > 3 && body && lead0 && !onLead) continue;
        }
        // a bare delimiter or operator and a line of text never continue each other:
        // a big "(" hangs from a raised baseline right where the next text line
        // would sit, a floating dot right above one
        if ((!ln.alnum && last.alnum >= 3) || (ln.alnum >= 3 && !last.alnum)) continue;
        home = b; break;
      }
    }
    if (home) {
      home.lines.push(ln);
      home.x0 = Math.min(home.x0, ln.x0); home.x1 = Math.max(home.x1, ln.x1);
    } else {
      blocks.push({ lines: [ln], x0: ln.x0, x1: ln.x1, cap: ln.cap });
    }
  }

  // assemble text + char ranges per run
  for (const b of blocks) {
    b.top = Math.min(...b.lines.map(l => l.top));
    b.bottom = Math.max(...b.lines.map(l => l.top + l.h));
    let text = '';
    b.chars = []; // {start,end,x,top,w,h}
    for (let li = 0; li < b.lines.length; li++) {
      const ln = b.lines[li];
      for (const r of ln.runs) {
        if (text && !text.endsWith(' ') && !text.endsWith('-')) text += ' ';
        if (text.endsWith('-') && li > 0) text = text.slice(0, -1); // join hyphenated line break
        const start = text.length;
        text += r.str.trim();
        b.chars.push({ start, end: text.length, x: r.x, top: r.top, w: r.w, h: r.h });
      }
    }
    b.text = text;
    b.sentences = splitSentences(text);
  }

  // tiny shards (stray figure glyphs, but also equation pieces: "x i", ") (4)", a
  // lone operator limit) can't stand alone, yet dropping them here guts the formula
  // they belong to. Keep them as junk: a math region may absorb them, whatever is
  // left over disappears in mergeMathRegions
  const useful = blocks;
  for (const b of useful)
    b.junk = b.text.replace(/[^A-Za-zÀ-ÿ0-9]/g, '').length < 3 && !/[∑∏∫≥∼‖]/.test(b.text);

  // reading order: bands split by spanning blocks, columns inside bands.
  // A block also "spans" when it straddles the page's horizontal center
  // (titles, author lines, wide figures): columns never cross the center
  // gutter, but such a block would x-overlap both columns and glue them
  // into one, collapsing the page into top-to-bottom order.
  const pageW = vp.width;
  const cx = pageW / 2, cm = pageW * 0.05;
  for (const b of useful) b.span = (b.x1 - b.x0) > pageW * 0.6 || (b.x0 < cx - cm && b.x1 > cx + cm);
  // (blocks starting on the same line go left to right, whatever their glyph tops)
  useful.sort((a, b) => Math.abs(a.top - b.top) < 2 ? a.x0 - b.x0 : a.top - b.top);
  const ordered = [];
  let band = [], colSeq = 0;
  const flushBand = () => {
    if (!band.length) return;
    band.sort((a, b) => a.x0 - b.x0);
    const cols = [];
    for (const b of band) {
      const c = cols.find(c => Math.min(c.x1, b.x1) - Math.max(c.x0, b.x0) > 0.3 * (b.x1 - b.x0));
      if (c) { c.items.push(b); c.x0 = Math.min(c.x0, b.x0); c.x1 = Math.max(c.x1, b.x1); }
      else cols.push({ x0: b.x0, x1: b.x1, items: [b] });
    }
    cols.sort((a, b) => a.x0 - b.x0);
    for (const c of cols) {
      c.items.sort((a, b) => a.top - b.top);
      const id = ++colSeq;
      for (const b of c.items) b.col = id;
      ordered.push(...c.items);
    }
    band = [];
  };
  for (const b of useful) {
    if (b.span) { flushBand(); b.col = ++colSeq; ordered.push(b); }
    else band.push(b);
  }
  flushBand();

  // classify auxiliary blocks (auto-flow skips them): captions, footnotes,
  // page numbers, running heads — anything that isn't the main body text
  const weight = new Map();
  for (const b of ordered) for (const ln of b.lines) {
    const key = Math.round(ln.h * 2) / 2;
    const len = ln.runs.reduce((s, r) => s + r.str.length, 0);
    weight.set(key, (weight.get(key) || 0) + len);
  }
  let bodyH = 0, bw = -1;
  for (const [h, w] of weight) if (w > bw) { bw = w; bodyH = h; }
  for (const b of ordered) {
    // median line height weighted by text length: a few stray short lines
    // (equation fragments, symbols) must not outvote the block's prose
    const items = b.lines.map(l => [l.h, l.runs.reduce((s, r) => s + r.str.length, 0)]).sort((p, q) => p[0] - q[0]);
    const half = items.reduce((s, it) => s + it[1], 0) / 2;
    let acc = 0, bh = items[items.length - 1][0];
    for (const [h, w] of items) { acc += w; if (acc >= half) { bh = h; break; } }
    const strip = b.text.replace(/[^A-Za-z0-9]/g, '');
    b.aux =
      b.cap ||                                                             // caption blocks
      /^(figure|fig\.|table|algorithm|listing)\s*\d/i.test(b.text) ||      // captions
      bh < bodyH * 0.92 ||                                                 // smaller font: footnotes etc.
      (/^\d+$/.test(strip) && strip.length <= 4) ||                        // bare page numbers
      (rec.num > 1 && b.lines.length === 1 && b.top < vp.height * 0.07 &&  // running head
        bh <= bodyH * 1.05 && (b.x1 - b.x0) < vp.width * 0.7);
  }

  rec.blocks = mergeMathRegions(ordered, bodyH, vp);
  buildOverlays(rec);
}

/* ---------------- spoken math ----------------
   Display equations extract as glyph soup. Detect formula regions, rebuild their
   2D structure from glyph geometry and speak them outside-in ("the sum over t of…"). */
function isMathy(b) {
  if (b.cap) return false;
  const toks = b.text.split(/\s+/).filter(Boolean);
  if (!toks.length) return false;
  // real sentences in the block mean prose with inline math — never rewrite those
  const longWords = toks.filter(t => /^[A-Za-z]{4,}[.,;:]?$/.test(t));
  if (toks.length >= 3 && longWords.length / toks.length > 0.28) return false;
  const mt = toks.filter(t => t.length <= 2 ||
    /^[0-9.,:;()\[\]{}|=+\-−*/<>≤≥∼∏∑∫‖·×√∂∇]+$/.test(t) ||
    /^[α-ωϵ\u000f]/.test(t) || /^(ln|log|exp|KL\[?|lim|min|max|arg)$/.test(t));
  const hasOp = /[∑∏∫∼‖]|KL\[/.test(b.text);
  if (toks.length < 3) return hasOp || (mt.length === toks.length && /(^|\s)(max|min|lim|arg|E)(\s|$)/.test(b.text));
  return mt.length / toks.length > (hasOp ? 0.4 : 0.66);
}
function mergeMathRegions(blocks, bodyH, vp) {
  const out = [], used = new Set();
  const bbox = region => ({
    x0: Math.min(...region.map(b => b.x0)), x1: Math.max(...region.map(b => b.x1)),
    top: Math.min(...region.map(b => b.top)), bottom: Math.max(...region.map(b => b.bottom)),
  });
  for (let i = 0; i < blocks.length; i++) {
    if (used.has(blocks[i])) continue;
    if (!isMathy(blocks[i])) { if (!blocks[i].junk) out.push(blocks[i]); continue; }
    // grow to a fixpoint: the walk is column-major, so the piece that connects two
    // fragments (the equation's own line, under its raised operators) may come last
    const region = [blocks[i]];
    for (let grew = true; grew;) {
      grew = false;
      for (let j = i + 1; j < blocks.length; j++) {
        const n = blocks[j];
        if (used.has(n) || region.includes(n)) continue;
        const absorbable = (n.bottom - n.top) < bodyH * 2.4 && n.text.length < 45;
        // running text ends the display; a shard never does (it is dropped either way)
        if (!isMathy(n) && !absorbable) { if (n.junk) continue; break; }
        const r = bbox(region);
        let fits;
        if (region.some(b => b.col === n.col)) {
          // same band column: stacked lines of one display, a small gap apart
          fits = Math.max(n.top - r.bottom, r.top - n.bottom) <= bodyH * 2.4;
        } else {
          // another column of the band: big delimiters and operator limit rows open
          // their own blocks BESIDE the equation, each becoming its own band column.
          // Such fragments are horizontally contiguous with the region and vertically
          // on it or right against it (a big operator's box ends where its row's box
          // begins) — a real column gutter is a sizable gap across the page center.
          // The equation number sits flush right, however far that is.
          const cx = vp.width / 2;
          const hGap = Math.max(n.x0 - r.x1, r.x0 - n.x1);
          const acrossCenter = hGap > 10 && ((r.x1 < cx && n.x0 > cx) || (n.x1 < cx && r.x0 > cx));
          const vGap = Math.max(n.top - r.bottom, r.top - n.bottom);
          const eqNo = /^\(\d+[a-z]?\)$/.test(n.text) && n.x0 > r.x1;
          fits = !acrossCenter && (hGap <= bodyH * 2.5 || eqNo) && vGap <= bodyH * 0.8;
        }
        if (fits) { region.push(n); grew = true; }
      }
    }
    // the walk is column-major, so a shard can come up before the pieces around it:
    // whatever lies in the finished region belongs to it. Limits and denominators
    // hang just outside its box — unless they sit inside a neighbouring block (the
    // superscript of the text line above)
    const r = bbox(region);
    const inside = (n, b, m) => (n.x0 + n.x1) / 2 > b.x0 && (n.x0 + n.x1) / 2 < b.x1 &&
      (n.top + n.bottom) / 2 > b.top - m && (n.top + n.bottom) / 2 < b.bottom + m;
    for (const n of blocks)
      if (n.junk && !used.has(n) && !region.includes(n) && inside(n, r, bodyH * 1.2) &&
          !blocks.some(b => !b.junk && !region.includes(b) && inside(n, b, 0))) region.push(n);
    const mathMass = region.filter(isMathy).reduce((s, b) => s + b.text.length, 0);
    const hasOp = region.some(b => /[∑∏∫∼‖∥=≥≤≈∈|]|KL\[/.test(b.text));
    if (!hasOp || mathMass < 12) { if (!blocks[i].junk) out.push(blocks[i]); continue; }
    // labels set on the equation's own baselines ("Prior:   z ∼ p(z)") are
    // part of its lines, not a paragraph before it
    const r0 = bbox(region), lab = out[out.length - 1];
    if (lab && !lab.math && !lab.cap && !lab.aux && lab.text.length < 160 && lab.x1 <= r0.x0 + 2 &&
        lab.top > r0.top - 3 && lab.bottom < r0.bottom + 3 &&
        lab.lines.every(l => region.some(b => b.lines.some(m => Math.abs(m.mb - l.mb) < 1.5)))) {
      out.pop();
      region.unshift(lab);
    }
    const lines = region.flatMap(b => b.lines);
    const runs = lines.flatMap(l => l.runs);
    const box = bbox(region);
    let spoken = null;
    try { spoken = speakMathRegion(runs, box.x1 + 4, names.on ? names.use : null); } catch (e) {}
    for (const b of region) used.add(b);
    if (!spoken) { out.push(...region.filter(b => !b.junk)); continue; }
    // formulas made of small print only — the node labels of a figure, footnote math —
    // stay out of the reading flow like the small print they are (display equations
    // run a little smaller than the prose, but not that small)
    const hs = lines.map(l => [l.h, l.runs.reduce((s, r) => s + r.str.length, 0)]).sort((p, q) => p[0] - q[0]);
    let acc = 0, domH = hs[hs.length - 1][0];
    for (const [h, w] of hs) { acc += w; if (acc >= hs.reduce((s, it) => s + it[1], 0) / 2) { domH = h; break; } }
    out.push({
      lines, ...box, cap: false, math: true, chars: [], mathRuns: runs,
      aux: region.every(b => b.aux || b.junk) && domH < bodyH * 0.85,
      text: spoken, sentences: splitSentences(spoken),
    });
  }
  return out;
}

const MS_GREEK = { 'α':'alpha','β':'beta','γ':'gamma','δ':'delta','ε':'epsilon','\u000f':'epsilon','ϵ':'epsilon',
  'ζ':'zeta','η':'eta','θ':'theta','ι':'iota','κ':'kappa','λ':'lambda','μ':'mu','ν':'nu','ξ':'xi',
  'π':'pi','ρ':'rho','σ':'sigma','τ':'tau','υ':'upsilon','φ':'phi','ϕ':'phi','χ':'chi','ψ':'psi','ω':'omega',
  'Δ':'capital delta','Θ':'capital theta','Ω':'capital omega' };
const MS_OP = s => /^[∑∏∫]$/.test(s) || /^(E|lim|min|max|arg ?max|arg ?min)$/.test(s);

function speakMathRegion(rawRuns, colX1, nm) {
  if (!rawRuns.length) return '';
  const runs = [];
  for (const r of rawRuns) {
    const str = r.str.trim();
    if (!str) continue;
    if (str.length === 1 || !/[∑∏∫]/.test(str)) {
      runs.push({ str, x: r.x, w: r.w, h: r.h, base: r.base, x1: r.x + r.w, f: r.f });
      continue;
    }
    // a big operator glued to its neighbours ("( ∑") must stand alone to own its
    // limits; place the pieces along the run, operators being about twice as wide
    const wOf = ch => /[∑∏∫]/.test(ch) ? 2 : 1;
    const total = [...str].reduce((s, ch) => s + wOf(ch), 0);
    let acc = 0;
    for (const part of str.split(/([∑∏∫])/)) {
      const pw = [...part].reduce((s, ch) => s + wOf(ch), 0);
      if (part.trim()) {
        const x = r.x + r.w * acc / total, w = r.w * pw / total;
        runs.push({ str: part.trim(), x, w, h: r.h, base: r.base, x1: x + w, f: r.f });
      }
      acc += pw;
    }
  }
  const wt = new Map();
  for (const r of runs) { const k = Math.round(r.h); wt.set(k, (wt.get(k) || 0) + r.str.length); }
  // prefer the LARGEST size with substantial mass: subscript-heavy crops otherwise
  // elect the script size as "main"
  const maxWt = Math.max(...wt.values());
  let mainH = 10;
  for (const [h, w] of [...wt.entries()].sort((a, b) => b[0] - a[0]))
    if (w >= maxWt * 0.5) { mainH = h; break; }

  const main = runs.filter(r => r.h >= mainH * 0.8);
  const script = runs.filter(r => r.h < mainH * 0.8);

  // rows from main tokens
  main.sort((p, q) => p.base - q.base || p.x - q.x);
  let rows = [];
  for (const r of main) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(r.base - row.base) < mainH * 0.5) row.items.push(r);
    else rows.push({ base: r.base, items: [r] });
  }
  // sparse rows float around the real equation lines: big operators, oversized
  // delimiters, numerators and denominators, equation numbers. A line is populous by
  // content — a raised stack of five tall glyphs ") ( ∥ ∥ ∑" is not one; prose rows
  // are few-but-long runs, so judge by chars too
  const mass = r => r.items.reduce((s, t) => s + t.str.length, 0);
  const alnum = r => r.items.reduce((s, t) => s + (t.str.match(/[A-Za-z0-9α-ωϵϕ]/g) || []).length, 0);
  const isPop = r => mass(r) >= 12 || (r.items.length >= 5 && alnum(r) >= 3);

  // stacked fractions: the bar is vector art and never extracted, but numerator and
  // denominator straddle a line's baseline, centered on the same x, where the line
  // itself has a free slot
  for (const P of rows) {
    const side = (lo, hi) => {
      // (judged per glyph: a numerator shares its sparse row with the raised operators)
      const its = rows.filter(r => r !== P && !isPop(r)).flatMap(r => r.items.map(t => ({ t, r })))
        .filter(it => it.t.base - P.base > lo * mainH && it.t.base - P.base < hi * mainH &&
          !/^[∥‖|()\[\]{}∑∏∫]+$/.test(it.t.str))
        .sort((a, b) => a.t.x - b.t.x);
      const groups = [];
      for (const it of its) {
        const g = groups[groups.length - 1];
        if (g && it.t.x - g.x1 < mainH * 0.6) { g.items.push(it); g.x1 = Math.max(g.x1, it.t.x1); }
        else groups.push({ items: [it], x0: it.t.x, x1: it.t.x1 });
      }
      return groups.filter(g => g.items.length <= 6 && g.items.some(it => /[A-Za-z0-9α-ωϵϕ]/.test(it.t.str)));
    };
    const nums = side(-1.1, -0.3), dens = side(0.3, 1.1);
    for (const n of nums) {
      const d = dens.find(d => !d.taken && Math.abs((d.x0 + d.x1) / 2 - (n.x0 + n.x1) / 2) < mainH * 0.6);
      if (!d) continue;
      const x0 = Math.min(n.x0, d.x0), x1 = Math.max(n.x1, d.x1);
      if (P.items.some(t => (t.x + t.x1) / 2 > x0 && (t.x + t.x1) / 2 < x1)) continue;
      d.taken = true;
      const txt = g => g.items.map(it => it.t.str).join(' ');
      for (const it of [...n.items, ...d.items]) it.r.items.splice(it.r.items.indexOf(it.t), 1);
      const simple = n.items.length === 1 && d.items.length === 1;
      const str = txt(n) === '1' && txt(d) === '2' ? 'one half'
        : simple ? txt(n) + ' over ' + txt(d) : 'the fraction ' + txt(n) + ' over ' + txt(d) + ' ,';
      P.items.push({ str, x: x0, w: x1 - x0, x1, h: mainH, base: P.base });
    }
  }
  rows = rows.filter(r => r.items.length);

  // dissolve the remaining sparse rows into the nearest populous row, preferring the
  // one below (TeX raises op baselines)
  const populous = rows.filter(isPop);
  if (populous.length) {
    for (const row of rows) {
      if (isPop(row)) continue;
      let tgt = populous.filter(p => p.base > row.base && p.base - row.base < mainH * 1.9)
        .sort((a, b) => a.base - b.base)[0];
      if (!tgt) tgt = populous.slice().sort((a, b) => Math.abs(a.base - row.base) - Math.abs(b.base - row.base))[0];
      if (tgt && Math.abs(tgt.base - row.base) < mainH * 3) {
        for (const it of row.items) {
          // a dot floating over "=" is ≐ ("defined as"), not a full stop
          const eq = it.str === '.' && tgt.items.find(t => /^=/.test(t.str) && it.x > t.x - 2 && it.x < t.x + mainH);
          if (eq) eq.str = '≜' + eq.str.slice(1); else tgt.items.push(it);
        }
        row.items = [];
      }
    }
    rows = rows.filter(r => r.items.length);
  }
  for (const row of rows) row.items.sort((p, q) => p.x - q.x);

  // script clusters (nested scripts sit within ~2.8pt of each other)
  script.sort((p, q) => p.x - q.x);
  const clusters = [];
  for (const r of script) {
    let home = null;
    for (const c of clusters)
      if (r.x - c.x1 < 5 && r.base > c.b0 - 2.8 && r.base < c.b1 + 2.8) { home = c; break; }
    if (home) {
      home.items.push(r); home.x1 = Math.max(home.x1, r.x1);
      home.b0 = Math.min(home.b0, r.base); home.b1 = Math.max(home.b1, r.base);
    } else clusters.push({ items: [r], x0: r.x, x1: r.x1, b0: r.base, b1: r.base });
  }
  for (const c of clusters) {
    c.items.sort((p, q) => p.x - q.x);
    c.text = c.items.map(t => t.str).join(' ');
  }

  // dispatch clusters: operator limit | inline script | underbrace label
  const under = new Map(), over = new Map(), labels = [];
  const inject = [];
  // Limits first. A limit belongs to an operator in the NEAREST row: big operators
  // hang from a raised baseline, so in stacked equations the sum of the next line
  // sits closer to a lower limit than its own sum does. Stacked limits are x-aligned
  // with the operator; a script at baseline level only counts right behind it.
  const big = t => /^[∑∏∫]$/.test(t.str);
  const claims = new Map(), rest = [];
  for (const c of clusters) {
    const cb = (c.b0 + c.b1) / 2, cx = (c.x0 + c.x1) / 2;
    const cand = rows.filter(r => Math.abs(r.base - cb) < mainH * 2.9)
      .sort((a, b) => Math.abs(a.base - cb) - Math.abs(b.base - cb));
    const isOp = t => (MS_OP(t.str) || /(^|[^A-Za-z])E$/.test(t.str)) &&
      !(big(t) && (claims.get(t) || []).length >= 2);
    let op = null;
    if (cand.length && Math.abs(cb - cand[0].base) <= mainH * 0.45) {
      // a true sub/superscript of its own row never reaches into another row
      op = cand[0].items.find(t => isOp(t) && Math.abs(t.x1 - c.x0) < 3);
    } else for (const row of cand) {
      // in a glued run like "= E" only the last glyph is the operator
      const ox = t => MS_OP(t.str) ? t.x : Math.max(t.x, t.x1 - mainH * 0.8);
      op = row.items.find(t => isOp(t) &&
        ((c.x0 > ox(t) - 3 && c.x0 < t.x1 + 3) || (cx > ox(t) - 3 && cx < t.x1 + 3)));
      if (op) break;
    }
    if (!op) { rest.push(c); continue; }
    if (!claims.has(op)) claims.set(op, []);
    claims.get(op).push(c);
  }
  for (const [op, cs] of claims) {
    if (big(op) && cs.length > 1) {
      cs.sort((a, b) => a.b0 - b.b0);
      over.set(op, cs[0].text); under.set(op, cs[1].text);
    } else if (big(op)) {
      ((cs[0].b0 + cs[0].b1) / 2 > op.base ? under : over).set(op, cs[0].text);
    } else under.set(op, cs.sort((a, b) => a.x0 - b.x0).map(c => c.text).join(' '));
  }
  for (const c of rest) {
    const near = rows.slice().sort((a, b) => Math.abs(a.base - c.b0) - Math.abs(b.base - c.b0))[0];
    if (near && Math.abs(c.b0 - near.base) <= mainH * 0.45) { inject.push({ row: near, c }); continue; }
    // a note set over an equals sign qualifies it: "def" defines, "+"/"c" is equality
    // up to a constant
    const cx = (c.x0 + c.x1) / 2;
    const eq = near && c.b1 < near.base && /^(def|[+c.△∆])$/i.test(c.text) &&
      near.items.find(t => /^=/.test(t.str) && cx > t.x - 2 && cx < t.x + mainH * 0.9);
    if (eq) { eq.str = (/^[+c]$/i.test(c.text) ? '=\u0008' : '≜') + eq.str.slice(1); continue; }
    const above = rows.filter(r => r.base < c.b0 && c.b0 - r.base < mainH * 2.9).sort((a, b) => b.base - a.base);
    const below = rows.filter(r => r.base > c.b1 && r.base - c.b1 < mainH * 2.9).sort((a, b) => a.base - b.base);
    if (/^[a-z][a-z -]{3,}$/i.test(c.text) && above.length) { labels.push({ c, row: above[0] }); continue; }
    if (above.length || below.length) inject.push({ row: above[0] || below[0], c });
  }
  for (const { row, c } of inject) { row.items.push(...c.items); row.items.sort((p, q) => p.x - q.x); }

  // linearize rows
  const out = [];
  for (const row of rows) {
    const rp = [];
    const pre = nm ? nmPrefixes(row.items, mainH, nm) : null;
    let prevTok = null;
    for (const r of row.items) {
      // a tall bar is stacked from several pieces at the same x
      const dup = prevTok && /^[∥‖|]$/.test(r.str) && prevTok.str === r.str && Math.abs(prevTok.x - r.x) < 1.5;
      prevTok = r;
      if (dup) continue;
      let txt;
      if (/^[∑∏∫]$/.test(r.str)) {
        const u = under.get(r), o = over.get(r);
        const name = r.str === '∑' ? 'the sum' : r.str === '∏' ? 'the product' : '\u0001';
        txt = name + (u ? ' over ' + u : '') + (o ? ' up to ' + o : '') + ' of';
      } else if (/(^|[^A-Za-z])E$/.test(r.str) && (under.has(r) || r.str === 'E' ||
                 /^[(\[]/.test((row.items[row.items.indexOf(r) + 1] || {}).str || ''))) {
        txt = r.str.slice(0, -1) + ' the expectation' + (under.get(r) ? ' under ' + under.get(r) : '') + ' of';
      } else if (/^(lim|min|max|arg ?max|arg ?min)$/.test(r.str)) {
        txt = r.str + (under.get(r) ? ' over ' + under.get(r) : '') + ' of';
      } else if (colX1 && r.x > colX1 - 32 && /^\(\d+\)$/.test(r.str)) {
        txt = '\u0002 equation ' + r.str.slice(1, -1) + '.';
      } else txt = r.str;
      // names go right in front of their symbol, also inside a glued run (", o")
      for (const p of (pre && txt === r.str && pre.get(r)) || []) {
        const parts = txt.match(NM_TOKEN) || [txt];
        txt = [...parts.slice(0, p.at), p.text, ...parts.slice(p.at)].join(' ');
      }
      rp.push({ x1: r.x1, txt, main: r.h >= mainH * 0.8 });
    }
    // integral: the trailing d-term names the integration variable
    for (let i = 0; i < rp.length; i++) {
      if (!rp[i].txt.startsWith('\u0001')) continue;
      let di = -1;
      for (let j = rp.length - 1; j > i; j--) if (rp[j].main && /^d($|\s)/.test(rp[j].txt)) { di = j; break; }
      if (di > 0) {
        const v = rp.slice(di).filter(p => !p.txt.startsWith('\u0002')).map(p => p.txt).join(' ').replace(/^d\s*/, '').trim();
        rp[i].txt = rp[i].txt.replace('\u0001', 'the integral over ' + v + ' of').replace(' of of', ' of');
        for (let j = di; j < rp.length; j++) if (!rp[j].txt.startsWith('\u0002')) rp[j].txt = '';
      } else rp[i].txt = rp[i].txt.replace('\u0001', 'the integral of');
    }
    let rowTxt = rp.map(p => p.txt).filter(Boolean).join(' ');
    for (const lb of labels) if (lb.row === row) rowTxt += ' (the ' + lb.c.text + ' term)';
    out.push(rowTxt);
  }
  let s = out.join(' ');

  // string mapping
  s = s.replace(/←\s*↩?/g, ' ').replace(/↩/g, ' ');
  let res = '', stack = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const prev = res.replace(/\s+$/, '');
    if (ch === '(' || ch === '[') {
      const isKL = /KL$/.test(prev);
      const fn = /[A-Za-zα-ωϵϕ]$/.test(prev) && !/\b(term|equation|of|given)$/.test(prev);
      stack.push(isKL ? 'kl' : fn ? 'of' : 'plain');
      if (isKL) res = res.replace(/KL\s*$/, 'the KL divergence between ');
      else res += fn ? ' of ' : ' , ';
    } else if (ch === ')' || ch === ']') { stack.pop(); res += ', '; }
    else if (ch === '‖' || ch === '∥') res += stack[stack.length - 1] === 'kl' ? ' and ' : '\u0007';
    else res += ch;
  }
  // double bars come in pairs around a norm; a lone one separates two things
  if ((res.match(/\u0007/g) || []).length % 2 === 0) {
    let open = false;
    res = res.replace(/\u0007/g, () => (open = !open) ? ' the norm of ' : '\u0003');
    res = res.replace(/\u0003\s*2(?![\d.])/g, ' , squared ').replace(/\u0003/g, ' , ');
  } else res = res.replace(/\u0007/g, ' parallel to ');
  s = res;
  s = s.replace(/(\d) ?: ?/g, '$1 to ')
    .replace(/\bln\b/g, 'log')
    .replace(/∼/g, ' is sampled from ')
    .replace(/≥/g, ' is at least ').replace(/≜|:=/g, ' is defined as ')
    .replace(/≈/g, ' is approximately ').replace(/≠/g, ' is not equal to ').replace(/∝/g, ' is proportional to ')
    .replace(/=/g, ' equals ')
    .replace(/−/g, ' minus ').replace(/\+/g, ' plus ')
    .replace(/\|/g, ' given ')
    .replace(/≤\s*/g, 'up to ').replace(/</g, ' before ')
    .replace(/×/g, ' times ').replace(/·/g, ' dot ')
    .replace(/∇/g, ' the gradient of ').replace(/∈/g, ' in ').replace(/\u0008/g, ', up to a constant, ');
  s = s.replace(/[αβγδεϵζηθικλμνξπρστυφϕχψωΔΘΩ\u000f]/g, m => ' ' + (MS_GREEK[m] || m) + ' ');
  s = s.replace(/\u0002/g, '—');
  s = s.replace(/\s+/g, ' ').replace(/\s+([,.])/g, '$1').replace(/,(\s*,)+/g, ',').replace(/,\s*\./g, '.')
    .replace(/,(?=[^\s\d])/g, ', ').replace(/^[,.\s]+/, '').trim();
  return s;
}

/* ---------------- named symbols ----------------
   "x t" says little at reading speed; "the position at time t, x t" does. The names
   come from the paper itself: the noun phrase in front of an inline formula ("the
   velocity v_t"), a coordination ("positions and momenta x_t, p_t"), a sentence
   ("with k as the wave number") or the label of an equation row ("Prior: p(z)").
   The fonts tell a symbol from a word — the article "a" from the variable a. */
const names = { on: store.get('names', true), kind: new Map(), use: null, list: [] };

const NM_GREEK = 'αβγδεζηθικλμνξπρστυφχψωϵϕΓΔΘΛΞΠΣΦΨΩ';
const nmSet = str => new Set(str.split(/\s+/).filter(Boolean));
const NM_STOP = nmSet(`the a an of for with from to in on at by as is are be been was were and or that which we our use uses
  used using denote denotes denoted this these those it its their each all any both some such only also then than when where
  while if can may will would should has have had not no into onto over under between through during via per so thus hence see
  given let assume assumes define defines defined called named respectively either predict predicts compute computes computed
  estimate maximize maximizes minimize minimizes follow follows sample samples sampled drawn draw draws obtain obtains obtained
  yields yield returns return gets get takes take start starts until beyond along initialize update imagine add train collect
  run choose set apply repeat evaluate infer fit observe execute`);
const NM_ADJ = nmSet(`continuous discrete vector-valued high-dimensional low-dimensional scalar finite infinite true compact
  imagined learned unknown different current previous next initial final new old real simple single multiple many several
  various certain corresponding following above below respective fixed random stochastic deterministic expected average total
  optimal approximate exact observed predicted actual entire whole full same other own general specific exponentially-weighted
  markovian gaussian diagonal dense combined joint overall resulting`);
const NM_GENERIC = nmSet(`model function parameter step factor rate size length index vector estimate term value number set
  network distribution variable constant coefficient weight matrix`);
const NM_FUNCY = nmSet(`model distribution policy function network prior posterior encoder decoder density likelihood kernel
  objective loss estimator critic actor bound`);
const NM_JUNK = nmSet(`every after before top best particular case upon following above other one two three first second last
  way kind type form use end part`);

const NM_TOKEN = /[^\s,;()\[\]{}|]+|[,;()\[\]{}|]/g;
const nmLetter = t => t.length === 1 && (/[A-Za-z]/.test(t) || NM_GREEK.includes(t));
const nmWord = w => /^[A-Za-z][A-Za-z-]*$/.test(w);
const nmIndex = c => /[a-z]/.test(c) || c === 'τ';     // a running index; capitals and other Greek label a symbol
function nmLemma(w) {
  w = w.toLowerCase();
  if (/ies$/.test(w) && w.length > 4) return w.slice(0, -3) + 'y';
  if (/(ch|sh|x|ss|z)es$/.test(w)) return w.slice(0, -2);
  if (/s$/.test(w) && !/ss$/.test(w) && w.length > 3) return w.slice(0, -1);
  return w;
}

// which fonts carry running text, which variables (math italic), which operators (math roman)
async function nmClassifyFonts(pages) {
  const stat = new Map();
  for (const rec of pages) for (const it of (rec.textContent || { items: [] }).items) {
    const str = (it.str || '').trim();
    if (!str) continue;
    const st = stat.get(it.fontName) || { chars: 0, runs: 0, letters: 0 };
    st.chars += str.length; st.runs++; st.letters += (str.match(/[A-Za-zα-ωϵϕ]/g) || []).length;
    stat.set(it.fontName, st);
  }
  // real font names need a page's operator list — only for pages that bring a new font
  const real = new Map();
  for (const rec of pages) {
    const ids = new Set((rec.textContent || { items: [] }).items.filter(it => (it.str || '').trim()).map(it => it.fontName));
    if ([...ids].every(id => real.has(id))) continue;
    try { await rec.page.getOperatorList(); } catch (e) {}
    for (const id of ids) {
      if (real.has(id)) continue;
      let name = '';
      try { if (rec.page.commonObjs.has(id)) name = rec.page.commonObjs.get(id).name || ''; } catch (e) {}
      real.set(id, name.replace(/^[A-Z]{6}\+/, ''));
    }
  }
  const fam = n => n.replace(/\d+$/, '').replace(/[-_ ,].*$/, '');
  let body = null, top = 0;
  for (const [id, st] of stat) if (st.chars > top) { top = st.chars; body = id; }
  const bodyFam = fam(real.get(body) || '');
  const kind = new Map();
  for (const [id, st] of stat) {
    const name = real.get(id) || '', avg = st.chars / st.runs, lettery = st.letters / st.chars >= 0.7;
    if (id === body || (bodyFam && fam(name) === bodyFam) || avg > 4) kind.set(id, 'text');
    else if (/MI\d*$|Ital|Oblique|-It$|Math-?It/i.test(name) || (avg <= 2 && lettery)) kind.set(id, 'var');
    else kind.set(id, 'op');
  }
  return kind;
}

// a block's glyph runs as word tokens: text | math, full size | script
function nmTokens(lines, kindOf, dom) {
  if (!dom) {
    const wt = new Map();
    for (const l of lines) for (const r of l.runs) wt.set(r.h, (wt.get(r.h) || 0) + r.str.length);
    const top = Math.max(0, ...wt.values());
    dom = Math.max(0, ...[...wt].filter(e => e[1] >= top * 0.5).map(e => e[0])) || 10;
  }
  const T = [];
  for (const l of lines) for (const r of l.runs) {
    const kind = kindOf(r.f);
    let at = -1;
    for (const w of r.str.match(NM_TOKEN) || []) {
      at++;
      const parts = w.length > 1 && /[.:]$/.test(w) && !/\d[.:]$/.test(w) ? [w.slice(0, -1), w.slice(-1)] : [w];
      for (const t of parts) {
        const last = T[T.length - 1];
        // a word hyphenated across the line break
        if (last && kind === 'text' && !last.math && last.t.length > 2 && /-$/.test(last.t) && /^[a-z]/.test(t) && last.r !== r) last.t = last.t.slice(0, -1) + t;
        else T.push({ t, math: kind !== 'text', v: kind === 'var', script: r.h < dom * 0.82, x: r.x, base: r.base, r, at });
      }
    }
  }
  return T;
}

// symbols in a token run: variables (x_t → "x", V_λ → "V_λ") and applications (p_θ(x_t|z_t) → "p_θ(x|z)")
function nmEntities(T) {
  const base = k => !k.script && k.v && nmLetter(k.t) && k.t !== 'E';
  // some papers set their distributions upright: a roman letter is a symbol when it is applied, "p("
  const head = (k, i) => base(k) || (k.math && !k.script && nmLetter(k.t) && k.t !== 'E' &&
    T.slice(i + 1).find(q => !q.script) === T.slice(i + 1).find(q => q.t === '(' && !q.script) && T.slice(i + 1).some(q => q.t === '('));
  const ents = [];
  for (let i = 0; i < T.length;) {
    const k = T[i];
    if (!head(k, i)) { i++; continue; }
    let j = i + 1;
    const subs = [];
    while (j < T.length && T[j].script) { if (T[j].base > k.base - 0.5) subs.push(T[j]); j++; }
    const letters = [...subs.map(q => q.t).join('')].filter(c => /[A-Za-z]/.test(c) || NM_GREEK.includes(c));
    const label = letters.filter(c => !nmIndex(c)).join('');
    const e = { key: k.t + (label ? '_' + label : ''), sym: k.t, label, index: letters.filter(nmIndex), subs, i, j };
    if (j < T.length && T[j].t === '(' && !T[j].script) {
      let depth = 0, m = j;
      const args = [];
      for (; m < T.length; m++) {
        const a = T[m];
        if (a.script) continue;
        if (a.t === '(') depth++;
        else if (a.t === ')') { if (--depth <= 0) { m++; break; } }
        else if (a.t === '|') args.push('|');
        else if (base(a)) args.push(a.t);
      }
      const sig = args.join(',').replace(/,?\|,?/g, '|');
      ents.push({ ...e, fn: true, key: e.key + '(' + sig + ')', loose: k.t + '(' + sig + ')', j: m });
      i = j + 1;       // its arguments are symbols too
      continue;
    }
    ents.push(e);
    i = j;
  }
  return ents;
}

// noun phrase ending right before token i: modifiers + singular head, or null
function nmLeftNP(T, i) {
  const words = [];
  for (let k = i - 1; k >= 0 && words.length < 4; k--) {
    if (T[k].math || !nmWord(T[k].t) || NM_STOP.has(T[k].t.toLowerCase())) break;
    words.unshift(T[k].t.toLowerCase());
  }
  while (words.length && (NM_ADJ.has(words[0]) || /ly$/.test(words[0]))) words.shift();
  if (!words.length) return null;
  const head = words[words.length - 1];
  if (head.length < 3 || /ing$|ed$/.test(head) || NM_ADJ.has(head)) return null;
  return [...words.slice(0, -1), nmLemma(head)];
}

function nmMine(pages, kindOf) {
  const ev = new Map(), nouns = new Map(), asBase = new Map(), asIndex = new Map();
  const add = (e, np, src) => { if (!ev.has(e.key)) ev.set(e.key, []); ev.get(e.key).push({ np, src }); };
  const bump = (m, k) => m.set(k, (m.get(k) || 0) + 1);
  const DET = nmSet('the a an each this these those every our its their some any no');
  for (const rec of pages) for (const b of rec.blocks || []) {
    if (b.math) {
      // labelled rows of a display: "Prior:   p(z_t | z_{t-1})"
      const T = nmTokens(b.lines, kindOf);
      for (const e of nmEntities(T)) { bump(asBase, e.sym); for (const c of e.index) bump(asIndex, c); }
      const rows = [];
      for (const t of T.filter(t => !t.script).sort((p, q) => p.base - q.base)) {
        const row = rows[rows.length - 1];
        if (row && Math.abs(t.base - row[0].base) < 4) row.push(t); else rows.push([t]);
      }
      for (const row of rows) {
        row.sort((p, q) => p.x - q.x);
        let n = 0;
        while (n < row.length && (!row[n].math || row[n].t === ':')) n++;
        const colon = row.slice(0, n).findIndex(t => t.t === ':');
        if (colon < 1 || colon > 4 || n >= row.length) continue;
        const words = row.slice(0, colon).map(t => t.t);
        if (!words.every(nmWord)) continue;
        const span = T.filter(t => t.math && Math.abs(t.base - row[0].base) < 6 && t.x >= row[n].x - 1).sort((p, q) => p.x - q.x);
        const ents = nmEntities(span);
        const target = ents.find(e => e.fn) || ents[0];
        if (target) add(target, [...words.slice(0, -1).map(w => w.toLowerCase()), nmLemma(words[words.length - 1])], 'L');
      }
      continue;
    }
    if (b.aux || b.cap) continue;
    const T = nmTokens(b.lines, kindOf);
    for (let i = 0; i < T.length; i++) {
      if (DET.has(T[i].t.toLowerCase()))
        for (let k = i + 1; k < Math.min(i + 5, T.length) && !T[k].math && nmWord(T[k].t); k++) bump(nouns, nmLemma(T[k].t));
    }
    for (let i = 0; i < T.length;) {
      if (!T[i].math) { i++; continue; }
      let j = i;
      while (j < T.length && T[j].math) j++;
      const span = T.slice(i, j), ents = nmEntities(span);
      for (const e of ents) { bump(asBase, e.sym); for (const c of e.index) bump(asIndex, c); }
      const first = ents[0];
      if (first && first.i === 0) {
        // the symbols leading the formula, comma-separated: "x_t , p_t ∼ …"
        const lead = [first];
        for (let pos = first.j; pos < span.length && span[pos].t === ',';) {
          const nxt = ents.find(e => e.i === pos + 1);
          if (!nxt) break;
          lead.push(nxt); pos = nxt.j;
        }
        const fn = ents.find(e => e.fn);
        let nps = null;
        if (lead.length > 1) {
          // "N1, N2 and Nk" in front of k symbols
          nps = [];
          for (let k = i, n = 0; n < lead.length; n++) {
            const np = nmLeftNP(T, k);
            if (!np) { nps = null; break; }
            nps.unshift(np);
            k -= np.length;
            while (k > 0 && !T[k - 1].math && NM_ADJ.has(T[k - 1].t.toLowerCase())) k--;
            if (n < lead.length - 1) { if (k > 0 && /^(and|,|&)$/i.test(T[k - 1].t)) k--; else { nps = null; break; } }
          }
        }
        if (nps) lead.forEach((e, n) => add(e, nps[n], 'C'));
        else {
          const np = nmLeftNP(T, i);
          const head = np && np[np.length - 1];
          // "the prior z ∼ p(z)" names the distribution, "samples x ∼ p(x)" the variable
          const target = np && (fn && NM_FUNCY.has(head) ? fn : first);
          if (target && !(NM_FUNCY.has(head) && !target.fn && ents.length > 1)) {
            add(target, np, 'A');
            for (const e of lead.slice(1)) add(e, np, 'C');                      // "weights u, v, w"
            if (ents.length === 1 && j + 1 < T.length && /^and$/i.test(T[j].t) && T[j + 1].math) {
              let m = j + 1;
              while (m < T.length && T[m].math) m++;
              const e2 = nmEntities(T.slice(j + 1, m));
              if (e2.length === 1) add(e2[0], np, 'A');                           // "weights u and v"
            }
          }
        }
        // "[k] as the wave number", "[β] is the scale" — not inside "X and Y are the N and M"
        const alone = ents.length === 1 && first.j === span.length && !(i > 0 && /^(and|,)$/i.test(T[i - 1].t));
        if (alone && j < T.length && /^(as|is|are|denotes|denote|represents|be)$/i.test(T[j].t)) {
          let k = j + 1;
          if (k < T.length && /^(the|a|an|our)$/i.test(T[k].t)) k++;
          let m = k;
          while (m < T.length && m - k < 4 && !T[m].math && nmWord(T[m].t) && !NM_STOP.has(T[m].t.toLowerCase())) m++;
          const np = m > k ? nmLeftNP(T, m) : null;
          if (np) add(first, np, 'S');
        }
        // "the depth is [D = 15]", "a batch size of [B = 32]"
        if (i >= 2 && /^(is|of)$/i.test(T[i - 1].t) && span.slice(0, 3).some(t => /^=/.test(t.t))) {
          const np = nmLeftNP(T, i - 1);
          if (np) add(first, np, 'S');
        }
      }
      i = j;
    }
  }
  // a short name per symbol. Sure: a label, a sentence, a coordination, or two mentions that
  // agree. A single bare mention only counts when the name starts with the symbol's letter
  // (mass m, depth D) — symbols are usually initials
  const gloss = new Map();
  for (const [key, all] of ev) {
    let cands = all.filter(c => !NM_JUNK.has(c.np[c.np.length - 1]));
    if (!cands.length) continue;
    // "temperature parameter" and "temperature" are one name, the short one
    const heads = new Set(cands.map(c => c.np[c.np.length - 1]));
    cands = cands.map(c => c.np.length > 1 && c.src !== 'L' && NM_GENERIC.has(c.np[c.np.length - 1]) && heads.has(c.np[c.np.length - 2])
      ? { ...c, np: c.np.slice(0, -1) } : c);
    const count = new Map();
    for (const c of cands) bump(count, c.np[c.np.length - 1]);
    const ranked = [...count].sort((p, q) => q[1] - p[1]);
    const [head, n] = ranked[0];
    const mine = cands.filter(c => c.np[c.np.length - 1] === head);
    const label = mine.find(c => c.src === 'L');
    if (ranked[1] && ranked[1][1] === n && !label) continue;    // two names tie: say neither
    let name = head;
    if (label) name = label.np.join(' ');                       // an author's label is the name, whole
    else {
      const mods = new Map();
      for (const c of mine) if (c.np.length > 1) bump(mods, c.np[c.np.length - 2]);
      const best = [...mods].sort((p, q) => q[1] - p[1])[0];
        // "model" says nothing without its modifier; "state" needs none unless it always has it
      if (best && !NM_ADJ.has(best[0]) && (NM_GENERIC.has(head) || best[1] === mine.length)) name = best[0] + ' ' + head;
    }
    if (NM_GENERIC.has(name)) continue;
    // (two mentions among many that say something else are no agreement)
    const sure = (n >= 2 && n * 5 >= cands.length * 2) || mine.some(c => 'LSC'.includes(c.src));
    if (n * 2 < cands.length && !sure) continue;
    // a single bare mention must at least be a word the paper itself uses as a noun ("the … depth")
    if (!sure && !(nouns.get(head) >= 1)) continue;
    const initial = name.split(' ').some(w => w[0] === key[0].toLowerCase());
    if (sure || initial) gloss.set(key, name);
  }
  // an application named without its label also names the labelled one: p(x|z) ↔ p_θ(x|z)
  const loose = new Map();
  for (const [key, name] of gloss) {
    const m = key.match(/^(.)_[^()]+(\(.*\))$/);
    if (m && !gloss.has(m[1] + m[2]) && !loose.has(m[1] + m[2])) loose.set(m[1] + m[2], name);
  }
  // symbols used mostly as an index (t, τ, n) are named through what they index, never alone
  const indexSyms = new Set([...asIndex].filter(([c, n]) => n >= (asBase.get(c) || 0)).map(e => e[0]));
  const timey = new Set([...gloss].filter(([k, name]) => k.length === 1 && /\btime\b/.test(name)).map(e => e[0]));
  return { gloss, loose, indexSyms, timey, kindOf, ev };
}

// what to say in front of which glyph of an equation row
function nmPrefixes(items, mainH, nm) {
  const T = nmTokens([{ runs: items }], nm.kindOf, mainH / 0.82 * 0.8);
  const pre = new Map();
  const put = (tok, text) => { if (!pre.has(tok.r)) pre.set(tok.r, []); pre.get(tok.r).unshift({ at: tok.at, text }); };
  let label = '', n = 0;
  while (n < T.length && !T[n].math && T[n].t !== ':') n++;
  if (n && n < T.length && T[n].t === ':') label = T.slice(0, n).map(t => t.t.toLowerCase()).join(' ');
  const integral = items.some(it => it.str.includes('∫'));
  let coveredTo = -1;
  for (const e of nmEntities(T)) {
    if (e.i < coveredTo) continue;                 // inside an application that already has its name
    const name = e.fn ? nm.gloss.get(e.key) || nm.gloss.get(e.loose) || nm.loose.get(e.loose) : nm.gloss.get(e.key);
    if (!name) continue;
    if (e.fn) {
      coveredTo = e.j;
      if (label && nmLemma(label.split(' ').pop()) === name.split(' ').pop() && label.split(' ').slice(0, -1).join(' ') === name.split(' ').slice(0, -1).join(' ')) continue;
      put(T[e.i], 'the ' + name + ' ,');
    } else {
      if (nm.indexSyms.has(e.sym) && !e.label) continue;
      // the d of an integral's "d s" is no distance
      if (e.sym === 'd' && !e.subs.length && integral && T[e.j] && T[e.j].v) continue;
      const time = !e.label && e.index.length && nm.timey.has(e.index[0]);
      put(T[e.i], 'the ' + name + (time ? ' at time ' + e.subs.map(q => q.t).join(' ') + ' ,' : ''));
    }
  }
  return pre;
}

// once every page is read: learn the names, then speak the formulas again with them
async function nmBuild(pdf) {
  names.use = null; names.list = []; names.ready = false;
  try {
    const kind = await nmClassifyFonts(state.pages);
    if (state.pdf !== pdf) return;
    names.kind = kind;
    const nm = nmMine(state.pages, f => kind.get(f) || 'text');
    names.use = nm.gloss.size ? nm : null;
    names.list = [...nm.gloss].map(([k, name]) => k + ' = ' + name);
    nmRespeak();
  } catch (e) { console.warn('names:', e); }
  names.ready = true;
}
function nmRespeak() {
  for (const rec of state.pages) for (const b of rec.blocks || []) {
    if (!b.math || !b.mathRuns) continue;
    let spoken = null;
    try { spoken = speakMathRegion(b.mathRuns, b.x1 + 4, names.on ? names.use : null); } catch (e) {}
    if (spoken) { b.text = spoken; b.sentences = splitSentences(spoken); }
  }
  const r = state.reading;
  if (r) {
    const b = state.pages[r.page] && state.pages[r.page].blocks[r.block];
    if (b && r.sentence >= b.sentences.length) r.sentence = b.sentences.length - 1;
  }
  updateButtons();
}

function median(a) { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] || 10; }

function splitSentences(text) {
  const parts = text.split(/(?<=[.!?…])\s+(?=[A-Z0-9("'“])/).flatMap(p => {
    if (p.length <= 320) return [p];
    const out = []; // very long "sentence": chunk at commas/spaces
    let rest = p;
    while (rest.length > 320) {
      let cut = rest.lastIndexOf(', ', 300);
      if (cut < 100) cut = rest.lastIndexOf(' ', 300);
      if (cut < 100) cut = 300;
      out.push(rest.slice(0, cut + 1)); rest = rest.slice(cut + 1);
    }
    out.push(rest);
    return out;
  }).map(s => s.trim()).filter(Boolean);
  // map char offsets
  const sentences = [];
  let pos = 0;
  for (const s of parts) {
    const start = text.indexOf(s, pos);
    sentences.push({ text: s, start, end: start + s.length });
    pos = start + s.length;
  }
  return sentences;
}

/* ---------------- overlays & highlight ---------------- */
function buildOverlays(rec) {
  for (const el of rec.wrap.querySelectorAll('.blk')) el.remove();
  rec.blocks.forEach((b, bi) => {
    const d = document.createElement('div');
    d.className = b.aux ? 'blk aux' : 'blk';
    d.dataset.b = bi;
    d.title = b.aux ? 'Read this (auto-flow skips it)' : 'Read from here';
    d.onclick = e => {
      const y = (e.clientY - rec.wrap.getBoundingClientRect().top) / state.scale;
      startReading(rec.num - 1, bi, sentenceAtY(b, y));
    };
    b.el = d;
    rec.wrap.appendChild(d);
  });
  positionOverlays(rec);
}
function positionOverlays(rec) {
  if (!rec.blocks) return;
  const s = state.scale;
  for (const b of rec.blocks) {
    if (!b.el) continue;
    b.el.style.left = ((b.x0 - 3) * s) + 'px';
    b.el.style.top = ((b.top - 2) * s) + 'px';
    b.el.style.width = ((b.x1 - b.x0 + 6) * s) + 'px';
    b.el.style.height = ((b.bottom - b.top + 4) * s) + 'px';
  }
}
function sentenceAtY(b, y) {
  // find first char-run at or below click line, return its sentence
  let best = 0, bestD = 1e9;
  for (const c of b.chars) {
    const d = Math.abs(c.top + c.h / 2 - y);
    if (d < bestD) { bestD = d; best = c.start; }
  }
  const i = b.sentences.findIndex(sn => best < sn.end);
  return Math.max(0, i);
}

function refreshHighlight() {
  for (const rec of state.pages) if (rec.hlLayer) rec.hlLayer.innerHTML = '';
  const r = state.reading;
  if (!r) return;
  const rec = state.pages[r.page];
  const b = rec.blocks && rec.blocks[r.block];
  if (!b) return;
  const sn = b.sentences[r.sentence];
  if (!sn) return;
  const s = state.scale;
  // merge char runs of this sentence per line
  const rows = new Map();
  for (const c of b.chars) {
    if (c.end <= sn.start || c.start >= sn.end) continue;
    const key = Math.round(c.top);
    const row = rows.get(key) || { x0: c.x, x1: c.x + c.w, top: c.top, h: c.h };
    row.x0 = Math.min(row.x0, c.x); row.x1 = Math.max(row.x1, c.x + c.w);
    row.h = Math.max(row.h, c.h);
    rows.set(key, row);
  }
  // math blocks speak synthesized text with no char map — highlight the whole formula
  if (!rows.size && b.math) rows.set(0, { x0: b.x0, x1: b.x1, top: b.top, h: b.bottom - b.top });
  for (const row of rows.values()) {
    const d = document.createElement('div');
    d.className = 'hlrect';
    d.style.cssText = `left:${(row.x0 - 1) * s}px;top:${(row.top - 1) * s}px;width:${(row.x1 - row.x0 + 2) * s}px;height:${(row.h + 2) * s}px;`;
    rec.hlLayer.appendChild(d);
  }
  $('nowReading').textContent = sn.text;
  $('nowReading').classList.add('active');
  if (state.follow) scrollToCurrent(false);
}

// Bring the highlighted sentence on screen. force=true always centers it;
// otherwise the view only moves when the highlight is not fully visible.
function scrollToCurrent(force) {
  const r = state.reading;
  if (!r) return;
  const rec = state.pages[r.page];
  if (!rec || !rec.hlLayer.firstChild) return;
  if (!force) {
    const vr = viewer.getBoundingClientRect();
    let top = Infinity, bot = -Infinity;
    for (const el of rec.hlLayer.children) {
      const b = el.getBoundingClientRect();
      top = Math.min(top, b.top); bot = Math.max(bot, b.bottom);
    }
    const pad = 8;
    if (top >= vr.top + pad && bot <= vr.bottom - pad) return; // fully visible, don't move
  }
  rec.hlLayer.firstChild.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

/* ---------------- reading engine ---------------- */
let speakTimer = null, lastCancelTs = 0;
function startReading(pageIdx, blockIdx, sentIdx = 0) {
  stopUtterance();
  state.reading = { page: pageIdx, block: blockIdx, sentence: sentIdx, flow: false };
  state.silentStreak = 0;
  state.playing = true;
  saveResume();
  updateButtons();
  speakCurrent();
}
function speakCurrent() {
  clearTimeout(speakTimer);
  const r = state.reading;
  if (!r || !state.playing) return;
  const rec = state.pages[r.page];
  if (!rec.blocks) { speakTimer = setTimeout(speakCurrent, 150); return; } // extraction still running
  const b = rec.blocks[r.block];
  if (!b || !b.sentences[r.sentence]) { advance(); return; }
  if (b.aux && r.flow) { advance(); return; } // auto-flow skips captions/footnotes/page furniture
  // Edge silently swallows a speak() issued too soon after cancel() (rapid re-clicks) — wait out the window
  const since = Date.now() - lastCancelTs;
  if (since < 220) { speakTimer = setTimeout(speakCurrent, 230 - since); return; }
  refreshHighlight();
  const text = b.sentences[r.sentence].text;
  const u = new SpeechSynthesisUtterance(text);
  const v = currentVoice();
  if (v) u.voice = v;
  u.rate = parseFloat($('rate').value);
  // Edge's online voices sometimes fire bogus error events while the audio still
  // plays, and sometimes drop onend — so poll the actual audio state and never
  // stop the flow on an error event alone
  let done = false, sawSpeaking = false;
  const started = Date.now();
  const maxMs = 5000 + (text.length * 95) / (u.rate || 1); // ceiling for a zombie 'speaking' flag
  const finish = ok => {
    if (done || state.utter !== u) return;
    done = true;
    clearInterval(watch);
    if (!state.playing) return;
    if (ok) { state.silentStreak = 0; advance(); }
    else if (++state.silentStreak >= 3) {
      setStatus('No audio is coming through' + (/Online/.test((v || {}).name || '') ? ' — online voices need network; try a local voice.' : '.'));
      state.playing = false; updateButtons();
    } else advance(); // skip this sentence; the next one may work
  };
  const watch = setInterval(() => {
    if (done || state.utter !== u) { clearInterval(watch); return; }
    if (speechSynthesis.speaking) {
      sawSpeaking = true;
      if (Date.now() - started > maxMs) { // zombie: 'speaking' stuck true after heavy cancel use
        done = true;
        clearInterval(watch);
        stopUtterance();
        if (state.playing && state.reading) advance();
      }
    }
    else if (sawSpeaking) finish(true);                 // audio played and ended (onend was dropped)
    else if (Date.now() - started > 7000) finish(false); // never started
  }, 400);
  u.onend = () => finish(true);
  u.onerror = e => {
    if (e.error === 'interrupted' || e.error === 'canceled') { done = true; clearInterval(watch); }
  };
  state.utter = u;
  speechSynthesis.speak(u);
}
function advance() {
  const r = state.reading;
  if (!r) return;
  const rec = state.pages[r.page];
  const b = rec.blocks[r.block];
  if (b && r.sentence + 1 < b.sentences.length) r.sentence++;
  else if (rec.blocks && r.block + 1 < rec.blocks.length) { r.block++; r.sentence = 0; r.flow = true; }
  else if (r.page + 1 < state.pages.length) { r.page++; r.block = 0; r.sentence = 0; r.flow = true; }
  else { finish(); return; }
  saveResume();
  if (state.playing) speakCurrent();
  else refreshHighlight();
}
function retreat() {
  const r = state.reading;
  if (!r) return;
  for (let hop = 0; hop < 40; hop++) {
    if (r.sentence > 0) { r.sentence--; break; }
    const before = r.page + ':' + r.block;
    if (r.block > 0) { r.block--; r.sentence = Math.max(0, (state.pages[r.page].blocks[r.block].sentences.length || 1) - 1); }
    else if (r.page > 0) {
      r.page--;
      const bl = state.pages[r.page].blocks || [];
      r.block = Math.max(0, bl.length - 1);
      r.sentence = bl.length ? Math.max(0, bl[r.block].sentences.length - 1) : 0;
    }
    if (before === r.page + ':' + r.block) break; // start of document
    const bl2 = state.pages[r.page].blocks;
    if (!bl2 || !bl2[r.block] || !bl2[r.block].aux) break;
    r.sentence = 0; // landed on aux — keep walking back past it
  }
  r.flow = false;
  if (state.playing) { stopUtterance(); state.playing = true; speakCurrent(); } else refreshHighlight();
}
function moveBlock(dir) {
  const r = state.reading;
  if (!r) return;
  for (let hop = 0; hop < 40; hop++) {
    const before = r.page + ':' + r.block;
    const rec = state.pages[r.page];
    if (dir > 0) {
      if (rec.blocks && r.block + 1 < rec.blocks.length) { r.block++; r.sentence = 0; }
      else if (r.page + 1 < state.pages.length) { r.page++; r.block = 0; r.sentence = 0; }
    } else {
      if (r.block > 0) { r.block--; r.sentence = 0; }
      else if (r.page > 0) { r.page--; r.block = Math.max(0, (state.pages[r.page].blocks || []).length - 1); r.sentence = 0; }
    }
    if (before === r.page + ':' + r.block) break; // document edge
    const bl = state.pages[r.page].blocks;
    if (!bl || !bl[r.block] || !bl[r.block].aux) break; // body block (or page not extracted yet)
  }
  r.flow = false;
  if (state.playing) { stopUtterance(); state.playing = true; speakCurrent(); } else refreshHighlight();
}
function stopUtterance() {
  state.utter = null;
  clearTimeout(speakTimer);
  lastCancelTs = Date.now();
  try { speechSynthesis.cancel(); } catch (e) {}
}
function pauseReading() {
  state.playing = false;
  stopUtterance();
  saveResume();
  updateButtons();
}
function resumeReading() {
  if (!state.reading) return;
  state.playing = true;
  updateButtons();
  speakCurrent();
}
function stopReading() {
  state.playing = false;
  saveResume();
  state.reading = null;
  stopUtterance();
  refreshHighlight();
  $('nowReading').textContent = '';
  $('nowReading').classList.remove('active');
  updateButtons();
}
function finish() {
  setStatus('Finished the document.');
  state.playing = false;
  updateButtons();
}
function updateButtons() {
  $('playBtn').textContent = state.playing ? '⏸' : '▶';
  $('playBtn').disabled = !state.reading && !state.pdf;
  $('stopBtn').disabled = !state.reading;
  $('jumpBtn').disabled = !state.reading;
  $('followBtn').classList.toggle('active', state.follow);
  $('namesBtn').classList.toggle('active', names.on);
  $('namesBtn').title = 'Name the symbols in formulas: “the position at time t, x t”' +
    (names.list.length ? ' — learned from this PDF: ' + names.list.join(', ') : state.pdf ? ' — no definitions found in this PDF' : '');
}
let statusFlashTimer = null;
function setStatus(msg) {
  $('nowReading').classList.remove('active');
  $('nowReading').textContent = msg;
  if (!state.statusbar) { // bar hidden: flash the message briefly so feedback isn't lost
    clearTimeout(statusFlashTimer);
    document.body.classList.add('showstatus');
    statusFlashTimer = setTimeout(() => { if (!state.statusbar) document.body.classList.remove('showstatus'); }, 5000);
  }
}
function applyStatusBar() {
  clearTimeout(statusFlashTimer);
  document.body.classList.toggle('showstatus', state.statusbar);
  $('statusBtn').classList.toggle('active', state.statusbar);
}

/* ---------------- controls ---------------- */
$('playBtn').onclick = () => {
  if (state.playing) pauseReading();
  else if (state.reading) resumeReading();
  else if (state.pages.length && state.pages[0].blocks && state.pages[0].blocks.length) startReading(0, 0, 0);
};
$('stopBtn').onclick = stopReading;
$('rate').oninput = () => {
  $('rateVal').textContent = parseFloat($('rate').value).toFixed(1) + '×';
  store.set('rate', $('rate').value);
  if (state.playing) { stopUtterance(); state.playing = true; speakCurrent(); }
};
$('rate').value = store.get('rate', 1.1);
$('rateVal').textContent = parseFloat($('rate').value).toFixed(1) + '×';

$('followBtn').onclick = () => {
  state.follow = !state.follow;
  store.set('follow', state.follow);
  updateButtons();
  refreshHighlight();
};
$('jumpBtn').onclick = () => scrollToCurrent(true);
$('namesBtn').onclick = () => {
  names.on = !names.on;
  store.set('names', names.on);
  nmRespeak();
};
$('statusBtn').onclick = () => {
  state.statusbar = !state.statusbar;
  store.set('statusbar', state.statusbar);
  applyStatusBar();
};
applyStatusBar();

document.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.code === 'Space') { e.preventDefault(); $('playBtn').onclick(); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); if (state.reading) { stopUtterance(); advance(); } }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); retreat(); }
  else if (e.key === 'ArrowDown' && state.reading) { e.preventDefault(); moveBlock(1); }
  else if (e.key === 'ArrowUp' && state.reading) { e.preventDefault(); moveBlock(-1); }
});

window.addEventListener('beforeunload', stopUtterance);
updateButtons();

/* ---------------- ear / mouse mode ---------------- */
function setMode(m) {
  store.set('mode', m);
  document.body.dataset.mode = m;
  $('modeEar').classList.toggle('active', m === 'ear');
  $('modeMouse').classList.toggle('active', m === 'mouse');
}
$('modeEar').onclick = () => setMode('ear');
$('modeMouse').onclick = () => setMode('mouse');
setMode(store.get('mode', 'ear'));

// optional ?file= URL
const qp = new URLSearchParams(location.search).get('file');
if (qp) { $('urlInput').value = qp; openUrl(qp); }
