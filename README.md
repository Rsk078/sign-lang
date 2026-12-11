# SignBridge (POC)

A sign language platform for **ASL** (American) and **ISL** (Indian): a sign library organised like a classroom reference chart, live recognition from the webcam, practice with scoring, and translation into English, Hindi and 15 other languages for meetings and interviews.

Recognition works **out of the box** from openly licensed sign-language datasets. No manual recording is needed for the signs those datasets cover.

## Run

```bash
npm install
cp .env.example .env    # optional: add ANTHROPIC_API_KEY for fluent sentences
npm start               # http://localhost:5178
```

Allow camera access (Chrome or Edge). Sit so your **shoulders and hands are in view**. Sign one word at a time: raise your hands, sign, then lower them. For letters and numbers, hold the handshape still for about a second.

## What's in it

| Tab | What it does |
|---|---|
| **Library** | Every sign by category: Alphabet, Numbers, Colours, Personal pronouns, Possessives, Question words, Days & time, Greetings, Everyday words. Each card shows the meaning (English + Hindi) and whether it is recognized. Click for an animated reference (skeleton from a real recording), practice, or recording. |
| **Translate** | Live signs → sentence → translation (Claude, or word-by-word offline) → speech. Fingerspelled letters join into words. Running transcript. **Caption mode** for screen-sharing in Meet/Zoom/Teams. |
| **Learn** | Pick a sign, watch the reference, do it; your attempt is scored. |
| **Teach** | Optional: add your own recordings for anything not covered. |

## Coverage

Signs recognized out of the box, by category (✓ = all):

| Category | ASL (97 of 127) | ISL (113 of 137) |
|---|---|---|
| Alphabet | ✓ A–Z | ✓ A–Z |
| Numbers | 0–9 (missing 10–20) | 1–9 (missing 0, 10–20) |
| Colours | 8/10 (missing purple, gray) | ✓ 11 |
| Personal pronouns | he/she/it, we/us, yourself (missing I/me, you, they) | ✓ 8 |
| Possessives | my/mine (missing your, his/her, our, their) | none |
| Question words | ✓ who, what, where, when, why, how, many, which | none |
| Days & time | today, tomorrow, yesterday, morning, night, day, time, now, later (missing weekdays) | ✓ weekdays, today, tomorrow, yesterday, morning…night, week, month, year, hour, minute, time |
| Greetings & meetings | 22/25: hello, hi, fine, nice, friend, like, want, need, think, work, more, stop, finish, … (missing sorry, name, understand) | 18/19 (missing no) |
| Everyday words | 10 (eat/food, drink, water, home, man, teacher, doctor, happy, sad, phone) | 21 (food, water, house, teacher, man, woman, …) |

The gaps are signs for which no openly licensed recordings exist; PopSign v2.1's 562-word list was checked and has none of them. The sources that do have them are either non-commercial only (ASL Citizen, WLASL) or forbid reproduction (the ISLRTC dictionary). Those signs show "No open data yet" in the Library and can be recorded in Teach.

## Data sources and licences

