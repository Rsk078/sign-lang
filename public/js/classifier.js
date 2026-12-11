// Nearest-neighbour sign classifier over segment clips, compared with dynamic time
// warping (DTW) so a sign done faster or slower still lines up. Pure JS: runs in the
// browser and in the Node eval script.
import { T, D } from './features.js';

const BAND = 4; // how far DTW may shift frames in time
const DEFAULT_BASE = 0.9; // typical same-sign distance until calibrated
const CALIBRATE_PER_LABEL = 8;

function frameDist(a, ai, b, bi) {
  let s = 0;
  const ao = ai * D;
  const bo = bi * D;
  for (let d = 0; d < D; d++) {
    const x = a[ao + d] - b[bo + d];
    s += x * x;
  }
  return Math.sqrt(s);
}

const cost = new Float64Array((T + 1) * (T + 1));
export function dtw(a, b) {
  cost.fill(1e9);
  cost[0] = 0;
  const W = T + 1;
  for (let i = 1; i <= T; i++) {
    const lo = Math.max(1, i - BAND);
    const hi = Math.min(T, i + BAND);
    for (let j = lo; j <= hi; j++) {
      const best = Math.min(cost[(i - 1) * W + j], cost[i * W + j - 1], cost[(i - 1) * W + j - 1]);
      cost[i * W + j] = frameDist(a, i - 1, b, j - 1) + best;
    }
  }
  return cost[T * W + T] / T;
}

export class SignClassifier {
  constructor() {
    this.samples = []; // {label, clip: Float32Array, builtin?: boolean}
    this.strictness = 2.2; // threshold = strictness x typical same-sign distance
    this.baseDistance = null;
  }

  setSamples(samples, baseDistance = null) {
    this.samples = samples;
    if (baseDistance) this.baseDistance = baseDistance;
    else this.calibrate();
  }

  add(label, clip) {
    this.samples.push({ label, clip });
  }

  userSamples() {
    return this.samples.filter((s) => !s.builtin);
  }

  counts({ builtin } = {}) {
    const m = new Map();
    for (const s of this.samples) {
      if (builtin !== undefined && Boolean(s.builtin) !== builtin) continue;
      m.set(s.label, (m.get(s.label) || 0) + 1);
    }
    return m;
  }

  removeLabel(label) {
    this.samples = this.samples.filter((s) => s.builtin || s.label !== label);
  }

  removeLastOf(label) {
    for (let i = this.samples.length - 1; i >= 0; i--) {
      if (!this.samples[i].builtin && this.samples[i].label === label) {
        this.samples.splice(i, 1);
        return;
      }
    }
  }

  // Typical distance between two performances of the same sign: median of each
  // sample's nearest same-label neighbour (a few samples per label, for speed).
  calibrate() {
    const byLabel = new Map();
    for (const s of this.samples) {
      if (!byLabel.has(s.label)) byLabel.set(s.label, []);
      const arr = byLabel.get(s.label);
      if (arr.length < CALIBRATE_PER_LABEL) arr.push(s.clip);
    }
    const nearest = [];
    for (const clips of byLabel.values()) {
      if (clips.length < 2) continue;
      for (let i = 0; i < clips.length; i++) {
        let best = Infinity;
        for (let j = 0; j < clips.length; j++) if (j !== i) best = Math.min(best, dtw(clips[i], clips[j]));
        nearest.push(best);
      }
    }
    if (nearest.length < 4) {
      this.baseDistance = null;
      return;
    }
    nearest.sort((x, y) => x - y);
    this.baseDistance = Math.max(nearest[Math.floor(nearest.length / 2)], 0.2);
  }

  get threshold() {
    return (this.baseDistance ?? DEFAULT_BASE) * this.strictness;
  }

  // Score per label = mean of its 2 closest samples.
  rank(clip, onlyLabel = null) {
    const best = new Map();
    for (const s of this.samples) {
      if (onlyLabel && s.label !== onlyLabel) continue;
      const d = dtw(clip, s.clip);
      const cur = best.get(s.label);
      if (!cur) best.set(s.label, [d, Infinity]);
      else if (d < cur[0]) best.set(s.label, [d, cur[0]]);
      else if (d < cur[1]) cur[1] = d;
    }
    const ranking = [];
    for (const [label, [a, b]] of best) ranking.push({ label, dist: Number.isFinite(b) ? (a + b) / 2 : a });
    ranking.sort((x, y) => x.dist - y.dist);
    return ranking;
  }

  predict(clip) {
    if (!this.samples.length || !clip) return null;
    const ranking = this.rank(clip);
    const best = ranking[0];
    const thr = this.threshold;
    const match = accepts(ranking, thr);
    return {
      label: best.label,
      dist: best.dist,
      confidence: Math.max(0.05, Math.min(1, 1 - best.dist / (thr * MARGIN_REACH))),
      match,
      ranking,
    };
  }

