import { Tracker, drawHands } from './tracker.js';
import {
  T, D, SD, FEATURE_VERSION, bodyFrame, prepareFrame, activeSegment, segmentClip, Segmenter, frameToHands, mainSegment,
  staticFromPrepared, mirrorStatic, segmentMotion, staticToHands, STATIC_SPEED,
} from './features.js';
import { SignClassifier, StaticClassifier, packClip, decide, decodeClip } from './classifier.js';
import {
  SIGN_LANGS, TARGET_LANGS, CATEGORIES, categoryOf, meaning, REST_LABEL, BUILTIN_GESTURES,
  letterImage, referenceVideoUrl, ISL_DICTIONARY_URL, offlineTranslate,
} from './vocab.js';

const $ = (id) => document.getElementById(id);
const HANDS_DOWN_MS = 1500; // no signing this long ends the sentence
const RECORD_MS = 3000;
const GESTURE_EMOJI = { Thumb_Up: '👍', Thumb_Down: '👎', Open_Palm: '✋', Victory: '✌️', Pointing_Up: '☝️', ILoveYou: '🤟' };

function pref(key, fallback) {
  try { return localStorage.getItem(`signbridge.${key}`) ?? fallback; } catch { return fallback; }
}
function setPref(key, value) {
  try { localStorage.setItem(`signbridge.${key}`, value); } catch { /* storage unavailable */ }
}

const state = {
  signLang: SIGN_LANGS[pref('signLang', 'asl')] ? pref('signLang', 'asl') : 'asl',
  target: pref('target', 'English'),
  mode: 'translate',
  llm: false,
  templates: null, // {source, signs} from public/data/templates-<lang>.json
  body: null,
  bodyAt: 0,
  recent: [], // prepared frames of the last few seconds (for recording)
  handsNow: 0,
  lastActiveAt: 0,
  lastUiAt: 0,
  lastResult: null,
  sentence: [],
  sentenceOpen: false,
  history: [],
  recording: null,
  customLabels: new Set(),
  libCat: 'all',
  learn: { label: null, anim: null },
  dlgAnim: null,
};

const classifier = new SignClassifier();
state.strictnessMul = Number(pref('strictnessMul', '1')) || 1; // user scale on top of the per-dataset strictness
state.baseStrictness = { words: 1.4, shapes: 1.4 };
const staticClassifier = new StaticClassifier(mirrorStatic); // letters & number handshapes
const segmenter = new Segmenter();

const tracker = new Tracker({
  stage: $('stage'), video: $('video'), image: $('image'), canvas: $('overlay'), onFrame,
});

// ---------- frame loop ----------

function handLabel(result, i) {
  return result.handedness?.[i]?.[0]?.categoryName ?? result.handednesses?.[i]?.[0]?.categoryName;
}

function topGesture(result) {
  let best = null;
  for (const cats of result.gestures ?? []) {
    const c = cats?.[0];
    if (c && c.categoryName !== 'None' && (!best || c.score > best.score)) best = { name: c.categoryName, score: c.score };
  }
  return best;
}

function onFrame(result, pose, now, aspect) {
  const b = bodyFrame(pose, aspect);
  if (b) {
    state.body = b;
    state.bodyAt = now;
  }
  const body = b ?? (now - state.bodyAt < 2000 ? state.body : null);
  const hands = (result.landmarks ?? []).map((lm, i) => ({ label: handLabel(result, i), lm }));
  const f = prepareFrame(now, hands, body, aspect);
  f.gesture = topGesture(result);
  f.hasBody = Boolean(body);
  state.handsNow = hands.length;
  state.bodySeen = Boolean(b);
  if (f.active) state.lastActiveAt = now;
  state.recent.push(f);
  while (state.recent.length && state.recent[0].t < now - 5000) state.recent.shift();

  if (state.recording) {
    if (now >= state.recording.end) finishRecording();
  } else {
    const seg = segmenter.push(f);
    if (seg) onSegment(seg);
  }

  if (now - state.lastUiAt > 150) {
    state.lastUiAt = now;
    renderStatus();
    renderLive(now);
    if (state.mode === 'translate' && state.sentenceOpen && state.sentence.length && !segmenter.inSegment &&
        now - state.lastActiveAt > HANDS_DOWN_MS && $('autoTranslate').checked) {
      translateSentence();
    }
  }
}

// Google's built-in gesture, if it dominates the segment.
function segmentGesture(frames) {
  const withHands = frames.filter((f) => f.active);
  if (withHands.length < 3) return null;
  const counts = new Map();
  for (const f of withHands) {
    if (f.gesture && BUILTIN_GESTURES[f.gesture.name] && f.gesture.score >= 0.6) {
      counts.set(f.gesture.name, (counts.get(f.gesture.name) || 0) + 1);
    }
  }
  const [name, n] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [];
  return name && n / withHands.length >= 0.6 ? { name, share: n / withHands.length } : null;
}

// Handshape of a held segment: the middle active frame.
function heldShape(frames) {
  const act = frames.filter((f) => f.active);
  return act.length ? staticFromPrepared(act[Math.floor(act.length / 2)]) : null;
}