| Dataset | Used for | Licence |
|---|---|---|
| [INCLUDE](https://zenodo.org/records/4010759) (Sridhar et al., AI4Bharat / IIT Madras, ACM MM 2020) | ISL words: colours, pronouns, days & time, greetings | CC BY 4.0 |
| [Dataset of Common phrases in ISL](https://data.mendeley.com/datasets/y8vg69brn2) (Mendeley Data) | ISL words: sorry, please, yes, no, understand, namaste, good, bad, deaf and 30 more | CC BY 4.0 |
| [Indian Sign Language Dataset](https://data.mendeley.com/datasets/yx7kdssfjp/1) (Mendeley Data) | ISL alphabet A–Z, numbers 1–9 | CC BY 4.0 |
| [PopSign ASL v1.0](https://signdata.cc.gatech.edu/view/datasets/popsign_v1_0/) (Starner et al., Georgia Tech & DPAN, NeurIPS 2023) | ASL words: colours, pronouns, question words, greetings | CC BY 4.0 |
| [PopSign ASL v2.1](https://signdata.cc.gatech.edu/view/datasets/popsign_v2_1/) (Georgia Tech & DPAN) | ASL: what, when, how, today, help, bye, good, bad, and 30 meeting / time / everyday words (which, hi, fine, friend, want, need, morning, now, water, home, …) | CC BY 4.0 |
| [ASLNow! fingerspelling](https://huggingface.co/datasets/sid220/asl-now-fingerspelling) | ASL alphabet A–Z | MIT |
| [Sign Language Digits Dataset](https://github.com/ardamavi/Sign-Language-Digits-Dataset) (Mavi 2020, 218 people) | ASL number handshapes 0–9 | Apache-2.0 |
| Wikimedia Commons (wpclipart.com) | ASL alphabet drawings | Public domain |
| Google MediaPipe | Hand, pose and gesture models | Apache-2.0 |

Only landmarks (hand and shoulder coordinates) derived from these are bundled (`public/data/*.json`); no videos or photos are stored. All licences above allow commercial use with attribution; the credits are shown in the Library.

**Not used:**
- The ISLRTC dictionary: its terms forbid reproduction without permission.
- ASL Citizen: its licence is non-commercial research only.
- Several Hugging Face image sets: they state no licence.

## How recognition works

```
camera ─▶ MediaPipe hands (21 pts × 2) + pose (shoulders) ─▶ sign segment ─┬─ moving: DTW nearest-neighbour vs. word templates
                                                             (hands up →   └─ held still: handshape nearest-neighbour (letters, numbers)
                                                              down / hold)
```

- **Segmenting**: a sign starts when a hand comes above the waist; it ends when the hands drop, or after a one-second hold. Still frames at both ends are trimmed, so hands resting in view don't count as part of the sign.
- **Word signs**: each hand's shape (wrist-relative, palm-scaled) plus its position relative to the shoulders, over 16 time steps. Signers of different sizes and camera distances match. Left-handed signers and mirrored videos are flipped to a canonical form using the hand's chirality.
- **Letters / numbers**: a single held frame. It uses both hands' shapes with orientation kept (H vs U, G vs Q), plus the second hand's offset (ISL letters are mostly two-handed). Matching also checks against the mirrored hand.
- `public/js/features.js` and `public/js/classifier.js` are shared by the browser and the Node build/eval scripts, so dataset videos are processed exactly like live video.

## Accuracy

Measured with `npm run data:eval` and the browser test, on recordings that were not used as templates:

| | Classes | Top-1 | Top-3 | Notes |
|---|---|---|---|---|
| ASL word signs | 61 | ~60% | – | Separate leave-one-signer-out run over all 4,122 usable PopSign videos (word classifier alone). `npm run data:eval` uses one held-out split of 1,003 videos and prints 56% top-1 / 77% top-3. Badged **Beta**; see below. |
| ASL letters + numbers | 36 | 91% | 99% | Most errors are handshapes that are identical in ASL (0/O, F/9, 6/W). |
| ISL word signs | 78 | 87% | 94% | Held-out videos; signers may overlap with the templates. Signs only in the small phrase set are badged **Beta**: that set matches INCLUDE poorly, so it is used only for signs INCLUDE lacks. |
| ISL letters + numbers | 35 | 98% | 98% | Optimistic: the photos are frames from few recording sessions. |

**What a user sees** (word vs. held handshape, default settings, held-out word recordings):

| | Right | Wrong | "Not recognized" |
|---|---|---|---|
| ISL words | 73% | 2.5% | 25% |
| ASL words | 44% | 16% | 40% |

ISL: held-out videos from `npm run data:eval`. ASL: the leave-one-signer-out run above, word classifier only. The eval script's single held-out split for ASL (1,003 videos) gives 41% / 21% / 38%. Fewer than 1 in 300 word signs were read as a letter or number.

**"No match" rule:** a sign is accepted if it is close enough to its templates, or up to 3× farther when it beats the runner-up by 25%. The second part helps a new signer whose setup differs from the datasets'. Default strictness is 1.0 for every recognizer; the Teach slider scales it.

**ASL word signs** improve with data and get harder with more words.
- Data: every word has 53–120 PopSign videos from 18–58 signers; the build keeps up to 64 per word. Raising 17 of the first 32 words from 7–28 videos to 73–86 cut wrong answers from 19% to 11% (same test videos).
- Vocabulary: going from 32 to 61 words lowered accuracy on the original 32 from 68% to 60% top-1, and wrong answers rose from 11% to 16%. The 30 new words score about the same (61% top-1).
- EAT and FOOD are one ASL sign (FOOD is sometimes doubled), so they are one word, eat/food. WANT and WHICH are the weakest (34% top-1; WHAT is often read as WANT), but dropping them improved the rest by only 1 point, so they stay.
- To go back to 32 words, list the 30 new folder names (`data/raw/asl/<LABEL>`) in `EXCLUDE` in `tools/templates.mjs` remove the added words from the ASL lists in `CATEGORIES` in `public/js/vocab.js` (or they show as "No open data yet"), and run `npm run data:build` (no download).

ASL stays **Beta**: fewer than 1 in 2 signs is recognized, versus 3 in 4 for ISL.

End-to-end in the browser (real MediaPipe JS, live segmenter, classifier, translation):
- Two unseen INCLUDE videos were recognized as RED and BLUE and translated to Hindi.
- Unseen ISL letter photos were recognized as B, L and W.
- Google's test photos were recognized as S (fist), 1 and 2/V.
- Unseen ASL videos from a signer not in the data: TODAY ranks second (behind NOW), HELP third (behind YOURSELF and WHICH), and WHAT is far down. All three are "not recognized": that signer is far from every template and the runner-up is close.

Webcam accuracy for a new signer has not been measured.

## Rebuilding the data

```bash
# .venv is only needed for fetching data (~700 MB); delete it when you're done, the app doesn't use it
uv venv --python 3.12 .venv && uv pip install --python .venv/bin/python mediapipe==0.10.21 opencv-python-headless numpy
# Google models into models/: gesture_recognizer.task, pose_landmarker_lite.task (storage.googleapis.com/mediapipe-models/...)

# word signs (videos are streamed, landmarks kept, videos deleted; at most --max-pending, default 40, wait on disk)
.venv/bin/python tools/extract.py include Colours_1of2.zip Colours_2of2.zip Pronouns_1of2.zip Pronouns_2of2.zip \
  Days_and_Time_1of3.zip Days_and_Time_2of3.zip Greetings_1of2.zip Greetings_2of2.zip --per-label 10 --workers 6
.venv/bin/python tools/extract.py popsign red orange yellow green blue brown white black who where why many \
  minemy:MY-MINE hesheit:HE-SHE-IT weus:WE-US yourself hello thankyou:THANK-YOU please yes no tomorrow yesterday wait \
  --split train --per-label 70 --per-signer 6 --max-mb 400
.venv/bin/python tools/extract.py popsign21 what when how today help bye good bad \
  morning night time now later day which hi fine nice friend finish more stop work like wantto:WANT needneedto:NEED think \
  food water eat drink home man teacher doctor happy sad callonphone:PHONE --split train --per-label 60 --per-signer 3 --workers 8

# letters / numbers / ISL phrases (download the dataset first; tools/fetch.py resumes broken downloads)
.venv/bin/python tools/extract_static.py aslnow  <asl-now-fingerspelling clone>
.venv/bin/python tools/extract_static.py images asl sl-digits <Sign-Language-Digits-Dataset>/Dataset --per-label 120 --upscale
.venv/bin/python tools/extract_static.py images isl isl-mendeley <unzipped ISL.zip>/data --per-label 60
.venv/bin/python tools/extract_static.py phrases <unzipped phrases zip>/MP_Data

npm run data:eval     # held-out accuracy
npm run data:build    # writes public/data/templates-*.json and static-*.json
```

**Testing without a camera:** put a signing video in `public/test/` (gitignored) and run `await signbridge.replay('/test/clip.mp4')` in the browser console. It feeds the video through the live pipeline frame by frame (tracking → segmenting → recognition → sentence → translation).

## Limits

- Isolated signs, one at a time. Continuous signing and facial grammar are not recognized.
- Signs without openly licensed data are listed in the Library as "No open data yet" (see Coverage).
- Accuracy above is measured on dataset recordings; webcam accuracy for a new signer is not measured.
- Word signs read as letters are measured (rare); a held letter read as a word sign is not, as there is no test data for it.
- Matching one ASL sign against 3,713 templates takes about 0.1 s in the browser.
- Translation with Claude needs `ANTHROPIC_API_KEY`; without it, translation is word-by-word English/Hindi.
- Browsers may block auto-spoken results until you've clicked in the page once.