  similarity(clip, label) {
    const r = this.rank(clip, label)[0];
    if (!r) return 0;
    return Math.max(0, Math.min(1, 1 - r.dist / (this.threshold * 1.3)));
  }
}

// Static handshape classifier (letters, number handshapes): nearest neighbours over
// single-frame features, each template also stored mirrored (signed with the other hand).
export class StaticClassifier {
  constructor(mirror) {
    this.mirror = mirror;
    this.samples = []; // {label, f}
    this.baseDistance = null;
    this.strictness = 2.2;
  }

  setSamples(samples, baseDistance = null) {
    this.samples = samples.flatMap((s) => [s, { label: s.label, f: this.mirror(s.f) }]);
    this.baseDistance = baseDistance;
  }

  counts() {
    const m = new Map();
    for (const s of this.samples) m.set(s.label, (m.get(s.label) || 0) + 0.5);
    return m;
  }

  get threshold() {
    return (this.baseDistance ?? 1.5) * this.strictness;
  }

  rank(f, onlyLabel = null) {
    const best = new Map();
    for (const s of this.samples) {
      if (onlyLabel && s.label !== onlyLabel) continue;
      let d = 0;
      for (let i = 0; i < f.length; i++) {
        const x = f[i] - s.f[i];
        d += x * x;
      }
      d = Math.sqrt(d);
      const cur = best.get(s.label);
      if (!cur) best.set(s.label, [d, Infinity, Infinity]);
      else {
        cur.push(d);
        cur.sort((a, b) => a - b);
        cur.length = 3;
      }
    }
    const ranking = [];
    for (const [label, ds] of best) {
      const fin = ds.filter(Number.isFinite);
      ranking.push({ label, dist: fin.reduce((a, b) => a + b, 0) / fin.length });
    }
    ranking.sort((a, b) => a.dist - b.dist);
    return ranking;
  }

  predict(f) {
    if (!this.samples.length || !f) return null;
    const ranking = this.rank(f);
    const thr = this.threshold;
    return {
      label: ranking[0].label,
      dist: ranking[0].dist,
      confidence: Math.max(0.05, Math.min(1, 1 - ranking[0].dist / (thr * MARGIN_REACH))),
      match: accepts(ranking, thr),
      ranking,
    };
  }

  similarity(f, label) {
    const r = this.rank(f, label)[0];
    if (!r) return 0;
    return Math.max(0, Math.min(1, 1 - r.dist / (this.threshold * 1.3)));
  }
}

// Picks the result for one signed segment from the three recognizers. Shared by the
// browser and the eval script so the combined behaviour is what gets measured.
//   word:    SignClassifier.predict (movement signs), or null without shoulders in view
//   shape:   StaticClassifier.predict on the held handshape, or null if the hands moved
//   gesture: {gloss, share} from Google's built-in gestures, or null
export const SHAPE_MARGIN = 0.15;
export function decide({ word, shape, gesture }) {
  // A held handshape is a letter/number only if no word sign matches about as well.
  if (shape?.match && (!word?.match || shape.confidence >= word.confidence + SHAPE_MARGIN)) {
    return { gloss: shape.label, static: true, builtin: false, conf: shape.confidence };
  }
  if (gesture && (!word?.match || word.confidence < 0.35)) {
    return { gloss: gesture.gloss, builtin: true, conf: gesture.share };
  }
  if (word?.match && !word.label.startsWith('_')) return { gloss: word.label, builtin: false, conf: word.confidence };
  return null;
}

// Accept the best sign if it is under the threshold, or somewhat over it but clearly
// closer than the runner-up (a new signer is often a bit farther from every template).
export const MARGIN_REACH = 3; // tuned on held-out signers: far-but-clear matches (a new setup) are usually right
export const MARGIN_RATIO = 1.25;
export function accepts(ranking, thr) {
  const [a, b] = ranking;
  if (!a) return false;
  if (a.dist < thr) return true;
  return a.dist < thr * MARGIN_REACH && (!b || b.dist / a.dist > MARGIN_RATIO);
}

// Bundled templates: 8-bit values (0.1 resolution, ±12.7) in base64, ~4x smaller than JSON numbers.
const Q = 10;
export function encodeClip(clip) {
  const b = new Uint8Array(clip.length);
  for (let i = 0; i < clip.length; i++) b[i] = (Math.max(-127, Math.min(127, Math.round(clip[i] * Q))) + 256) % 256;
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
export function decodeClip(str) {
  const s = atob(str);
  const out = new Float32Array(s.length);
  for (let i = 0; i < s.length; i++) {
    const v = s.charCodeAt(i);
    out[i] = (v > 127 ? v - 256 : v) / Q;
  }
  return out;
}

// Compact storage: clips as rounded arrays.
export function packClip(clip) {
  return Array.from(clip, (v) => Math.round(v * 100) / 100);
}
