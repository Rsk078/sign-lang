#!/usr/bin/env python3
"""Extract MediaPipe hand + pose landmarks from open sign-language video datasets.

Sources (both CC BY 4.0, attribution in README):
  isl  INCLUDE (AI4Bharat / IIT Madras)  https://zenodo.org/records/4010759
  asl  PopSign ASL v1.0 (Georgia Tech)   https://signdata.cc.gatech.edu/view/datasets/popsign_v1_0/

Videos are fetched one at a time with HTTP range requests (only the needed members
of each zip/tar), run through the same MediaPipe task models the browser uses, and
deleted. Only landmarks are kept: data/raw/<lang>/<LABEL>/<id>.json

Usage:
  .venv/bin/python tools/extract.py include Colours_1of2.zip [--per-label 20]
  .venv/bin/python tools/extract.py popsign red:RED blue:BLUE [--split test] [--per-label 30]
"""
import argparse
import concurrent.futures as cf
import http.client
import io
import json
import os
import re
import sys
import tarfile
import struct
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
import zlib
from collections import defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODELS = os.path.join(ROOT, 'models')
RAW = os.path.join(ROOT, 'data', 'raw')
UA = 'SignBridge-POC/0.1 (landmark extraction for research prototype)'
POSE_IDX = [0, 11, 12, 13, 14, 15, 16, 23, 24]  # nose, shoulders, elbows, wrists, hips
TARGET_FPS = 15
MAX_SIDE = 960

# INCLUDE folder names that need a different gloss than UPPER-HYPHEN of the name.
INCLUDE_LABELS = {'Grey': 'GRAY', 'you (plural)': 'YOU-PLURAL', 'Colour': 'COLOR', 'I': 'I-ME'}


def _with_retry(fn):
    """Retries on rate limits (429) and server errors, honouring Retry-After."""
    for attempt in range(8):
        try:
            return fn()
        except urllib.error.HTTPError as e:
            if e.code not in (429, 500, 502, 503, 504) or attempt == 7:
                raise
            wait = int(e.headers.get('Retry-After') or 0) or min(120, 10 * 2 ** attempt)
            time.sleep(wait)
        except (urllib.error.URLError, TimeoutError, ConnectionError, http.client.HTTPException):
            if attempt == 7:
                raise
            time.sleep(10 * (attempt + 1))


def http_range(url, start, end):
    def go():
        req = urllib.request.Request(url, headers={'User-Agent': UA, 'Range': f'bytes={start}-{end}'})
        with urllib.request.urlopen(req, timeout=300) as r:
            return r.read()
    return _with_retry(go)


def http_size(url):
    def go():
        req = urllib.request.Request(url, method='HEAD', headers={'User-Agent': UA})
        with urllib.request.urlopen(req, timeout=60) as r:
            return int(r.headers['Content-Length'])
    return _with_retry(go)


class RangeFile(io.RawIOBase):
    """Seekable read-only file over HTTP range requests."""

    def __init__(self, url):
        self.url, self.size, self.pos = url, http_size(url), 0

    def seekable(self):
        return True

    def readable(self):
        return True

    def seek(self, off, whence=0):
        self.pos = off if whence == 0 else (self.pos + off if whence == 1 else self.size + off)
        return self.pos

    def tell(self):
        return self.pos

    def readinto(self, b):
        if self.pos >= self.size or len(b) == 0:
            return 0
        end = min(self.pos + len(b), self.size) - 1
        data = http_range(self.url, self.pos, end)
        b[:len(data)] = data
        self.pos += len(data)
        return len(data)


def gloss(name):
    name = re.sub(r'^\d+\.\s*', '', name).strip()
    return INCLUDE_LABELS.get(name, re.sub(r'[^A-Z0-9]+', '-', name.upper()).strip('-'))


# ---------------- sources ----------------

