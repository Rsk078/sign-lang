// Sign features shared by the browser and the Node dataset/eval scripts (no DOM use).
//
// Per frame, each hand gives: a presence flag, its 21-point shape (relative to the
// wrist, divided by palm length) and its wrist position relative to the body
// (shoulder centre, in shoulder widths). Body-relative positions are what make a
// template recorded by one person match another person at another camera distance.
//
// A sign is one "segment": from when a hand comes up to when it drops or holds still.
// Per segment the busier hand is the dominant one and goes in slot 0; a left-handed
// signer (or a mirrored video) is flipped so every clip looks right-handed.
// The segment is resampled to T frames.

export const T = 16;
export const HAND_DIM = 1 + 63 + 2;
export const D = HAND_DIM * 2;
export const FEATURE_VERSION = 3;

// A wrist lower than this (shoulder widths below the shoulders) counts as resting.
export const REST_Y = 1.25;
const PRESENCE_W = 3;
const POS_W = 4.5; // where the hand is matters as much as its shape (tuned on held-out signers)
const DEFAULT_BODY = { cx: null, cy: 0.5, s: 0.32 };

const xyz = (p) => (Array.isArray(p) ? p : [p.x, p.y, p.z]);

// pose: 9 points [nose, lShoulder, rShoulder, lElbow, rElbow, lWrist, rWrist, lHip, rHip],
// each [x, y, z, visibility] or {x, y, z, visibility}; null when no person was found.
export function bodyFrame(pose, aspect) {
  if (!pose) return null;
  const ls = pose[1];
  const rs = pose[2];
  const vis = (p) => (Array.isArray(p) ? p[3] : p.visibility) ?? 1;
  if (!ls || !rs || vis(ls) < 0.5 || vis(rs) < 0.5) return null;
  const [lx, ly] = xyz(ls);
  const [rx, ry] = xyz(rs);
  const s = Math.hypot((lx - rx) * aspect, ly - ry);
  if (s < 0.03) return null;
  return { cx: ((lx + rx) / 2) * aspect, cy: (ly + ry) / 2, s };
}

// hands: [{label: 'Left'|'Right', lm: 21 points}], body from bodyFrame (or the last known one).
export function prepareFrame(t, hands, body, aspect) {
  const b = body ?? { ...DEFAULT_BODY, cx: 0.5 * aspect };
  const out = { t, hands: {}, active: false };
  for (const h of hands.slice(0, 2)) {
    let label = h.label === 'Left' ? 'Left' : 'Right';
    if (out.hands[label]) label = label === 'Left' ? 'Right' : 'Left';
    const lm = h.lm.map(xyz);
    const [wx, wy, wz] = lm[0];
    const [mx, my, mz] = lm[9];
    const palm = Math.hypot((mx - wx) * aspect, my - wy, (mz - wz) * aspect) || 1e-3;
    const pos = [(wx * aspect - b.cx) / b.s, (wy - b.cy) / b.s];
    if (pos[1] > REST_Y) continue; // resting hand: treat as absent
    const shape = new Float32Array(63);
    for (let j = 0; j < 21; j++) {
      shape[j * 3] = ((lm[j][0] - wx) * aspect) / palm;
      shape[j * 3 + 1] = (lm[j][1] - wy) / palm;
      shape[j * 3 + 2] = ((lm[j][2] - wz) * aspect) / palm;
    }
    out.hands[label] = { pos, shape, wrist: [wx * aspect, wy], palm, mp: h.label === 'Left' ? 'Left' : 'Right' };
    out.active = true;
  }
  return out;
}

// Fills 1-2 frame tracking dropouts so they don't look like the hand vanished.
function fillGaps(frames, label) {
  const n = frames.length;
  for (let i = 0; i < n; i++) {
    if (frames[i].hands[label]) continue;
    for (const d of [1, -1, 2, -2]) {
      const a = frames[i - d]?.hands[label];
      const b = frames[i + d]?.hands[label];
      if (a && b) {
        frames[i] = { ...frames[i], hands: { ...frames[i].hands, [label]: a } };
        break;
      }
    }
  }
}

// Trims a prepared frame list to its active part (first..last active frame).
export function activeSegment(frames, pad = 1) {
  let a = -1;
  let b = -1;
  frames.forEach((f, i) => {
    if (f.active) {
      if (a < 0) a = i;
      b = i;
    }
  });
  if (a < 0) return null;
  return frames.slice(Math.max(0, a - pad), Math.min(frames.length, b + pad + 1));
}

