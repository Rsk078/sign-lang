// Builds recognition templates from extracted dataset landmarks, and measures accuracy.
//
//   node tools/templates.mjs eval  isl   # held-out accuracy (signs + handshapes)
//   node tools/templates.mjs build isl   # writes public/data/templates-isl.json and static-isl.json
//
// Uses the exact feature + classifier code the browser runs (public/js/*.js).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  T, D, SD, FEATURE_VERSION, bodyFrame, prepareFrame, activeSegment, segmentClip, mainSegment, staticFeature, mirrorStatic,
  segmentMotion, staticFromPrepared, STATIC_SPEED,
} from '../public/js/features.js';
import { SignClassifier, StaticClassifier, encodeClip, accepts, decide } from '../public/js/classifier.js';

// Default "no match" strictness per recognizer, chosen from the eval tables (README > Accuracy).
const STRICTNESS = { words: { isl: 1.0, asl: 1.0 }, shapes: 1.0 };
const STATIC_BASE_FLOOR = 0.6;
const PHRASES = 'Common phrases in ISL, Mendeley (CC BY 4.0)';
// Dataset labels that are one sign in the language (ASL FOOD is EAT, sometimes doubled: Lifeprint, Signing Savvy).
const LABEL_ALIAS = { asl: { EAT: 'EAT-FOOD', FOOD: 'EAT-FOOD' }, isl: {} };
// Downloaded labels left out of the templates (too often confused with other signs; see README > Accuracy).
const EXCLUDE = { asl: [], isl: [] };

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const [mode, lang, ...rest] = process.argv.slice(2);
const capArg = rest.find((a) => a.startsWith('--cap='));
// templates per sign: more is clearly better for ASL (PopSign: 60 videos ≈ 72% vs 16 ≈ 57% top-1 on held-out signers)
const CAP = capArg ? Number(capArg.slice(6)) : (lang === 'asl' ? 64 : 24);
const STATIC_CAP = 40;
if (!['eval', 'build'].includes(mode) || !['isl', 'asl'].includes(lang)) {
  console.error('usage: node tools/templates.mjs eval|build isl|asl [--cap=24]');
  process.exit(1);
}

// Attribution for every dataset that can appear in the raw files' "source" field.
const SOURCES = {
  'INCLUDE (CC BY 4.0)': {
    name: 'INCLUDE: A Large Scale Dataset for Indian Sign Language Recognition',
    by: 'Sridhar, Ganesan, Kumar, Khapra (AI4Bharat / IIT Madras), ACM MM 2020',
    url: 'https://zenodo.org/records/4010759', license: 'CC BY 4.0',
  },
  'Common phrases in ISL, Mendeley (CC BY 4.0)': {
    name: 'Dataset of Common phrases in Indian Sign Language',
    by: 'Mendeley Data y8vg69brn2', url: 'https://data.mendeley.com/datasets/y8vg69brn2', license: 'CC BY 4.0',
  },
  'PopSign ASL v1.0 (CC BY 4.0)': {
    name: 'PopSign ASL v1.0', by: 'Starner et al. (Georgia Tech, DPAN), NeurIPS 2023',
    url: 'https://signdata.cc.gatech.edu/view/datasets/popsign_v1_0/', license: 'CC BY 4.0',
  },
  'PopSign ASL v2.1 (CC BY 4.0)': {
    name: 'PopSign ASL v2.1', by: 'Georgia Tech, DPAN',
    url: 'https://signdata.cc.gatech.edu/view/datasets/popsign_v2_1/', license: 'CC BY 4.0',
  },
};

const median = (xs) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const pct = (a, b) => `${((100 * a) / Math.max(1, b)).toFixed(1)}%`;
function hash(s) {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return h;
}

// ---------- dynamic signs (videos) ----------

