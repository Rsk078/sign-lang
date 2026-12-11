#!/usr/bin/env python3
"""Static handshape data (fingerspelling letters, number handshapes) -> hand landmarks.

  images   <lang> <source-id> <dir>   dir/<label>/*.jpg, run through MediaPipe (same model as the browser)
  aslnow   <dir>                      sid220/asl-now-fingerspelling JSON landmarks (MIT)
  phrases  <dir>                      Mendeley "Dataset of Common phrases in ISL" MediaPipe Holistic .npy

Output: data/raw-static/<lang>/<source-id>.json (images, aslnow) or, for the phrase
sequences, data/raw/isl/<LABEL>/<id>.json in the same format as tools/extract.py.

Hand-only landmark files don't record the image size. The aspect ratio (width/height)
is estimated per sample by matching the hand's 3D bone-length proportions to those
measured in videos whose size is known (data/raw).
"""
import argparse
import glob
import json
import math
import os
import random
import sys

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODELS = os.path.join(ROOT, 'models')
RAW = os.path.join(ROOT, 'data', 'raw')
RAW_STATIC = os.path.join(ROOT, 'data', 'raw-static')
POSE_IDX = [0, 11, 12, 13, 14, 15, 16, 23, 24]
BONES = [(0, 1), (1, 2), (2, 3), (3, 4), (0, 5), (5, 6), (6, 7), (7, 8), (5, 9), (9, 10), (10, 11), (11, 12),
         (9, 13), (13, 14), (14, 15), (15, 16), (13, 17), (0, 17), (17, 18), (18, 19), (19, 20)]
REF = (0, 9)

SOURCES = {
    'asl-now': {'name': 'ASLNow! fingerspelling landmarks (sid220/asl-now-fingerspelling)',
                'url': 'https://huggingface.co/datasets/sid220/asl-now-fingerspelling', 'license': 'MIT'},
    'sl-digits': {'name': 'Sign Language Digits Dataset (Mavi 2020, arXiv:2011.08927)',
                  'url': 'https://github.com/ardamavi/Sign-Language-Digits-Dataset', 'license': 'Apache-2.0'},
    'isl-mendeley': {'name': 'Indian Sign Language Dataset (Mendeley Data yx7kdssfjp)',
                     'url': 'https://data.mendeley.com/datasets/yx7kdssfjp/1', 'license': 'CC BY 4.0'},
    'isl-phrases': {'name': 'Dataset of Common phrases in Indian Sign Language (Mendeley Data y8vg69brn2)',
                    'url': 'https://data.mendeley.com/datasets/y8vg69brn2', 'license': 'CC BY 4.0'},
}

PHRASE_LABELS = {'i': 'I-ME', 'thanks': 'THANK-YOU', 'byebye': 'BYE', 'iloveyou': 'I-LOVE-YOU', 'practise': 'PRACTICE'}


def bone_ratios(lm, aspect):
    """3D bone lengths / wrist-to-middle-knuckle length, for x,y normalized by width,height and z ~ width."""
    p = np.array(lm, dtype=float)
    v = np.stack([p[:, 0], p[:, 1] / aspect, p[:, 2]], axis=1)  # in units of image width
    ref = np.linalg.norm(v[REF[1]] - v[REF[0]]) + 1e-9
    return np.array([np.linalg.norm(v[b] - v[a]) for a, b in BONES]) / ref


_canon = None


def canonical_ratios():
    global _canon
    if _canon is None:
        rows = []
        files = glob.glob(os.path.join(RAW, '*', '*', '*.json'))
        random.Random(1).shuffle(files)
        for f in files[:150]:
            d = json.load(open(f))
            a = d['w'] / d['h']
            for fr in d['frames'][::3]:
                for h in fr['h']:
                    rows.append(np.log(bone_ratios(h['l'], a)))
        if len(rows) < 200:
            raise SystemExit('need extracted videos in data/raw to estimate aspect ratios')
        _canon = np.median(np.array(rows), axis=0)
    return _canon


def estimate_aspect(hands):
    canon = canonical_ratios()
    best, best_err = 4 / 3, float('inf')
    for a in np.arange(0.75, 2.01, 0.01):
        err = sum(float(np.sum((np.log(bone_ratios(h, a)) - canon) ** 2)) for h in hands)
        if err < best_err:
            best, best_err = a, err
    return float(best)


def write_static(lang, source, samples):
    os.makedirs(os.path.join(RAW_STATIC, lang), exist_ok=True)
    out = os.path.join(RAW_STATIC, lang, f'{source}.json')
    with open(out, 'w') as f:
        json.dump({'lang': lang, 'source': SOURCES[source], 'samples': samples}, f, separators=(',', ':'))
    counts = {}
    for s in samples:
        counts[s['label']] = counts.get(s['label'], 0) + 1
    print(f'wrote {out}: {len(samples)} samples, {len(counts)} labels')
    print('  ' + ' '.join(f'{k}:{v}' for k, v in sorted(counts.items())))