// MediaPipe's Left/Right label can flip between frames (close-ups, crossed hands).
// Re-key hands as two tracks by position continuity instead.
function relabelTracks(frames) {
  let last = { Left: null, Right: null };
  return frames.map((f) => {
    const hs = Object.values(f.hands);
    if (!hs.length) return { ...f, hands: {} };
    const d = (h, k) => (last[k] ? Math.hypot(h.pos[0] - last[k][0], h.pos[1] - last[k][1]) : 1);
    let hands;
    if (hs.length === 2) {
      const keep = d(hs[0], 'Left') + d(hs[1], 'Right');
      const swap = d(hs[0], 'Right') + d(hs[1], 'Left');
      const fresh = !last.Left && !last.Right;
      // first sighting: image-left hand on the Left track
      const order = fresh ? (hs[0].pos[0] <= hs[1].pos[0] ? [0, 1] : [1, 0]) : (keep <= swap ? [0, 1] : [1, 0]);
      hands = { Left: hs[order[0]], Right: hs[order[1]] };
    } else {
      const h = hs[0];
      let k;
      if (last.Left && last.Right) k = d(h, 'Left') <= d(h, 'Right') ? 'Left' : 'Right';
      else if (last.Left || last.Right) {
        const known = last.Left ? 'Left' : 'Right';
        k = d(h, known) < 0.8 ? known : (known === 'Left' ? 'Right' : 'Left');
      } else k = h.pos[0] <= 0 ? 'Left' : 'Right';
      hands = { [k]: h };
    }
    last = { Left: hands.Left?.pos ?? last.Left, Right: hands.Right?.pos ?? last.Right };
    return { ...f, hands };
  });
}

// Drops still frames at both ends of a segment: a signer whose hands rest in view
// (e.g. at chest height) otherwise produces rest + sign + rest, while most dataset
// clips show only the movement. Static signs (nothing moves) are left as they are.
function trimStill(frames) {
  const speed = frames.map((f, i) => {
    const p = frames[i - 1];
    if (!p) return 0;
    const dt = Math.max(1e-3, (f.t - p.t) / 1000);
    let s = 0;
    for (const k of ['Left', 'Right']) {
      const a = f.hands[k];
      const b = p.hands[k];
      if (a && b) s = Math.max(s, Math.hypot(a.pos[0] - b.pos[0], a.pos[1] - b.pos[1]) / dt);
    }
    return s;
  });
  const peak = Math.max(...speed);
  const thr = Math.max(0.4, 0.3 * peak);
  const first = speed.findIndex((s) => s > thr);
  let last = -1;
  for (let i = speed.length - 1; i >= 0; i--) if (speed[i] > thr) { last = i; break; }
  if (first < 0 || last - first < 2) return frames;
  const out = frames.slice(Math.max(0, first - 2), Math.min(frames.length, last + 2));
  return out.filter((f) => f.active).length >= 3 ? out : frames;
}

export function segmentClip(segment) {
  if (!segment || segment.filter((f) => f.active).length < 3) return null;
  const frames = trimStill(relabelTracks(segment));
  fillGaps(frames, 'Left');
  fillGaps(frames, 'Right');

  // dominant hand = the one present longer and moving more
  const score = { Left: 0, Right: 0 };
  const meanX = { Left: 0, Right: 0 };
  const count = { Left: 0, Right: 0 };
  for (let i = 0; i < frames.length; i++) {
    for (const k of ['Left', 'Right']) {
      const h = frames[i].hands[k];
      if (!h) continue;
      count[k]++;
      meanX[k] += h.pos[0];
      const prev = frames[i - 1]?.hands[k];
      score[k] += 1 + (prev ? 10 * Math.hypot(h.pos[0] - prev.pos[0], h.pos[1] - prev.pos[1]) : 0);
    }
  }
  const dom = score.Right >= score.Left ? 'Right' : 'Left';
  const other = dom === 'Right' ? 'Left' : 'Right';
  // Canonical view: a right-handed signer seen by a normal (non-mirrored) camera.
  // Which hand it is comes from the hand's own chirality (MediaPipe's handedness,
  // majority over the segment); position alone is ambiguous for signs at the midline.
  let chir = 0;
  for (const f of frames) {
    const h = f.hands[dom];
    if (h) chir += h.mp === 'Left' ? 1 : -1;
  }
  const mirror = chir !== 0 ? chir > 0 : count[dom] > 0 && meanX[dom] / count[dom] > 0;

  const clip = new Float32Array(T * D);
  const t0 = frames[0].t;
  const t1 = frames[frames.length - 1].t;
  let j = 0;
  for (let k = 0; k < T; k++) {
    const t = t0 + ((t1 - t0) * k) / (T - 1);
    while (j < frames.length - 1 && Math.abs(frames[j + 1].t - t) <= Math.abs(frames[j].t - t)) j++;
    const f = frames[j];
    [dom, other].forEach((label, slot) => {
      const h = f.hands[label];
      if (!h) return;
      const o = k * D + slot * HAND_DIM;
      clip[o] = PRESENCE_W;
      for (let q = 0; q < 63; q++) clip[o + 1 + q] = q % 3 === 0 && mirror ? -h.shape[q] : h.shape[q];
      clip[o + 64] = (mirror ? -h.pos[0] : h.pos[0]) * POS_W;
      clip[o + 65] = h.pos[1] * POS_W;
    });
  }
  return clip;
}

