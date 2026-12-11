#!/usr/bin/env python3
"""Resumable download (HTTP Range) with retries: python tools/fetch.py <url> <out-file>"""
import os
import sys
import time
import urllib.request

UA = 'SignBridge-POC/0.1 (landmark extraction for research prototype)'


def fetch(url, out):
    for attempt in range(30):
        have = os.path.getsize(out) if os.path.exists(out) else 0
        try:
            req = urllib.request.Request(url, headers={'User-Agent': UA, 'Range': f'bytes={have}-'})
            with urllib.request.urlopen(req, timeout=60) as r:
                total = r.headers.get('Content-Range', '').split('/')[-1]
                if r.status == 200 and have:  # server ignored the range: start over
                    have = 0
                    open(out, 'wb').close()
                with open(out, 'ab') as f:
                    while chunk := r.read(1 << 20):
                        f.write(chunk)
            size = os.path.getsize(out)
            if total.isdigit() and size < int(total):
                raise IOError(f'short: {size}/{total}')
            print(f'done: {out} ({size} bytes)', flush=True)
            return
        except Exception as e:  # network hiccups: resume from where we are
            if 'HTTP Error 416' in str(e):
                print(f'done: {out} (already complete)', flush=True)
                return
            print(f'retry {attempt + 1}: {e}', flush=True)
            time.sleep(min(60, 5 * (attempt + 1)))
    raise SystemExit('download failed')


if __name__ == '__main__':
    fetch(sys.argv[1], sys.argv[2])