def include_jobs(zip_name, per_label):
    url = f'https://zenodo.org/records/4010759/files/{zip_name}?download=1'
    zf = zipfile.ZipFile(io.BufferedReader(RangeFile(url), buffer_size=1 << 16))
    by_label = defaultdict(list)
    for info in zf.infolist():
        if info.is_dir() or not info.filename.lower().endswith(('.mov', '.mp4')):
            continue
        parts = info.filename.split('/')
        by_label[gloss(parts[-2])].append(info)
    jobs = []
    for label, infos in sorted(by_label.items()):
        for info in sorted(infos, key=lambda i: i.filename)[:per_label]:
            vid = os.path.splitext(os.path.basename(info.filename))[0]
            jobs.append({'lang': 'isl', 'label': label, 'id': f'include-{vid}', 'signer': None,
                         'kind': 'zipmember', 'url': url, 'member': info.filename,
                         'offset': info.header_offset, 'csize': info.compress_size, 'ctype': info.compress_type})
    return jobs


def zip_member_bytes(job):
    """Fetches one zip member with 2 requests: its local header, then its data."""
    hdr = http_range(job['url'], job['offset'], job['offset'] + 29)
    if hdr[:4] != b'PK\x03\x04':
        raise ValueError('bad zip local header')
    name_len, extra_len = struct.unpack('<HH', hdr[26:30])
    start = job['offset'] + 30 + name_len + extra_len
    data = http_range(job['url'], start, start + job['csize'] - 1)
    if job['ctype'] == zipfile.ZIP_DEFLATED:
        data = zlib.decompress(data, -15)
    elif job['ctype'] != zipfile.ZIP_STORED:
        raise ValueError(f"unsupported zip compression {job['ctype']}")
    return data