function loadClips() {
  const dir = path.join(root, 'data', 'raw', lang);
  const items = [];
  let skipped = 0;
  if (!fs.existsSync(dir)) return { items, skipped };
  for (const label of fs.readdirSync(dir)) {
    if (EXCLUDE[lang].includes(label)) continue;
    for (const file of fs.readdirSync(path.join(dir, label))) {
      if (!file.endsWith('.json')) continue;
      const rec = JSON.parse(fs.readFileSync(path.join(dir, label, file), 'utf8'));
      rec.label = LABEL_ALIAS[lang][rec.label] ?? rec.label;
      const aspect = rec.w / rec.h;
      const bodies = rec.frames.map((f) => bodyFrame(f.p, aspect));
      const ok = bodies.filter(Boolean);
      const fallback = ok.length
        ? { cx: median(ok.map((b) => b.cx)), cy: median(ok.map((b) => b.cy)), s: median(ok.map((b) => b.s)) }
        : null;
      const frames = rec.frames.map((f, i) => prepareFrame(f.t, f.h.map((h) => ({ label: h.s, lm: h.l })), bodies[i] ?? fallback, aspect));
      const seg = mainSegment(frames);
      const core = activeSegment(seg ?? [], 1);
      const clip = segmentClip(core);
      if (!clip) {
        skipped++;
        continue;
      }
      // the same "is this a held handshape?" test the browser applies to each segment
      const held = seg.reason === 'hold' || segmentMotion(core) < STATIC_SPEED;
      const act = core.filter((f) => f.active);
      const shape = held ? staticFromPrepared(act[Math.floor(act.length / 2)]) : null;
      const handFrac = rec.frames.filter((f) => f.h.length).length / Math.max(1, rec.frames.length);
      items.push({ label: rec.label, id: rec.id, signer: rec.signer, source: rec.source, clip, shape, handFrac });
    }
  }
  return { items, skipped };
}

function heldOut(it, n) {
  if (it.signer) return hash(it.signer) % 4 === 0;
  return n % 4 === 3;
}

function evalDynamic(items) {
  const labels = [...new Set(items.map((i) => i.label))];
  const train = [];
  const test = [];
  const perLabel = new Map();
  for (const it of items) {
    const n = perLabel.get(it.label) ?? 0;
    perLabel.set(it.label, n + 1);
    (heldOut(it, n) ? test : train).push(it);
  }
  const clf = new SignClassifier();
  clf.setSamples(train.map((t) => ({ label: t.label, clip: t.clip })));
  report('Signs (movement)', clf, test, labels.length, (c, it) => c.predict(it.clip));
  return { clf, test };
}

// The full per-segment decision (word vs held handshape) on held-out word recordings:
// how often a word sign comes out right, wrong, as a letter/number, or not at all.
function evalCombined(clf, test, statics) {
  if (!statics.length) return;
  const sc = new StaticClassifier(mirrorStatic);
  sc.setSamples(statics.map((s) => ({ label: s.label, f: s.f })), Math.max(staticBase(statics), STATIC_BASE_FLOOR));
  const held = test.filter((t) => t.shape).length;
  console.log(`\n== Combined decision on held-out word signs (${test.length}, of which ${held} look held/static)`);
  console.log('word strictness | handshape strictness | word right | word wrong | read as letter/number | no result');
  for (const sw of [1.0, 1.2, 1.4, 1.8]) {
    for (const ss of [1.0, 1.4]) {
      clf.strictness = sw;
      sc.strictness = ss;
      const out = { right: 0, wrong: 0, shape: 0, none: 0 };
      for (const it of test) {
        const d = decide({ word: clf.predict(it.clip), shape: it.shape ? sc.predict(it.shape) : null, gesture: null });
        if (!d) out.none++;
        else if (d.static) out.shape++;
        else if (d.gloss === it.label) out.right++;
        else out.wrong++;
      }
      const n = test.length;
      console.log(`      ${sw.toFixed(1)}       |         ${ss.toFixed(1)}          |   ${pct(out.right, n).padStart(6)}   |  ${pct(out.wrong, n).padStart(6)}   |        ${pct(out.shape, n).padStart(6)}        |  ${pct(out.none, n).padStart(6)}`);
    }
  }
}