// Live segmentation: a segment ends when hands drop (or vanish) for endGapMs, or when
// the hands hold still for holdMs after moving (a held handshape, e.g. a letter).
export class Segmenter {
  constructor({ endGapMs = 350, minMs = 250, maxMs = 4000, holdMs = 1000, holdMotion = 0.12 } = {}) {
    Object.assign(this, { endGapMs, minMs, maxMs, holdMs, holdMotion });
    this.reset();
  }

  reset() {
    this.frames = [];
    this.start = null;
    this.lastActive = null;
    this.waitMotion = false;
    this.afterHold = false; // movement after a hold: a new sign only if it ends in another hold
  }

  get inSegment() {
    return this.start != null;
  }

  // motion of all hands over the trailing window (shoulder widths)
  motion(since) {
    let m = 0;
    const fr = this.frames;
    for (let i = fr.length - 1; i > 0 && fr[i].t >= since; i--) {
      for (const k of ['Left', 'Right']) {
        const a = fr[i].hands[k];
        const b = fr[i - 1].hands[k];
        if (a && b) m += Math.hypot(a.pos[0] - b.pos[0], a.pos[1] - b.pos[1]);
      }
    }
    return m;
  }

  // Returns {frames, reason} when a segment completes, else null.
  push(f) {
    if (!this.inSegment) {
      if (!f.active) return null;
      this.start = f.t;
      this.lastActive = f.t;
      this.frames = [f];
      return null;
    }
    this.frames.push(f);
    if (f.active) this.lastActive = f.t;

    if (f.t - this.lastActive > this.endGapMs) {
      const seg = this.frames.filter((x) => x.t <= this.lastActive);
      const skip = this.waitMotion || this.afterHold; // hands just being lowered after a held sign
      this.reset();
      if (skip || seg.length < 3 || seg[seg.length - 1].t - seg[0].t < this.minMs) return null;
      return { frames: seg, reason: 'drop' };
    }

    const moving = this.motion(f.t - this.holdMs);
    if (this.waitMotion) {
      if (moving > this.holdMotion * 2) {
        // moving again: maybe a new sign (e.g. the next fingerspelled letter)
        this.waitMotion = false;
        this.afterHold = true;
        this.start = f.t;
        this.frames = this.frames.slice(-3);
      } else {
        this.frames = this.frames.slice(-24);
      }
      return null;
    }
    if (f.t - this.start >= this.holdMs + 150 && moving < this.holdMotion) {
      const seg = this.frames.slice();
      this.waitMotion = true;
      return { frames: seg, reason: 'hold' };
    }
    if (f.t - this.start > this.maxMs) {
      const seg = this.frames.slice();
      this.reset();
      return { frames: seg, reason: 'max' };
    }
    return null;
  }
}

// Runs the live Segmenter over a recorded frame list (a dataset video or a Teach
// recording) and returns the main sign: the emitted segment with the most active frames.
// Using the same segmentation offline and live keeps templates comparable to live input.
export function mainSegment(frames) {
  if (!frames.length) return null;
  const seg = new Segmenter();
  const out = [];
  const step = frames.length > 1 ? (frames[frames.length - 1].t - frames[0].t) / (frames.length - 1) : 66;
  const tail = Array.from({ length: 20 }, (_, i) => ({ t: frames[frames.length - 1].t + step * (i + 1), hands: {}, active: false }));
  for (const f of [...frames, ...tail]) {
    const s = seg.push(f);
    if (s) out.push(Object.assign(s.frames, { reason: s.reason }));
  }
  const score = (s) => s.filter((f) => f.active).length;
  return out.sort((a, b) => score(b) - score(a))[0] ?? null;
}

// ---------- static handshapes (fingerspelled letters, number handshapes) ----------
// One frame: up to two hands ordered left-to-right in the image, each hand's shape
// (orientation kept: H vs U, G vs Q differ only by orientation), plus where the second
// hand is relative to the first (ISL letters are mostly two-handed). No body position,
// so it also works on hand-only photos.
export const SD = 2 * (1 + 63) + 2;
const REL_W = 0.6;