def tar_members(url):
    """Lists tar members by reading only the 512-byte headers (range requests)."""
    size, off, out, long_name = http_size(url), 0, [], None
    while off + 512 <= size:
        hdr = http_range(url, off, off + 511)
        if hdr.strip(b'\0') == b'':
            break
        ti = tarfile.TarInfo.frombuf(hdr, 'utf-8', 'surrogateescape')
        data_off = off + 512
        if ti.type in (tarfile.GNUTYPE_LONGNAME, tarfile.XHDTYPE):
            raw = http_range(url, data_off, data_off + ti.size - 1)
            if ti.type == tarfile.GNUTYPE_LONGNAME:
                long_name = raw.rstrip(b'\0').decode()
            else:
                m = re.search(rb'\d+ path=([^\n]+)\n', raw)
                long_name = m.group(1).decode() if m else None
        elif ti.isfile():
            out.append((long_name or ti.name, data_off, ti.size))
            long_name = None
        off = data_off + ((ti.size + 511) // 512) * 512
    return out


def popsign_stream(spec, split, per_label, per_signer, max_bytes):
    """Streams a PopSign per-sign tar from the start (videos are shuffled across signers)
    and stops once per_label videos are collected, at most per_signer per signer.
    Writes the chosen videos to temp files and returns jobs pointing at them."""
    sign, _, label = spec.partition(':')
    label = label or sign.upper()
    url = f'https://signdata.cc.gatech.edu/data/popsign_v1_0/game/{split}/{sign}.tar'
    req = urllib.request.Request(url, headers={'User-Agent': UA})
    jobs, per = [], defaultdict(int)
    try:
        _stream_tar(req, label, per_label, per_signer, max_bytes, jobs, per)
    except Exception as e:  # connection dropped mid-tar: keep the videos already on disk (re-run resumes)
        print(f'{sign}: stream stopped early ({e}); processing what was read', flush=True)
    print(f'{sign}: {sum(per.values())} videos from {len(per)} signers ({len(jobs)} new)', flush=True)
    return jobs


def _stream_tar(req, label, per_label, per_signer, max_bytes, jobs, per):
    with urllib.request.urlopen(req, timeout=120) as resp, tarfile.open(fileobj=resp, mode='r|') as tf:
        for ti in tf:
            if tf.offset > max_bytes:
                break
            if not ti.isfile() or not ti.name.lower().endswith('.mp4'):
                continue
            signer = os.path.basename(ti.name).split('-')[0]
            if per[signer] >= per_signer:
                continue
            vid = os.path.splitext(os.path.basename(ti.name))[0].strip('-')
            out = os.path.join(RAW, 'asl', label, f'popsign-{vid}.json')
            per[signer] += 1
            if not os.path.exists(out):
                fd, path = tempfile.mkstemp(suffix='.mp4')
                try:
                    with os.fdopen(fd, 'wb') as f:
                        f.write(tf.extractfile(ti).read())
                except BaseException:
                    os.unlink(path)
                    per[signer] -= 1
                    raise
                jobs.append({'lang': 'asl', 'label': label, 'id': f'popsign-{vid}', 'signer': signer,
                             'kind': 'file', 'path': path})
            if sum(per.values()) >= per_label or tf.offset > max_bytes:
                break


def popsign21_jobs(specs, split, per_label, per_signer):
    """PopSign v2.1 stores one folder of mp4s per sign; pick videos round-robin across signers."""
    jobs = []
    for spec in specs:
        sign, _, label = spec.partition(':')
        label = label or sign.upper()
        base = f'https://signdata.cc.gatech.edu/data/popsign_v2_1/game/{split}/{sign}/'
        req = urllib.request.Request(base, headers={'User-Agent': UA})

        def listing():
            try:
                return urllib.request.urlopen(req, timeout=60).read().decode(errors='ignore')
            except http.client.IncompleteRead as e:  # the server truncates long listings; the part we got is enough
                return e.partial.decode(errors='ignore')
        html = _with_retry(listing)
        names = [n.rstrip('/') for n in re.findall(r'href="([^"?]+\.mp4)/?"', html)]
        by_signer = defaultdict(list)
        for n in sorted(set(names)):
            by_signer[n.split('-')[0]].append(n)
        chosen, rnd = [], 0
        while len(chosen) < per_label and rnd < per_signer:
            for s in sorted(by_signer):
                if rnd < len(by_signer[s]) and len(chosen) < per_label:
                    chosen.append((s, by_signer[s][rnd]))
            rnd += 1
        for signer, n in chosen:
            vid = os.path.splitext(n)[0].strip('-')
            jobs.append({'lang': 'asl', 'label': label, 'id': f'popsign21-{vid}', 'signer': f'v21-{signer}',
                         'kind': 'url', 'url': base + urllib.parse.quote(n), 'source': 'PopSign ASL v2.1 (CC BY 4.0)'})
        print(f'{sign}: {len(names)} videos from {len(by_signer)} signers, taking {len(chosen)}', flush=True)
    return jobs


# ---------------- landmark extraction ----------------

_models = None


def models():
    global _models
    if _models is None:
        import mediapipe as mp
        v = mp.tasks.vision
        base = mp.tasks.BaseOptions
        _models = (mp, v, base)
    return _models


def landmarks(path):
    import cv2
    mp, v, base = models()
    gest = v.GestureRecognizer.create_from_options(v.GestureRecognizerOptions(
        base_options=base(model_asset_path=os.path.join(MODELS, 'gesture_recognizer.task')),
        running_mode=v.RunningMode.VIDEO, num_hands=2))
    pose = v.PoseLandmarker.create_from_options(v.PoseLandmarkerOptions(
        base_options=base(model_asset_path=os.path.join(MODELS, 'pose_landmarker_lite.task')),
        running_mode=v.RunningMode.VIDEO, num_poses=1))
    cap = cv2.VideoCapture(path)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30
    step = max(1, round(fps / TARGET_FPS))
    frames, i, w, h = [], 0, 0, 0
    try:
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            if i % step == 0:
                h, w = frame.shape[:2]
                scale = MAX_SIDE / max(w, h)
                if scale < 1:
                    frame = cv2.resize(frame, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
                rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
                img = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
                ts = int(round(i * 1000 / fps))
                g = gest.recognize_for_video(img, ts)
                p = pose.detect_for_video(img, ts)
                hands = []
                for lm, hd in zip(g.hand_landmarks, g.handedness):
                    hands.append({'s': hd[0].category_name, 'l': [[round(q.x, 4), round(q.y, 4), round(q.z, 4)] for q in lm]})
                pl = None
                if p.pose_landmarks:
                    pp = p.pose_landmarks[0]
                    pl = [[round(pp[k].x, 4), round(pp[k].y, 4), round(pp[k].z, 4), round(pp[k].visibility or 0, 3)] for k in POSE_IDX]
                frames.append({'t': ts, 'h': hands, 'p': pl})
            i += 1
    finally:
        cap.release()
        gest.close()
        pose.close()
    return {'w': int(w), 'h': int(h), 'fps': fps / step, 'frames': frames}


def run_job(job):
    out = os.path.join(RAW, job['lang'], job['label'], f"{job['id']}.json")
    if os.path.exists(out):
        return job['id'], 'cached'
    if job['kind'] == 'file':  # already downloaded by the streaming reader
        try:
            data = landmarks(job['path'])
        finally:
            os.unlink(job['path'])
        return save(job, data)
    suffix = os.path.splitext(job.get('member', '.mp4'))[1] or '.mp4'
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=True) as tmp:
        if job['kind'] == 'zipmember':
            tmp.write(zip_member_bytes(job))
        elif job['kind'] == 'url':
            req = urllib.request.Request(job['url'], headers={'User-Agent': UA})
            tmp.write(_with_retry(lambda: urllib.request.urlopen(req, timeout=300).read()))
        elif job['kind'] == 'zip':
            zf = zipfile.ZipFile(io.BufferedReader(RangeFile(job['url']), buffer_size=8 << 20))
            with zf.open(job['member']) as src:
                while chunk := src.read(1 << 20):
                    tmp.write(chunk)
        else:
            tmp.write(http_range(job['url'], job['offset'], job['offset'] + job['size'] - 1))
        tmp.flush()
        data = landmarks(tmp.name)
    return save(job, data)


def save(job, data):
    out = os.path.join(RAW, job['lang'], job['label'], f"{job['id']}.json")
    record = {k: job[k] for k in ('lang', 'label', 'id', 'signer')}
    record['source'] = job.get('source') or ('INCLUDE (CC BY 4.0)' if job['lang'] == 'isl' else 'PopSign ASL v1.0 (CC BY 4.0)')
    record.update(data)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out + '.tmp', 'w') as f:
        json.dump(record, f, separators=(',', ':'))
    os.replace(out + '.tmp', out)
    with_hands = sum(1 for fr in data['frames'] if fr['h'])
    return job['id'], f"{len(data['frames'])} frames, {with_hands} with hands"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('source', choices=['include', 'popsign', 'popsign21'])
    ap.add_argument('items', nargs='+', help='INCLUDE zip names, or PopSign sign[:LABEL]')
    ap.add_argument('--per-label', type=int, default=20)
    ap.add_argument('--per-signer', type=int, default=2)
    ap.add_argument('--split', default='test')
    ap.add_argument('--workers', type=int, default=4)
    ap.add_argument('--max-mb', type=int, default=200, help='PopSign: stop reading a tar after this many MB')
    ap.add_argument('--max-pending', type=int, default=40, help='PopSign: wait before the next sign while this many videos await processing')
    a = ap.parse_args()

    done = 0
    with cf.ProcessPoolExecutor(max_workers=a.workers) as ex:
        futs = {}
        if a.source == 'include':
            jobs = []
            for z in a.items:
                jobs += include_jobs(z, a.per_label)
            futs = {ex.submit(run_job, j): j for j in jobs}
        elif a.source == 'popsign21':
            futs = {ex.submit(run_job, j): j for j in popsign21_jobs(a.items, a.split, a.per_label, a.per_signer)}
        else:
            # download sign by sign while workers process what is already on disk
            for spec in a.items:
                # keep few downloaded-but-unprocessed videos on disk (each ~5 MB)
                while sum(not f.done() for f in futs) > a.max_pending:
                    time.sleep(2)
                try:
                    for j in popsign_stream(spec, a.split, a.per_label, a.per_signer, a.max_mb * 1_000_000):
                        futs[ex.submit(run_job, j)] = j
                except Exception as e:
                    print(f'{spec}: FAILED {e}', flush=True)
        jobs = list(futs.values())
        print(f'{len(jobs)} videos to process', flush=True)
        for fut in cf.as_completed(futs):
            j = futs[fut]
            done += 1
            try:
                vid, msg = fut.result()
                print(f'[{done}/{len(jobs)}] {j["label"]} {vid}: {msg}', flush=True)
            except Exception as e:  # keep going; report at the end
                print(f'[{done}/{len(jobs)}] {j["label"]} {j["id"]}: FAILED {e}', flush=True)


if __name__ == '__main__':
    sys.exit(main())