def cmd_images(lang, source, folder, per_label, upscale):
    import cv2
    import mediapipe as mp
    v = mp.tasks.vision
    rec = v.GestureRecognizer.create_from_options(v.GestureRecognizerOptions(
        base_options=mp.tasks.BaseOptions(model_asset_path=os.path.join(MODELS, 'gesture_recognizer.task')),
        running_mode=v.RunningMode.IMAGE, num_hands=2))
    samples, missed = [], 0
    for label_dir in sorted(os.listdir(folder)):
        path = os.path.join(folder, label_dir)
        if not os.path.isdir(path):
            continue
        files = sorted(f for f in os.listdir(path) if f.lower().endswith(('.jpg', '.jpeg', '.png')))
        step = max(1, len(files) // per_label)
        for f in files[::step][:per_label]:
            img = cv2.imread(os.path.join(path, f))
            if img is None:
                continue
            h, w = img.shape[:2]
            if upscale and max(w, h) < 320:
                k = 320 / max(w, h)
                img = cv2.resize(img, (int(w * k), int(h * k)), interpolation=cv2.INTER_CUBIC)
            res = rec.recognize(mp.Image(image_format=mp.ImageFormat.SRGB, data=cv2.cvtColor(img, cv2.COLOR_BGR2RGB)))
            if not res.hand_landmarks:
                missed += 1
                continue
            hands = [{'s': hd[0].category_name, 'l': [[round(q.x, 4), round(q.y, 4), round(q.z, 4)] for q in lm]}
                     for lm, hd in zip(res.hand_landmarks, res.handedness)]
            samples.append({'label': label_dir.upper(), 'id': f'{label_dir}/{f}', 'w': img.shape[1], 'h': img.shape[0], 'hands': hands})
    rec.close()
    print(f'{missed} images without a detected hand')
    write_static(lang, source, samples)


def cmd_aslnow(folder):
    samples = []
    for label in sorted(os.listdir(folder)):
        d = os.path.join(folder, label)
        if not os.path.isdir(d) or len(label) != 1:
            continue
        for f in sorted(os.listdir(d)):
            if not f.endswith('.json'):
                continue
            pts = json.load(open(os.path.join(d, f)))
            if not isinstance(pts, list) or len(pts) != 21:
                continue
            lm = [[round(p['x'], 4), round(p['y'], 4), round(p['z'], 4)] for p in pts]
            a = estimate_aspect([lm])
            samples.append({'label': label.upper(), 'id': f'{label}/{f}', 'w': round(1000 * a), 'h': 1000, 'hands': [{'s': '?', 'l': lm}]})
    write_static('asl', 'asl-now', samples)


def cmd_phrases(folder):
    """MediaPipe Holistic keypoints per frame: pose 33x4, face 468x3, left hand 21x3, right hand 21x3."""
    n = 0
    for phrase in sorted(os.listdir(folder)):
        pdir = os.path.join(folder, phrase)
        if not os.path.isdir(pdir):
            continue
        label = PHRASE_LABELS.get(phrase, phrase.upper())
        for seq in sorted(os.listdir(pdir), key=lambda s: int(s) if s.isdigit() else 0):
            sdir = os.path.join(pdir, seq)
            frames_np = [np.load(os.path.join(sdir, f'{i}.npy')) for i in range(30) if os.path.exists(os.path.join(sdir, f'{i}.npy'))]
            if not frames_np or frames_np[0].shape[0] != 1662:
                continue
            hands_all = []
            for a in frames_np:
                for off in (1536, 1599):
                    h = a[off:off + 63].reshape(21, 3)
                    if np.abs(h).sum() > 0:
                        hands_all.append(h.tolist())
            aspect = estimate_aspect(hands_all[::4][:8]) if hands_all else 4 / 3
            frames = []
            for i, a in enumerate(frames_np):
                pose = a[:132].reshape(33, 4)
                pl = [[round(float(x), 4) for x in pose[k]] for k in POSE_IDX] if np.abs(pose).sum() > 0 else None
                hands = []
                for off, s in ((1536, 'Left'), (1599, 'Right')):
                    h = a[off:off + 63].reshape(21, 3)
                    if np.abs(h).sum() > 0:
                        hands.append({'s': s, 'l': [[round(float(x), 4) for x in q] for q in h]})
                frames.append({'t': int(i * 1000 / 15), 'h': hands, 'p': pl})
            rec = {'lang': 'isl', 'label': label, 'id': f'mendeley-{phrase}-{seq}', 'signer': None,
                   'source': 'Common phrases in ISL, Mendeley (CC BY 4.0)', 'w': round(1000 * aspect), 'h': 1000,
                   'fps': 15, 'frames': frames}
            out = os.path.join(RAW, 'isl', label, f"{rec['id']}.json")
            os.makedirs(os.path.dirname(out), exist_ok=True)
            with open(out, 'w') as f:
                json.dump(rec, f, separators=(',', ':'))
            n += 1
    print(f'wrote {n} phrase sequences to data/raw/isl')


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest='cmd', required=True)
    p = sub.add_parser('images')
    p.add_argument('lang', choices=['asl', 'isl'])
    p.add_argument('source', choices=list(SOURCES))
    p.add_argument('dir')
    p.add_argument('--per-label', type=int, default=60)
    p.add_argument('--upscale', action='store_true')
    p = sub.add_parser('aslnow')
    p.add_argument('dir')
    p = sub.add_parser('phrases')
    p.add_argument('dir')
    a = ap.parse_args()
    if a.cmd == 'images':
        cmd_images(a.lang, a.source, a.dir, a.per_label, a.upscale)
    elif a.cmd == 'aslnow':
        cmd_aslnow(a.dir)
    else:
        cmd_phrases(a.dir)


if __name__ == '__main__':
    sys.exit(main())
