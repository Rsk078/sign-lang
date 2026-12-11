// SignBridge POC server: serves the web app, stores per-language sign datasets,
// and turns recognized sign glosses into natural sentences with Claude.
import express from 'express';
import compression from 'compression';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';

const here = path.dirname(fileURLToPath(import.meta.url));
try {
  process.loadEnvFile(path.join(here, '.env'));
} catch {
  // no .env: run without the LLM (offline word-by-word translation)
}

const PORT = Number(process.env.PORT) || 5178;
const DATA_DIR = path.join(here, 'data');
const SIGN_LANGS = new Set(['asl', 'isl']);
const MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5-5';
const hasLLM = Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
const anthropic = hasLLM ? new Anthropic() : null;

// Google's MediaPipe sample images, proxied so the browser can use them without CORS issues.
const TEST_ASSETS = new Set(['thumb_up.jpg', 'victory.jpg', 'pointing_up.jpg', 'fist.jpg']);

const app = express();
app.use(compression()); // the sign template files are large, very compressible JSON
app.use(express.json({ limit: '30mb' }));
app.use(express.static(path.join(here, 'public')));
app.use('/vendor/mediapipe', express.static(path.join(here, 'node_modules/@mediapipe/tasks-vision')));

app.get('/api/status', (_req, res) => {
  res.json({ llm: hasLLM, model: hasLLM ? MODEL : null });
});

// ---------- datasets (recorded sign samples) ----------

function datasetPath(lang) {
  if (!SIGN_LANGS.has(lang)) return null;
  return path.join(DATA_DIR, `${lang}.json`);
}

app.get('/api/dataset/:lang', async (req, res) => {
  const file = datasetPath(req.params.lang);
  if (!file) return res.status(400).json({ error: 'unknown sign language' });
  try {
    res.type('json').send(await fs.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return res.json({ version: 1, samples: [] });
    throw err;
  }
});

app.put('/api/dataset/:lang', async (req, res) => {
  const file = datasetPath(req.params.lang);
  if (!file) return res.status(400).json({ error: 'unknown sign language' });
  const { samples, T, D, version } = req.body ?? {};
  if (!Array.isArray(samples) || !Number.isInteger(T) || !Number.isInteger(D)) {
    return res.status(400).json({ error: 'expected { T, D, samples: [] }' });
  }
  for (const s of samples) {
    const okLabel = typeof s?.label === 'string' && s.label.length > 0 && s.label.length <= 40;
    const okClip = Array.isArray(s?.clip) && s.clip.length === T * D && s.clip.every(Number.isFinite);
    if (!okLabel || !okClip) return res.status(400).json({ error: 'bad sample' });
  }
  await fs.mkdir(DATA_DIR, { recursive: true });
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, JSON.stringify({ version: Number.isInteger(version) ? version : 1, T, D, samples }));
  await fs.rename(tmp, file);
  res.json({ ok: true, count: samples.length });
});

// ---------- translation ----------

const SYSTEM_PROMPT = `You turn sign-language glosses into natural written language for live captions in meetings and interviews.

The input lists glosses recognized from a signer, in order. Each gloss is an uppercase English word for a sign (multi-word signs are joined with hyphens, like THANK-YOU). Single letters are fingerspelling: join consecutive letters into one word, usually a name or a term.

Sign languages drop articles, copulas and verb endings and have their own word order (Indian Sign Language is often subject-object-verb with question words at the end; American Sign Language often topicalizes). Rebuild one fluent sentence, or two short ones, that keeps the signer's meaning, written in first person as the signer speaking. Do not add facts the glosses don't imply. When the glosses are ambiguous, pick the most likely meaning for a conversation in a meeting or job interview. Recognition can produce a stray or repeated gloss; drop it if it clearly doesn't fit.

Reply with only the sentence in the requested target language, in that language's usual script. No quotes, notes or explanations.`;

app.post('/api/translate', async (req, res) => {
  const { glosses, signLang, target } = req.body ?? {};
  if (!Array.isArray(glosses) || glosses.length === 0 || glosses.length > 60 ||
      !glosses.every((g) => typeof g === 'string' && g.length <= 40)) {
    return res.status(400).json({ error: 'expected glosses: string[]' });
  }
  if (!anthropic) return res.status(503).json({ error: 'no_llm' });

  const signName = signLang === 'isl' ? 'Indian Sign Language (ISL)' : 'American Sign Language (ASL)';
  const targetName = typeof target === 'string' && target.length <= 40 ? target : 'English';
  try {
    const response = await anthropic.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low' },
      system: SYSTEM_PROMPT,
      messages: [{
        role: 'user',
        content: `Sign language: ${signName}\nTarget language: ${targetName}\nGlosses: ${glosses.join(' ')}`,
      }],
    });
    if (response.stop_reason === 'refusal') {
      return res.status(422).json({ error: 'refused' });
    }
    const text = response.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('')
      .trim();
    if (!text) return res.status(502).json({ error: 'empty' });
    res.json({ text, source: 'llm', model: response.model });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) {
      console.error('[translate] auth failed: check ANTHROPIC_API_KEY in .env');
      return res.status(503).json({ error: 'llm_auth' });
    }
    if (err instanceof Anthropic.RateLimitError) {
      return res.status(429).json({ error: 'rate_limited' });
    }
    if (err instanceof Anthropic.APIError) {
      console.error('[translate] API error', err.status, err.message);
      return res.status(502).json({ error: 'llm_error' });
    }
    console.error('[translate] failed', err);
    return res.status(502).json({ error: 'llm_unreachable' });
  }
});

// ---------- test images (dev/verification without a webcam) ----------

app.get('/test-assets/:name', async (req, res) => {
  const { name } = req.params;
  if (!TEST_ASSETS.has(name)) return res.status(404).end();
  const upstream = await fetch(`https://storage.googleapis.com/mediapipe-assets/${name}`);
  if (!upstream.ok) return res.status(502).end();
  res.type(upstream.headers.get('content-type') || 'image/jpeg');
  res.set('Cache-Control', 'public, max-age=86400');
  res.send(Buffer.from(await upstream.arrayBuffer()));
});

app.listen(PORT, () => {
  console.log(`SignBridge running at http://localhost:${PORT}`);
  console.log(hasLLM
    ? `Translation: Claude (${MODEL})`
    : 'Translation: offline word-by-word (add ANTHROPIC_API_KEY to .env for fluent sentences)');
});