function onSegment(seg) {
  const core = activeSegment(seg.frames, 1);
  const clip = segmentClip(core);
  if (!clip) return;
  // Sign positions are measured from the shoulders; without them, only handshapes and built-in gestures.
  const bodyShare = seg.frames.filter((f) => f.hasBody).length / seg.frames.length;
  const t0 = performance.now();
  const p = bodyShare >= 0.5 ? classifier.predict(clip) : null;
  // A held, still hand is a letter or number handshape.
  const held = seg.reason === 'hold' || segmentMotion(core) < STATIC_SPEED;
  const shape = held && staticClassifier.samples.length ? heldShape(core) : null;
  const sp = shape ? staticClassifier.predict(shape) : null;
  const ms = performance.now() - t0;
  const g = $('useBuiltin').checked ? segmentGesture(seg.frames) : null;

  const cand = decide({ word: p, shape: sp, gesture: g ? { gloss: BUILTIN_GESTURES[g.name], share: g.share } : null });
  state.lastResult = { cand, p: cand?.static ? sp : p, at: performance.now(), ms, clip, shape };

  if (state.mode === 'learn') learnAttempt(clip, cand, p, shape);
  else if (state.mode === 'translate' && cand) {
    state.sentence.push(cand);
    state.sentenceOpen = true;
    renderSentence();
  }
}

// ---------- translation + speech ----------

function targetCode(name) {
  return TARGET_LANGS.find((l) => l.name === name)?.code ?? 'en-US';
}

async function translateSentence() {
  const glosses = state.sentence.map((s) => s.gloss);
  if (!glosses.length) return;
  state.sentence = [];
  state.sentenceOpen = false;
  renderSentence();
  const target = state.target;
  $('capGloss').textContent = glosses.join(' ');
  setResult('…', 'Translating…', 'en');

  let text = null;
  let meta = '';
  let lang = targetCode(target);
  let llmProblem = null;
  if (state.llm) {
    try {
      const r = await fetch('/api/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ glosses, signLang: state.signLang, target }),
      });
      const j = await r.json();
      if (r.ok) {
        text = j.text;
        meta = `Claude (${j.model})`;
      } else {
        llmProblem = j.error || `HTTP ${r.status}`;
      }
    } catch {
      llmProblem = 'server unreachable';
    }
  }
  if (!text) {
    const o = offlineTranslate(glosses, target);
    text = o.text;
    if (!o.exact) lang = 'en-US';
    meta = o.exact
      ? 'Word-by-word, no grammar (add an API key for fluent sentences)'
      : `Word-by-word in English: ${target} needs the LLM`;
    if (llmProblem) meta += ` · LLM failed: ${llmProblem}`;
  }
  setResult(text, meta, lang);
  $('capText').textContent = text;
  $('capText').lang = lang;
  state.history.unshift({ time: new Date(), glosses, text, lang });
  renderHistory();
  if ($('speakOut').checked) {
    const warn = speak(text, lang);
    if (warn) $('resultMeta').textContent = `${meta} · ${warn}`;
  }
}

function speak(text, code) {
  if (!('speechSynthesis' in window)) return 'speech not supported in this browser';
  const voices = speechSynthesis.getVoices();
  const base = code.split('-')[0];
  const voice = voices.find((v) => v.lang === code) || voices.find((v) => v.lang?.toLowerCase().startsWith(base));
  const u = new SpeechSynthesisUtterance(text);
  u.lang = code;
  if (voice) u.voice = voice;
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
  if (!voice && voices.length) return `no ${code} voice installed on this device`;
  return null;
}

function setResult(text, meta, lang) {
  $('resultText').textContent = text;
  $('resultText').lang = lang;
  $('resultMeta').textContent = meta;
}

// ---------- rendering: workspace ----------

function renderStatus() {
  const tracking = tracker.el && tracker.recognizer;
  const parts = [
    `<span class="dot ${tracking ? 'on' : ''}"></span>${tracking
      ? `Tracking (${tracker.delegate}) · ${Math.round(tracker.fps)} fps · ${state.handsNow} hand${state.handsNow === 1 ? '' : 's'} · ${state.bodySeen ? 'body ✓' : 'body not in view'}`
      : 'No video source'}`,
    `Translation: ${state.llm ? 'Claude' : 'word-by-word'}`,
  ];
  $('status').innerHTML = parts.join(' &nbsp;·&nbsp; ');
}

function renderLive(now) {
  const el = $('liveSign');
  const r = state.lastResult;
  if (segmenter.inSegment && !state.recording) {
    el.hidden = false;
    el.innerHTML = '<small>● signing…</small>';
  } else if (r && performance.now() - r.at < 2500) {
    el.hidden = false;
    if (r.cand) {
      const alts = r.cand.builtin ? ' · built-in' : (r.p?.ranking.slice(1, 3).map((x) => x.label).join(', ') ? ` · also ${r.p.ranking.slice(1, 3).map((x) => x.label).join(', ')}` : '');
      el.innerHTML = `${r.cand.gloss} <small>${Math.round(r.cand.conf * 100)}%${alts}</small>`;
    } else {
      el.innerHTML = `<small>${r.p ? `not recognized (closest: ${r.p.label})` : 'not recognized: keep your shoulders in view'}</small>`;
    }
  } else {
    el.hidden = true;
  }
}

function renderSentence() {
  const box = $('sentence');
  if (!state.sentence.length) {
    box.innerHTML = '<span class="placeholder">Signs you make appear here</span>';
    return;
  }
  box.innerHTML = '';
  for (const s of state.sentence) {
    const chip = document.createElement('span');
    chip.className = `chip${s.builtin ? ' builtin' : ''}`;
    chip.textContent = s.gloss;
    if (s.builtin) chip.title = 'Built-in gesture';
    box.append(chip);
  }
  $('capGloss').textContent = state.sentence.map((s) => s.gloss).join(' ');
}