function handShape(lm, aspect) {
  const p = lm.map(xyz);
  const [wx, wy, wz] = p[0];
  const [mx, my, mz] = p[9];
  const palm = Math.hypot((mx - wx) * aspect, my - wy, (mz - wz) * aspect) || 1e-3;
  const shape = new Float32Array(63);
  for (let j = 0; j < 21; j++) {
    shape[j * 3] = ((p[j][0] - wx) * aspect) / palm;
    shape[j * 3 + 1] = (p[j][1] - wy) / palm;
    shape[j * 3 + 2] = ((p[j][2] - wz) * aspect) / palm;
  }
  return { shape, wrist: [wx * aspect, wy], palm };
}

function staticFrom(hands) {
  const hs = hands.slice(0, 2).sort((a, b) => a.wrist[0] - b.wrist[0]);
  const f = new Float32Array(SD);
  hs.forEach((h, slot) => {
    f[slot * 64] = PRESENCE_W;
    f.set(h.shape, slot * 64 + 1);
  });
  if (hs.length === 2) {
    f[128] = ((hs[1].wrist[0] - hs[0].wrist[0]) / hs[0].palm) * REL_W;
    f[129] = ((hs[1].wrist[1] - hs[0].wrist[1]) / hs[0].palm) * REL_W;
  }
  return f;
}

// raw hands: [{lm: 21 points}] (dataset photos)
export function staticFeature(hands, aspect) {
  return staticFrom(hands.map((h) => handShape(h.lm ?? h.l, aspect)));
}

// a prepared live frame (see prepareFrame)
export function staticFromPrepared(frame) {
  return staticFrom(Object.values(frame.hands));
}

// The same handshape made with the other hand(s): flip x, swap the left/right order.
export function mirrorStatic(f) {
  const out = new Float32Array(SD);
  const two = f[64] > 0;
  for (let s = 0; s < 2; s++) {
    const src = s * 64;
    const dst = (two ? 1 - s : s) * 64;
    out[dst] = f[src];
    for (let q = 0; q < 63; q++) out[dst + 1 + q] = q % 3 === 0 ? -f[src + 1 + q] : f[src + 1 + q];
  }
  out[128] = f[128];
  out[129] = -f[129];
  return out;
}

// Mean hand speed in a segment (shoulder widths per second), independent of frame rate.
// Word signs in the datasets move at ~0.3-0.6; a held letter or number stays well under 0.2.
export const STATIC_SPEED = 0.2;
export function segmentMotion(frames) {
  let m = 0;
  let dt = 0;
  for (let i = 1; i < frames.length; i++) {
    for (const k of ['Left', 'Right']) {
      const a = frames[i].hands[k];
      const b = frames[i - 1].hands[k];
      if (a && b) {
        m += Math.hypot(a.pos[0] - b.pos[0], a.pos[1] - b.pos[1]);
        dt += (frames[i].t - frames[i - 1].t) / 1000;
      }
    }
  }
  return dt ? m / dt : 0;
}

// Drawable points for a static template: hands side by side at their stored offset.
export function staticToHands(f, aspect = 4 / 3) {
  const hands = [];
  const size = 0.16;
  const two = f[64] > 0;
  const rx = two ? f[128] / REL_W : 0;
  const ry = two ? f[129] / REL_W : 0;
  const base = [[0.5 - (rx * size) / 2 / aspect, 0.62 - (ry * size) / 2], [0.5 + (rx * size) / 2 / aspect, 0.62 + (ry * size) / 2]];
  for (let s = 0; s < 2; s++) {
    if (f[s * 64] <= 0) continue;
    const [bx, by] = base[s];
    const pts = [];
    for (let j = 0; j < 21; j++) pts.push({ x: bx + (f[s * 64 + 1 + j * 3] * size) / aspect, y: by + f[s * 64 + 2 + j * 3] * size });
    hands.push(pts);
  }
  return hands;
}

// Drawable 2D points (normalized 0..1 in a w x h box) for a stored clip frame:
// used for the reference animations. Hand size is not stored; a fixed size is used.
export function frameToHands(clip, k, aspect = 4 / 3) {
  const hands = [];
  for (let slot = 0; slot < 2; slot++) {
    const o = k * D + slot * HAND_DIM;
    if (clip[o] <= 0) continue;
    const bx = clip[o + 64] / POS_W;
    const by = clip[o + 65] / POS_W;
    // body frame -> box: shoulders at y = 0.3, one shoulder width = 0.3 of the height
    const wx = 0.5 + (bx * 0.3) / aspect;
    const wy = 0.3 + by * 0.3;
    const size = 0.07;
    const pts = [];
    for (let j = 0; j < 21; j++) {
      pts.push({ x: wx + (clip[o + 1 + j * 3] * size) / aspect, y: wy + clip[o + 2 + j * 3] * size });
    }
    hands.push(pts);
  }
  return hands;
}

export function handsInClipFrame(clip, k) {
  return (clip[k * D] > 0 ? 1 : 0) + (clip[k * D + HAND_DIM] > 0 ? 1 : 0);
}
