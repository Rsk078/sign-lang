// Tracking with Google MediaPipe: GestureRecognizer (hand landmarks for up to 2 hands
// + Google's built-in gesture classifier) and PoseLandmarker (shoulders/face position,
// so hand positions are measured relative to the body). Same models as tools/extract.py.
import { FilesetResolver, GestureRecognizer, PoseLandmarker } from '/vendor/mediapipe/vision_bundle.mjs';

const GESTURE_MODEL =
  'https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/latest/gesture_recognizer.task';
const POSE_MODEL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task';
const POSE_IDX = [0, 11, 12, 13, 14, 15, 16, 23, 24]; // must match tools/extract.py

export const HAND_CONNECTIONS = GestureRecognizer.HAND_CONNECTIONS;

export class Tracker {
  constructor({ stage, video, image, canvas, onFrame }) {
    Object.assign(this, { stage, video, image, canvas, onFrame });
    this.ctx = canvas.getContext('2d');
    this.el = null;
    this.stream = null;
    this.lastVideoTime = -1;
    this.lastTs = 0;
    this.fps = 0;
    this.delegate = null;
  }

  async init() {
    const fileset = await FilesetResolver.forVisionTasks('/vendor/mediapipe/wasm');
    const make = async (delegate) => Promise.all([
      GestureRecognizer.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: GESTURE_MODEL, delegate },
        runningMode: 'VIDEO',
        numHands: 2,
      }),
      PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: POSE_MODEL, delegate },
        runningMode: 'VIDEO',
        numPoses: 1,
      }),
    ]);
    try {
      [this.recognizer, this.pose] = await make('GPU');
      this.delegate = 'GPU';
    } catch (err) {
      console.warn('GPU delegate failed, using CPU', err);
      [this.recognizer, this.pose] = await make('CPU');
      this.delegate = 'CPU';
    }
    requestAnimationFrame(() => this.tick());
  }

  stopSource() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.pause();
    this.video.removeAttribute('src');
    this.video.srcObject = null;
    this.el = null;
  }

  setElement(el, mirror) {
    this.el = el;
    this.lastVideoTime = -1;
    this.video.hidden = el !== this.video;
    this.image.hidden = el !== this.image;
    const w = el.videoWidth || el.naturalWidth;
    const h = el.videoHeight || el.naturalHeight;
    this.canvas.width = w;
    this.canvas.height = h;
    this.aspect = w / h;
    this.stage.style.aspectRatio = `${w} / ${h}`;
    this.stage.classList.toggle('mirror', mirror);
  }

  async useCamera() {
    this.stopSource();
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
      audio: false,
    });
    this.video.srcObject = this.stream;
    this.video.loop = false;
    await this.video.play();
    this.setElement(this.video, true);
  }

  async useVideoFile(file) {
    this.stopSource();
    this.video.src = URL.createObjectURL(file);
    this.video.loop = true;
    this.video.muted = true;
    await this.video.play();
    this.setElement(this.video, false);
  }

  async useVideoUrl(url) {
    this.stopSource();
    this.video.src = url;
    this.video.loop = true;
    this.video.muted = true;
    await this.video.play();
    this.setElement(this.video, false);
  }

  async useImage(url) {
    this.stopSource();
    this.image.src = url;
    await this.image.decode();
    this.setElement(this.image, false);
  }

  tick() {
    requestAnimationFrame(() => this.tick());
    const el = this.el;
    if (!el || !this.recognizer) return;
    if (el === this.video) {
      if (el.readyState < 2 || el.currentTime === this.lastVideoTime) return;
      this.lastVideoTime = el.currentTime;
    }
    const now = performance.now();
    if (now - this.lastTs < 1000 / 30) return; // ~30 fps is plenty
    const dt = now - this.lastTs;
    this.lastTs = now;
    this.fps = this.fps * 0.9 + (1000 / dt) * 0.1;
    const result = this.recognizer.recognizeForVideo(el, now);
    const poseRes = this.pose.detectForVideo(el, now);
    const pl = poseRes.landmarks?.[0];
    const pose = pl ? POSE_IDX.map((k) => ({ x: pl[k].x, y: pl[k].y, z: pl[k].z, visibility: pl[k].visibility ?? 1 })) : null;
    this.draw(result, pose);
    this.onFrame(result, pose, now, this.aspect);
  }

  draw(result, pose) {
    const { ctx, canvas } = this;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (pose && pose[1].visibility > 0.5 && pose[2].visibility > 0.5) {
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.lineWidth = Math.max(2, canvas.width / 400);
      ctx.beginPath();
      ctx.moveTo(pose[1].x * canvas.width, pose[1].y * canvas.height);
      ctx.lineTo(pose[2].x * canvas.width, pose[2].y * canvas.height);
      ctx.stroke();
    }
    drawHands(ctx, result.landmarks ?? [], canvas.width, canvas.height);
  }
}

const HAND_COLORS = ['#2dd4bf', '#f472b6'];

export function drawHands(ctx, hands, w, h, { line = Math.max(2, w / 320), dot = Math.max(2.5, w / 240) } = {}) {
  hands.forEach((lm, i) => {
    ctx.strokeStyle = HAND_COLORS[i % 2];
    ctx.lineWidth = line;
    ctx.lineCap = 'round';
    for (const { start, end } of HAND_CONNECTIONS) {
      ctx.beginPath();
      ctx.moveTo(lm[start].x * w, lm[start].y * h);
      ctx.lineTo(lm[end].x * w, lm[end].y * h);
      ctx.stroke();
    }
    ctx.fillStyle = '#ffffff';
    for (const p of lm) {
      ctx.beginPath();
      ctx.arc(p.x * w, p.y * h, dot, 0, Math.PI * 2);
      ctx.fill();
    }
  });
}