function renderHistory() {
  const ol = $('history');
  ol.innerHTML = '';
  for (const h of state.history) {
    const li = document.createElement('li');
    const text = document.createElement('span');
    text.className = 'h-text';
    text.lang = h.lang;
    text.textContent = h.text;
    const meta = document.createElement('span');
    meta.className = 'h-meta';
    meta.textContent = `${h.time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${h.glosses.join(' ')}`;
    const btn = document.createElement('button');
    btn.className = 'small';
    btn.textContent = 'Speak';
    btn.setAttribute('aria-label', `Speak: ${h.text}`);
    btn.onclick = () => speak(h.text, h.lang);
    li.append(text, meta, btn);
    ol.append(li);
  }
}

function readySigns() {
  return [...new Set([...classifier.counts().keys(), ...staticClassifier.counts().keys()])].filter((l) => !l.startsWith('_'));
}

const datasetNames = (meta, keys) => [...new Set((keys ?? []).map((k) => meta?.sources?.[k]?.name ?? k))].join(', ');

function renderReadyNote() {
  const lang = SIGN_LANGS[state.signLang];
  const words = classifier.counts({ builtin: true }).size;
  const shapes = staticClassifier.counts().size;
  const mine = [...classifier.counts({ builtin: false }).keys()].filter((l) => !l.startsWith('_'));
  const parts = [];
  if (words) parts.push(`<b>${words} ${lang.short} signs</b>`);
  if (shapes) parts.push(`<b>${shapes} letters &amp; numbers</b>`);
  if (mine.length) parts.push(`${mine.length} from your recordings`);
  parts.push('6 built-in gestures');
  $('readyNote').innerHTML = `${parts.join(' + ')} work out of the box. See them in <b>Library</b>.`;
}

// ---------- Library ----------

function signStatus(gloss) {
  const nb = classifier.counts({ builtin: true }).get(gloss) || 0;
  const ns = staticClassifier.counts().get(gloss) || 0;
  const nm = classifier.counts({ builtin: false }).get(gloss) || 0;
  if (nb) {
    const info = state.templates.signs[gloss] ?? {};
    const beta = info.quality === 'beta';
    return {
      kind: beta ? 'beta' : 'ready', text: beta ? 'Beta' : 'Recognized', motion: true,
      detail: `${info.videos ?? nb} dataset recordings${info.signers ? ` by ${info.signers} signers` : ''}${beta ? '; lower accuracy, may be misread' : ''}`,
      source: datasetNames(state.templates, info.sources),
    };
  }
  if (ns) {
    const info = state.statics.signs[gloss] ?? {};
    return {
      kind: 'ready', text: 'Recognized', handshape: true,
      detail: `handshape, ${info.samples ?? ns} dataset samples`,
      source: datasetNames(state.statics, info.sources),
    };
  }
  if (nm) return { kind: 'mine', text: 'Your recording', detail: `${nm} recording${nm === 1 ? '' : 's'} of yours` };
  return { kind: 'none', text: 'No open data yet', detail: 'No openly licensed recordings found for this sign; you can record it in Teach' };
}

function libraryCategories() {
  const lang = state.signLang;
  const cats = CATEGORIES.map((c) => ({ id: c.id, name: c.name, note: c.note, items: c[lang] }));
  const known = new Set(cats.flatMap((c) => c.items));
  const custom = readySigns().filter((l) => !known.has(l)).sort();
  if (custom.length) cats.push({ id: 'custom', name: 'Everyday words', items: custom });
  return cats;
}

function renderLibrary() {
  const lang = SIGN_LANGS[state.signLang];
  $('libTitle').textContent = `${lang.name} (${lang.short})`;
  const cats = libraryCategories();
  const total = cats.reduce((n, c) => n + c.items.length, 0);
  const ready = cats.flatMap((c) => c.items).filter((g) => signStatus(g).kind !== 'none').length;
  $('libSummary').textContent = `${ready} of ${total} signs can be recognized now. Click a sign to see it, practice it, or record it.`;

  const nav = $('libCats');
  nav.innerHTML = '';
  for (const c of [{ id: 'all', name: 'All' }, ...cats]) {
    const b = document.createElement('button');
    b.className = 'small';
    b.textContent = c.name;
    b.setAttribute('aria-pressed', String(state.libCat === c.id));
    b.onclick = () => { state.libCat = c.id; renderLibrary(); };
    nav.append(b);
  }

  const grid = $('libGrid');
  grid.innerHTML = '';
  for (const c of cats) {
    if (state.libCat !== 'all' && state.libCat !== c.id) continue;
    const sec = document.createElement('section');
    sec.className = 'lib-section';
    sec.innerHTML = `<h2>${c.name}</h2>${c.note ? `<p class="meta">${c.note}</p>` : ''}`;
    const cards = document.createElement('div');
    cards.className = 'cards';
    for (const gloss of c.items) {
      const st = signStatus(gloss);
      const card = document.createElement('button');
      card.className = 'card';
      card.type = 'button';
      const img = letterImage(state.signLang, gloss);
      const [en, hi] = meaning(gloss);
      card.innerHTML = `${img ? `<img src="${img}" alt="">` : ''}<span class="gloss"></span><span class="mean"></span><span class="badge ${st.kind}">${st.text}</span>`;
      card.querySelector('.gloss').textContent = gloss;
      card.querySelector('.mean').textContent = hi ? `${en} · ${hi}` : en;
      card.onclick = () => openSign(gloss);
      cards.append(card);
    }
    sec.append(cards);
    grid.append(sec);
  }

  const all = { ...(state.templates?.sources ?? {}), ...(state.statics?.sources ?? {}) };
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const items = Object.values(all).filter((s) => s.url).map((s) => `<li><a class="ref" href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)}</a>${s.by ? `, ${esc(s.by)}` : ''} (${esc(s.license)})</li>`);
  if (state.signLang === 'asl') items.push('<li>Alphabet drawings: wpclipart.com, public domain, via Wikimedia Commons</li>');
  items.push('<li>Hand and body tracking: Google MediaPipe (Apache-2.0)</li>');
  $('libCredits').innerHTML = `Data sources (only landmarks derived from them are bundled):<ul>${items.join('')}</ul>`;
}