function report(title, clf, test, nLabels, predict) {
  let top1 = 0;
  let top3 = 0;
  const confusion = new Map();
  const rows = [];
  const t0 = performance.now();
  for (const it of test) {
    const p = predict(clf, it);
    const ranks = p.ranking.map((r) => r.label);
    if (ranks[0] === it.label) top1++;
    else confusion.set(`${it.label}→${ranks[0]}`, (confusion.get(`${it.label}→${ranks[0]}`) ?? 0) + 1);
    if (ranks.slice(0, 3).includes(it.label)) top3++;
    rows.push({ right: ranks[0] === it.label, ranking: p.ranking, unknown: p.ranking.filter((r) => r.label !== it.label) });
  }
  const ms = (performance.now() - t0) / Math.max(1, test.length);
  console.log(`\n== ${title}: ${nLabels} classes, ${test.length} held-out samples`);
  console.log(`top-1 ${pct(top1, test.length)}   top-3 ${pct(top3, test.length)}   (chance ${pct(1, nLabels)})   ${ms.toFixed(1)} ms per query`);
  const worst = [...confusion].sort((a, b) => b[1] - a[1]).slice(0, 8);
  if (worst.length) console.log('most confused:', worst.map(([k, v]) => `${k} ×${v}`).join(', '));
  console.log(`strictness | known accepted | correct when accepted | unknown wrongly accepted   (base ${clf.baseDistance?.toFixed(3)})`);
  for (let s = 1.0; s <= 3.01; s += 0.4) {
    const thr = clf.baseDistance * s;
    const acc = rows.filter((r) => accepts(r.ranking, thr));
    const fa = rows.filter((r) => accepts(r.unknown, thr)).length;
    console.log(`   ${s.toFixed(1)}     |     ${pct(acc.length, rows.length).padStart(6)}     |        ${pct(acc.filter((r) => r.right).length, acc.length).padStart(6)}         |      ${pct(fa, rows.length).padStart(6)}`);
  }
}

function buildDynamic(items) {
  const bySign = new Map();
  for (const it of items) {
    if (!bySign.has(it.label)) bySign.set(it.label, []);
    bySign.get(it.label).push(it);
  }
  const samples = [];
  for (const [label, arr] of bySign) {
    arr.sort((a, b) => (a.source + (a.signer ?? a.id)).localeCompare(b.source + (b.signer ?? b.id)));
    const step = Math.max(1, arr.length / CAP);
    for (let i = 0, n = 0; i < arr.length && n < CAP; i += step, n++) samples.push({ ...arr[Math.floor(i)], label });
  }
  const clf = new SignClassifier();
  clf.setSamples(samples.map((s) => ({ label: s.label, clip: s.clip })));
  const usedSources = [...new Set(items.map((i) => i.source))];
  const out = {
    version: FEATURE_VERSION, T, D, lang,
    sources: Object.fromEntries(usedSources.map((s) => [s, SOURCES[s] ?? { name: s }])),
    baseDistance: clf.baseDistance,
    strictness: STRICTNESS.words[lang],
    signs: Object.fromEntries([...bySign].map(([l, a]) => [l, {
      templates: samples.filter((s) => s.label === l).length,
      videos: a.length,
      signers: a.every((x) => x.signer) ? new Set(a.map((x) => x.signer)).size : null,
      sources: [...new Set(a.map((x) => x.source))],
      // beta: measured accuracy is low (ASL phone selfies) or the data is one small set
      quality: lang === 'asl' || a.every((x) => x.source === PHRASES) ? 'beta' : 'good',
    }])),
    samples: samples.map((s) => ({ label: s.label, clip64: encodeClip(s.clip) })),
  };
  write(`templates-${lang}.json`, out, `${samples.length} sign templates, ${bySign.size} signs`);
}

// ---------- static handshapes (photos / landmark sets) ----------

function loadStatic() {
  const dir = path.join(root, 'data', 'raw-static', lang);
  const items = [];
  const sources = {};
  if (!fs.existsSync(dir)) return { items, sources };
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const d = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    const key = file.replace(/\.json$/, '');
    sources[key] = d.source;
    for (const s of d.samples) {
      items.push({ label: s.label, id: `${key}:${s.id}`, source: key, f: staticFeature(s.hands.map((h) => ({ lm: h.l })), s.w / s.h) });
    }
  }
  return { items, sources };
}