function templateClip(gloss) {
  return classifier.samples.find((s) => s.label === gloss && s.builtin)?.clip
    ?? classifier.samples.find((s) => s.label === gloss)?.clip;
}

function staticTemplate(gloss) {
  return staticClassifier.samples.find((s) => s.label === gloss)?.f;
}

// Draws a static handshape template (hands only); mirror=true shows it as in a selfie view.
function drawStatic(canvas, f, mirror = true) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  const hands = staticToHands(mirror ? mirrorStatic(f) : f, W / H);
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const pts of hands) for (const p of pts) {
    x0 = Math.min(x0, p.x * W); x1 = Math.max(x1, p.x * W); y0 = Math.min(y0, p.y * H); y1 = Math.max(y1, p.y * H);
  }
  const s = Math.min((W * 0.8) / Math.max(x1 - x0, 1), (H * 0.8) / Math.max(y1 - y0, 1), 4);
  const fit = hands.map((pts) => pts.map((p) => ({
    x: (W / 2 + (p.x * W - (x0 + x1) / 2) * s) / W,
    y: (H / 2 + (p.y * H - (y0 + y1) / 2) * s) / H,
  })));
  drawHands(ctx, fit, W, H, { line: 4, dot: 4 });
  return () => {};
}

// Animates a stored clip on a canvas; returns a stop function.
function animateClip(canvas, clip, mirror = false) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  const frames = Array.from({ length: T }, (_, i) => frameToHands(clip, i, W / H));
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const hands of frames) for (const pts of hands) for (const p of pts) {
    x0 = Math.min(x0, p.x * W); x1 = Math.max(x1, p.x * W);
    y0 = Math.min(y0, p.y * H); y1 = Math.max(y1, p.y * H);
  }
  // include the shoulder line so the position relative to the body is visible
  const sy = 0.3 * H;
  const sx0 = 0.5 * W - (0.15 * H);
  const sx1 = 0.5 * W + (0.15 * H);
  x0 = Math.min(x0, sx0); x1 = Math.max(x1, sx1); y0 = Math.min(y0, sy - 0.9 * (sx1 - sx0)); y1 = Math.max(y1, sy);
  const s = Math.min((W * 0.86) / Math.max(x1 - x0, 1), (H * 0.86) / Math.max(y1 - y0, 1), 3);
  const map = (x, y) => {
    let px = W / 2 + (x - (x0 + x1) / 2) * s;
    if (mirror) px = W - px;
    return [px, H / 2 + (y - (y0 + y1) / 2) * s];
  };
  let k = 0;
  let last = 0;
  let raf = 0;
  const draw = (t) => {
    raf = requestAnimationFrame(draw);
    if (t - last < 90) return;
    last = t;
    ctx.clearRect(0, 0, W, H);
    // body guide: head + shoulders
    const [ax, ay] = map(sx0, sy);
    const [bx, by] = map(sx1, sy);
    ctx.strokeStyle = 'rgba(154,163,178,.5)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc((ax + bx) / 2, ay - Math.abs(bx - ax) * 0.55, Math.abs(bx - ax) * 0.28, 0, Math.PI * 2);
    ctx.stroke();
    const hands = frames[Math.min(k, T - 1)].map((pts) => pts.map((p) => {
      const [px, py] = map(p.x * W, p.y * H);
      return { x: px / W, y: py / H };
    }));
    drawHands(ctx, hands, W, H, { line: 3, dot: 3 });
    k = (k + 1) % (T + 6);
  };
  raf = requestAnimationFrame(draw);
  return () => cancelAnimationFrame(raf);
}

function openSign(gloss) {
  const dlg = $('signDialog');
  state.dlgAnim?.();
  state.dlgAnim = null;
  const st = signStatus(gloss);
  const [en, hi] = meaning(gloss);
  $('dlgTitle').textContent = gloss;
  $('dlgMeaning').textContent = hi ? `${en} · ${hi}` : en;
  $('dlgStatus').textContent = `${st.text}: ${st.detail}.`;
  const img = letterImage(state.signLang, gloss);
  const clip = st.motion ? templateClip(gloss) : null;
  const shape = !clip && st.handshape ? staticTemplate(gloss) : null;
  $('dlgImg').hidden = !img;
  if (img) $('dlgImg').src = img;
  $('dlgCanvas').hidden = !(clip || shape);
  if (clip) state.dlgAnim = animateClip($('dlgCanvas'), clip, true);
  else if (shape) state.dlgAnim = drawStatic($('dlgCanvas'), shape, true);
  $('dlgNoMedia').hidden = Boolean(img || clip || shape);
  $('dlgSource').textContent = (st.kind === 'ready' || st.kind === 'beta')
    ? `${clip ? 'Animation' : 'Handshape'}: skeleton from one recording in ${st.source}, mirrored like a selfie view.${img ? ' Drawing: public domain (wpclipart.com).' : ''}`
    : (img ? 'Drawing: public domain (wpclipart.com).' : '');
  $('dlgPractice').disabled = st.kind === 'none';
  $('dlgPractice').onclick = () => { dlg.close(); setMode('learn'); selectLearn(gloss); };
  $('dlgRecord').onclick = () => { dlg.close(); setMode('teach'); selectTeach(gloss); };
  $('dlgVideos').href = referenceVideoUrl(state.signLang, gloss);
  $('dlgDict').hidden = state.signLang !== 'isl';
  $('dlgDict').href = ISL_DICTIONARY_URL;
  dlg.showModal();
}

// ---------- Teach ----------

function renderTeach() {
  document.querySelectorAll('.langName').forEach((el) => { el.textContent = SIGN_LANGS[state.signLang].short; });
  const mineCounts = classifier.counts({ builtin: false });
  const sel = $('teachSign');
  const prev = sel.value;
  sel.innerHTML = '';
  const group = (label, items) => {
    if (!items.length) return;
    const g = document.createElement('optgroup');
    g.label = label;
    for (const item of items) {
      const st = signStatus(item);
      const n = mineCounts.get(item);
      g.append(new Option(`${item === REST_LABEL ? 'REST (hands idle in front of you)' : item}${(st.kind === 'ready' || st.kind === 'beta') ? ' ✓' : ''}${n ? ` (${n} yours)` : ''}`, item));
    }
    sel.append(g);
  };
  const cats = libraryCategories().filter((c) => c.id !== 'custom');
  const known = new Set(cats.flatMap((c) => c.items));
  group('Your signs', [...new Set([...state.customLabels, ...mineCounts.keys()])].filter((l) => !known.has(l) && l !== REST_LABEL).sort());
  for (const c of cats) group(c.name, c.items);
  group('Other', [REST_LABEL]);
  sel.value = prev && [...sel.options].some((o) => o.value === prev) ? prev : sel.options[0]?.value;
  updateTeachRef();

  const tbody = $('trainedList');
  tbody.innerHTML = '';
  if (!mineCounts.size) tbody.innerHTML = '<tr><td class="empty" colspan="3">No recordings of yours for this language yet.</td></tr>';
  for (const [label, n] of [...mineCounts].sort((a, b) => a[0].localeCompare(b[0]))) {
    const tr = document.createElement('tr');
    const name = document.createElement('td');
    name.textContent = label === REST_LABEL ? 'REST' : label;
    const count = document.createElement('td');
    count.textContent = `${n} sample${n === 1 ? '' : 's'}`;
    const actions = document.createElement('td');
    const minus = document.createElement('button');
    minus.className = 'small';
    minus.textContent = '−1';
    minus.title = 'Remove the last sample';
    minus.onclick = () => { classifier.removeLastOf(label); datasetChanged(); };
    const del = document.createElement('button');
    del.className = 'small';
    del.textContent = 'Delete';
    del.onclick = () => {
      if (confirm(`Delete your ${n} samples of ${label}?`)) { classifier.removeLabel(label); datasetChanged(); }
    };
    actions.append(minus, ' ', del);
    tr.append(name, count, actions);
    tbody.append(tr);
  }
  renderThreshold();
}

function selectTeach(gloss) {
  if (![...$('teachSign').options].some((o) => o.value === gloss)) {
    state.customLabels.add(gloss);
    renderTeach();
  }
  $('teachSign').value = gloss;
  updateTeachRef();
}

function updateTeachRef() {
  const label = $('teachSign').value;
  const a = $('teachRef');
  a.hidden = !label || label === REST_LABEL;
  if (label) a.href = referenceVideoUrl(state.signLang, label);
  a.textContent = `How to sign ${label} in ${SIGN_LANGS[state.signLang].short} (video search) ↗`;
}

function renderThreshold() {
  $('thrLabel').textContent = `×${state.strictnessMul.toFixed(1)} (lower = fewer wrong words, more "not recognized")`;
}

function applyStrictness() {
  classifier.strictness = state.baseStrictness.words * state.strictnessMul;
  staticClassifier.strictness = state.baseStrictness.shapes * state.strictnessMul;
  renderThreshold();
}

// ---------- datasets ----------

let saveTimer = null;
function datasetChanged() {
  renderAllLists();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveDataset, 400);
}

function renderAllLists() {
  renderTeach();
  renderReadyNote();
  renderLearnOptions();
  if (state.mode === 'library') renderLibrary();
}