function evalStatic(items) {
  const labels = [...new Set(items.map((i) => i.label))];
  const train = [];
  const test = [];
  for (const it of items) (hash(it.id) % 4 === 0 ? test : train).push(it);
  const clf = new StaticClassifier(mirrorStatic);
  clf.setSamples(train.map((t) => ({ label: t.label, f: t.f })), staticBase(train));
  report('Handshapes (letters / numbers)', clf, test, labels.length, (c, it) => c.predict(it.f));
}

// typical distance between two samples of the same handshape (median nearest neighbour)
function staticBase(items) {
  const byLabel = new Map();
  for (const it of items) {
    if (!byLabel.has(it.label)) byLabel.set(it.label, []);
    if (byLabel.get(it.label).length < 12) byLabel.get(it.label).push(it.f);
  }
  const nn = [];
  for (const fs_ of byLabel.values()) {
    for (let i = 0; i < fs_.length; i++) {
      let best = Infinity;
      for (let j = 0; j < fs_.length; j++) {
        if (i === j) continue;
        let d = 0;
        for (let k = 0; k < SD; k++) d += (fs_[i][k] - fs_[j][k]) ** 2;
        best = Math.min(best, Math.sqrt(d));
      }
      if (Number.isFinite(best)) nn.push(best);
    }
  }
  return median(nn);
}

function buildStatic(items, sources) {
  const byLabel = new Map();
  for (const it of items) {
    if (!byLabel.has(it.label)) byLabel.set(it.label, []);
    byLabel.get(it.label).push(it);
  }
  const samples = [];
  for (const [label, arr] of byLabel) {
    arr.sort((a, b) => hash(a.id) - hash(b.id));
    samples.push(...arr.slice(0, STATIC_CAP).map((it) => ({ label, f: it.f, source: it.source })));
  }
  const out = {
    version: FEATURE_VERSION, SD, lang,
    sources,
    // floor: photo sets made of video frames from few signers have near-duplicate samples,
    // which would make the "no match" threshold far too tight for a new person
    baseDistance: Math.max(staticBase(samples), STATIC_BASE_FLOOR),
    strictness: STRICTNESS.shapes,
    signs: Object.fromEntries([...byLabel].map(([l, a]) => [l, { templates: Math.min(a.length, STATIC_CAP), samples: a.length, sources: [...new Set(a.map((x) => x.source))] }])),
    samples: samples.map((s) => ({ label: s.label, f: Array.from(s.f, (v) => Math.round(v * 1000) / 1000) })),
  };
  write(`static-${lang}.json`, out, `${samples.length} handshape templates, ${byLabel.size} classes`);
}

function write(name, obj, what) {
  const file = path.join(root, 'public', 'data', name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj));
  console.log(`wrote public/data/${name}: ${what}, ${(fs.statSync(file).size / 1e6).toFixed(2)} MB`);
}

// ---------- main ----------

const loaded = loadClips();
const skipped = loaded.skipped;
// Where a sign exists in a multi-signer studio set (INCLUDE), don't mix in the small phrase
// set: its recordings match INCLUDE's poorly (different signers / variants), so they'd blur it.
const covered = new Set(loaded.items.filter((i) => i.source !== PHRASES).map((i) => i.label));
const items = loaded.items.filter((i) => i.source !== PHRASES || !covered.has(i.label));
const st = loadStatic();
console.log(`${lang}: ${items.length} sign videos (${new Set(items.map((i) => i.label)).size} signs, ${skipped} without a usable segment); ${st.items.length} handshape samples (${new Set(st.items.map((i) => i.label)).size} classes)`);
if (mode === 'eval') {
  const dyn = items.length ? evalDynamic(items) : null;
  if (st.items.length) evalStatic(st.items);
  if (dyn) evalCombined(dyn.clf, dyn.test, st.items);
} else {
  if (items.length) buildDynamic(items);
  if (st.items.length) buildStatic(st.items, st.sources);
}