async function saveDataset() {
  const lang = state.signLang;
  try {
    const r = await fetch(`/api/dataset/${lang}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        version: FEATURE_VERSION, T, D,
        samples: classifier.userSamples().map((s) => ({ label: s.label, clip: packClip(s.clip) })),
      }),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
  } catch (err) {
    $('recStatus').textContent = `Couldn't save to the server (${err.message}). Use Export JSON to keep your samples.`;
  }
}

const compatible = (j) => j && j.version === FEATURE_VERSION && j.T === T && j.D === D && Array.isArray(j.samples);

async function loadDataset() {
  clearTimeout(saveTimer);
  const lang = state.signLang;
  const getJson = (url) => fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const [tpl, stat, user] = await Promise.all([
    getJson(`/data/templates-${lang}.json`),
    getJson(`/data/static-${lang}.json`),
    getJson(`/api/dataset/${lang}`),
  ]);
  if (lang !== state.signLang) return; // switched meanwhile
  const builtin = compatible(tpl) ? tpl.samples.map((s) => ({ label: s.label, clip: s.clip64 ? decodeClip(s.clip64) : Float32Array.from(s.clip), builtin: true })) : [];
  const mine = compatible(user) ? user.samples.map((s) => ({ label: s.label, clip: Float32Array.from(s.clip) })) : [];
  state.templates = compatible(tpl) ? { sources: tpl.sources, signs: tpl.signs } : { sources: {}, signs: {} };
  classifier.setSamples([...builtin, ...mine], builtin.length ? tpl.baseDistance : null);
  const statOk = stat && stat.version === FEATURE_VERSION && stat.SD === SD && Array.isArray(stat.samples);
  state.statics = statOk ? { sources: stat.sources, signs: stat.signs } : { sources: {}, signs: {} };
  staticClassifier.setSamples(statOk ? stat.samples.map((s) => ({ label: s.label, f: Float32Array.from(s.f) })) : [], statOk ? stat.baseDistance : null);
  // each template file carries the strictness its eval chose; the slider scales both
  state.baseStrictness = { words: (compatible(tpl) && tpl.strictness) || 1.4, shapes: (statOk && stat.strictness) || 1.4 };
  applyStrictness();
  state.customLabels = new Set();
  renderAllLists();
}

// ---------- recording (Teach) ----------

function showCountdown(text, recording = false) {
  const el = $('countdown');
  el.hidden = text == null;
  el.textContent = text ?? '';
  el.classList.toggle('recording', recording);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function recordSample(label, countdownSec) {
  for (let s = countdownSec; s > 0; s--) {
    showCountdown(String(s));
    await sleep(1000);
  }
  showCountdown(`Sign ${label === REST_LABEL ? 'REST' : label} now`, true);
  return new Promise((resolve) => {
    const start = performance.now();
    state.recording = { label, start, end: start + RECORD_MS, resolve };
  });
}

function finishRecording() {
  const rec = state.recording;
  state.recording = null;
  segmenter.reset();
  showCountdown(null);
  const frames = state.recent.filter((f) => f.t >= rec.start && f.t <= rec.end);
  if (frames.filter((f) => f.hasBody).length < frames.length / 2) {
    return rec.resolve({ ok: false, why: 'your shoulders were not in view (sit a bit farther from the camera)' });
  }
  const clip = segmentClip(activeSegment(mainSegment(frames) ?? [], 1));
  if (!clip) return rec.resolve({ ok: false, why: 'no signing seen (raise your hands above your waist, keep shoulders in view)' });
  classifier.add(rec.label, clip);
  if (!classifier.counts({ builtin: true }).size) classifier.calibrate();
  datasetChanged();
  rec.resolve({ ok: true });
}

async function recordMany(n) {
  const label = $('teachSign').value;
  if (!label) return;
  if (!tracker.el) {
    $('recStatus').textContent = 'Choose a video source first.';
    return;
  }
  const buttons = [$('rec1'), $('rec5')];
  buttons.forEach((b) => { b.disabled = true; });
  let ok = 0;
  for (let i = 0; i < n; i++) {
    $('recStatus').textContent = `Sample ${i + 1} of ${n} for ${label}…`;
    const r = await recordSample(label, i === 0 ? 3 : 2);
    if (r.ok) ok++;
    else $('recStatus').textContent = `Sample ${i + 1} skipped: ${r.why}.`;
  }
  $('recStatus').textContent = `Saved ${ok} of ${n} sample${n === 1 ? '' : 's'} for ${label === REST_LABEL ? 'REST' : label}.`;
  buttons.forEach((b) => { b.disabled = false; });
}

// ---------- Learn ----------

function renderLearnOptions() {
  const sel = $('learnSign');
  const prev = state.learn.label ? `sign:${state.learn.label}` : sel.value;
  sel.innerHTML = '';
  const ready = new Set(readySigns());
  for (const c of libraryCategories()) {
    const items = c.items.filter((g) => ready.has(g));
    if (!items.length) continue;
    const g = document.createElement('optgroup');
    g.label = c.name;
    for (const it of items) g.append(new Option(it, `sign:${it}`));
    sel.append(g);
  }
  const b = document.createElement('optgroup');
  b.label = 'Built-in gestures';
  for (const [name, gloss] of Object.entries(BUILTIN_GESTURES)) b.append(new Option(`${GESTURE_EMOJI[name]} ${gloss}`, `builtin:${name}`));
  sel.append(b);
  sel.value = [...sel.options].some((o) => o.value === prev) ? prev : sel.options[0].value;
  if (state.mode === 'learn') startLearn();
}

function selectLearn(gloss) {
  state.learn.label = gloss;
  renderLearnOptions();
  startLearn();
}

function startLearn() {
  state.learn.anim?.();
  state.learn.anim = null;
  const [kind, name] = $('learnSign').value.split(':');
  state.learn.kind = kind;
  state.learn.label = kind === 'sign' ? name : null;
  state.learn.gesture = kind === 'builtin' ? name : null;
  const gloss = kind === 'builtin' ? BUILTIN_GESTURES[name] : name;
  $('learnRef').href = referenceVideoUrl(state.signLang, gloss);
  $('matchBar').style.width = '0%';
  $('matchPct').textContent = '–';
  $('learnMsg').textContent = 'Do the sign, then lower your hands. Your attempt is scored against the reference recordings.';
  $('learnMsg').className = 'meta';
  const canvas = $('refCanvas');
  const ctx = canvas.getContext('2d');
  const img = kind === 'sign' ? letterImage(state.signLang, name) : null;
  $('refImg').hidden = !img;
  if (img) $('refImg').src = img;
  if (kind === 'builtin') {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.font = '96px system-ui, "Apple Color Emoji", "Segoe UI Emoji"';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(GESTURE_EMOJI[name], canvas.width / 2, canvas.height / 2);
    $('refNote').textContent = `Built-in gesture "${name.replace('_', ' ')}", recognized by Google's model with no training.`;
    return;
  }
  const st = signStatus(name);
  state.learn.handshape = Boolean(st.handshape);
  const clip = st.handshape ? null : templateClip(name);
  $('refNote').textContent = (st.kind === 'ready' || st.kind === 'beta')
    ? `Reference: one recording from ${st.source}, mirrored like a selfie view. Scored against ${st.detail}.${st.handshape ? ' Hold the handshape still for a moment.' : ''}`
    : 'Reference: your own recording.';
  if (clip) state.learn.anim = animateClip(canvas, clip, true);
  else if (st.handshape) state.learn.anim = drawStatic(canvas, staticTemplate(name), true);
}

function learnAttempt(clip, cand, p, shape) {
  let score = 0;
  let msg;
  if (state.learn.kind === 'builtin') {
    const hit = cand?.builtin && cand.gloss === BUILTIN_GESTURES[state.learn.gesture];
    score = hit ? cand.conf : 0;
    msg = hit ? '✓ Recognized.' : `Not quite${cand ? ` (looked like ${cand.gloss})` : ''}. Try again.`;
  } else if (state.learn.handshape) {
    const label = state.learn.label;
    if (!shape) {
      score = 0;
      msg = `Hold the ${label} handshape still for about a second.`;
    } else {
      const sp = staticClassifier.predict(shape);
      score = staticClassifier.similarity(shape, label);
      const top = sp?.ranking[0]?.label;
      const hit = top === label && sp.match;
      msg = hit ? `✓ Recognized as ${label}.` : `Not recognized as ${label}${top ? ` (closest: ${top})` : ''}. Compare with the reference and try again.`;
      score = hit ? 0.7 + 0.3 * score : Math.min(score, 0.6);
    }
  } else {
    const label = state.learn.label;
    score = classifier.similarity(clip, label);
    const top = p?.ranking[0]?.label;
    const hit = top === label && p.match;
    msg = hit ? `✓ Recognized as ${label}.` : `Not recognized as ${label}${top ? ` (closest: ${top})` : ''}. Watch the reference and try again.`;
    score = hit ? 0.7 + 0.3 * score : Math.min(score, 0.6);
  }
  const pct = Math.round(score * 100);
  $('matchBar').style.width = `${pct}%`;
  $('matchPct').textContent = `${pct}%`;
  $('learnMsg').textContent = msg;
  $('learnMsg').className = msg.startsWith('✓') ? 'success' : 'meta';
}

// ---------- sources ----------

async function setSource(value) {
  state.recent = [];
  segmenter.reset();
  $('stageMsg').hidden = false;
  $('stageMsg').textContent = 'Starting video…';
  try {
    if (value === 'camera') await tracker.useCamera();
    else if (value.startsWith('img:')) await tracker.useImage(`/test-assets/${value.slice(4)}`);
    else if (value.startsWith('video:')) await tracker.useVideoUrl(value.slice(6)); // dev/testing: ?src=video:/test/x.mp4
    else if (value === 'file') {
      $('fileInput').click();
      $('stageMsg').textContent = 'Choose a video file of someone signing.';
      return;
    }
    $('stageMsg').hidden = true;
  } catch (err) {
    console.warn(err);
    $('stageMsg').textContent = value === 'camera'
      ? `Camera unavailable (${err.name || err.message}). Allow camera access, or pick a video file or test image below.`
      : `Couldn't load that source (${err.message}).`;
  }
}

// ---------- wiring ----------

function setMode(mode) {
  state.mode = mode;
  document.querySelectorAll('.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === mode)));
  $('libraryView').hidden = mode !== 'library';
  $('workspace').hidden = mode === 'library';
  document.querySelectorAll('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== mode; });
  if (mode === 'library') renderLibrary();
  if (mode === 'learn') startLearn();
  else { state.learn.anim?.(); state.learn.anim = null; }
}

function wire() {
  const signSel = $('signLang');
  signSel.value = state.signLang;
  signSel.onchange = () => {
    state.signLang = signSel.value;
    setPref('signLang', state.signLang);
    state.sentence = [];
    state.learn.label = null;
    renderSentence();
    loadDataset();
  };

  const targetSel = $('targetLang');
  for (const l of TARGET_LANGS) targetSel.append(new Option(l.name, l.name));
  if (!TARGET_LANGS.some((l) => l.name === state.target)) state.target = 'English';
  targetSel.value = state.target;
  targetSel.onchange = () => { state.target = targetSel.value; setPref('target', state.target); };

  document.querySelectorAll('.tabs button').forEach((b) => { b.onclick = () => setMode(b.dataset.mode); });
  $('signDialog').addEventListener('close', () => { state.dlgAnim?.(); state.dlgAnim = null; });

  $('captionBtn').onclick = () => {
    if (state.mode === 'library') setMode('translate');
    const on = document.body.classList.toggle('caption-mode');
    $('captionBtn').textContent = on ? 'Exit caption mode' : 'Caption mode';
  };
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.body.classList.contains('caption-mode')) $('captionBtn').click();
  });

  $('translateBtn').onclick = translateSentence;
  $('undoBtn').onclick = () => { state.sentence.pop(); renderSentence(); };
  $('clearBtn').onclick = () => { state.sentence = []; renderSentence(); $('capGloss').textContent = ''; };
  $('copyBtn').onclick = async () => {
    const txt = [...state.history].reverse()
      .map((h) => `[${h.time.toLocaleTimeString()}] ${h.text}   (${h.glosses.join(' ')})`).join('\n');
    try {
      await navigator.clipboard.writeText(txt);
      $('copyBtn').textContent = 'Copied';
    } catch {
      $('copyBtn').textContent = 'Copy failed';
    }
    setTimeout(() => { $('copyBtn').textContent = 'Copy'; }, 1500);
  };

  $('teachSign').onchange = updateTeachRef;
  $('addCustom').onclick = () => {
    const label = $('customSign').value.trim().toUpperCase().replace(/\s+/g, '-');
    if (!/^[A-Z0-9][A-Z0-9-]{0,29}$/.test(label)) {
      $('recStatus').textContent = 'Use letters, digits and hyphens, e.g. JOB-INTERVIEW.';
      return;
    }
    $('customSign').value = '';
    selectTeach(label);
  };
  $('customSign').onkeydown = (e) => { if (e.key === 'Enter') $('addCustom').click(); };
  $('rec1').onclick = () => recordMany(1);
  $('rec5').onclick = () => recordMany(5);
  $('strictness').value = String(state.strictnessMul);
  $('strictness').oninput = (e) => {
    state.strictnessMul = Number(e.target.value);
    setPref('strictnessMul', e.target.value);
    applyStrictness();
  };
  $('exportBtn').onclick = () => {
    const data = {
      signLang: state.signLang, version: FEATURE_VERSION, T, D,
      samples: classifier.userSamples().map((s) => ({ label: s.label, clip: packClip(s.clip) })),
    };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    a.download = `signbridge-${state.signLang}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  $('importInput').onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const j = JSON.parse(await file.text());
      if (!compatible(j)) throw new Error('not a SignBridge v2 dataset');
      if (j.signLang && j.signLang !== state.signLang &&
          !confirm(`This file is for ${j.signLang.toUpperCase()}, but ${state.signLang.toUpperCase()} is selected. Import anyway?`)) return;
      for (const s of j.samples) classifier.add(s.label, Float32Array.from(s.clip));
      datasetChanged();
      $('recStatus').textContent = `Imported ${j.samples.length} samples.`;
    } catch (err) {
      $('recStatus').textContent = `Import failed: ${err.message}`;
    }
  };

  $('learnSign').onchange = () => { state.learn.label = null; startLearn(); };
  $('nextSign').onclick = () => {
    const sel = $('learnSign');
    sel.selectedIndex = (sel.selectedIndex + 1) % sel.options.length;
    startLearn();
  };

  $('source').onchange = (e) => setSource(e.target.value);
  $('fileInput').onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      await tracker.useVideoFile(file);
      state.recent = [];
      segmenter.reset();
      $('stageMsg').hidden = true;
    } catch (err) {
      $('stageMsg').textContent = `Couldn't play that video (${err.message}).`;
    }
  };
  window.speechSynthesis?.getVoices(); // starts loading the voice list
}

async function main() {
  wire();
  renderSentence();
  fetch('/api/status').then((r) => r.json()).then((s) => { state.llm = s.llm; renderStatus(); }).catch(() => {});
  await loadDataset();
  const params = new URLSearchParams(location.search);
  if (params.get('mode')) setMode(params.get('mode'));
  try {
    await tracker.init();
  } catch (err) {
    console.error(err);
    $('stageMsg').textContent = `Tracking failed to load: ${err.message}`;
    return;
  }
  const src = params.get('src') || 'camera';
  if (src.startsWith('video:/test/')) {
    await setSource(src);
  } else {
    $('source').value = [...$('source').options].some((o) => o.value === src) ? src : 'camera';
    await setSource($('source').value);
  }
  renderStatus();
}

// Testing aid: plays a video file through the full live pipeline frame by frame at a
// fixed rate (independent of tab throttling or CPU load), then a second of "no hands"
// so the sentence ends. Usage in the console: await signbridge.replay('/test/x.mp4')
async function replay(url, fps = 15) {
  // a photo is treated as a hand held still for 2 seconds
  const isImage = /\.(jpe?g|png|webp)$/i.test(url);
  let v;
  if (isImage) {
    v = await createImageBitmap(await (await fetch(url)).blob()); // decodes even in a background tab
  } else {
    v = document.createElement('video');
    v.muted = true;
    v.src = url;
    await new Promise((r, j) => { v.onloadeddata = r; v.onerror = () => j(new Error('video failed to load')); });
  }
  const paused = tracker.el;
  tracker.el = null; // pause the live loop
  const aspect = isImage ? v.width / v.height : v.videoWidth / v.videoHeight;
  const duration = isImage ? 2 : v.duration;
  let ts = Math.max(performance.now(), tracker.lastTs) + 1000;
  const step = 1000 / fps;
  for (let t = 0; t < duration; t += 1 / fps) {
    if (!isImage) {
      v.currentTime = t;
      await new Promise((r) => { v.onseeked = r; });
    }
    ts += step;
    const result = tracker.recognizer.recognizeForVideo(v, ts);
    const pr = tracker.pose.detectForVideo(v, ts);
    const pl = pr.landmarks?.[0];
    const pose = pl ? [0, 11, 12, 13, 14, 15, 16, 23, 24].map((k) => ({ ...pl[k], visibility: pl[k].visibility ?? 1 })) : null;
    onFrame(result, pose, ts, aspect);
  }
  for (let i = 0; i < fps * 2; i++) {
    ts += step;
    onFrame({ landmarks: [], gestures: [] }, null, ts, aspect);
  }
  tracker.lastTs = ts;
  tracker.el = paused;
  return { sentence: state.sentence.map((s) => s.gloss), last: state.lastResult?.p?.ranking.slice(0, 3), history: state.history.slice(0, 3).map((h) => `${h.glosses.join(' ')} => ${h.text}`) };
}

window.signbridge = { state, classifier, tracker, segmenter, replay }; // for debugging in the console
main();
