/* Companion's brain: turns text into a "meaning fingerprint" (384 numbers) with the
   all-MiniLM-L6-v2 model, entirely on this device. Runs in the background so the app stays responsive. */
'use strict';
importScripts('ort.wasm.min.js');
ort.env.wasm.wasmPaths = self.location.href.replace(/[^/]*$/, '');
ort.env.wasm.numThreads = 1;

const MAX_TOKENS = 256;
let session = null, vocab = null, ready = null;

async function init() {
  const [vocabText, model] = await Promise.all([
    fetch('vocab.txt').then((r) => { if (!r.ok) throw new Error('vocab.txt missing'); return r.text(); }),
    fetch('minilm.onnx').then((r) => { if (!r.ok) throw new Error('minilm.onnx missing'); return r.arrayBuffer(); }),
  ]);
  vocab = new Map(); vocabText.split('\n').forEach((w, i) => { if (w) vocab.set(w.replace(/\r$/, ''), i); });
  session = await ort.InferenceSession.create(new Uint8Array(model), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
}

/* BERT tokenizer (lower-case, accents removed, punctuation split, WordPiece) */
const isPunct = (ch) => { const c = ch.codePointAt(0); return (c >= 33 && c <= 47) || (c >= 58 && c <= 64) || (c >= 91 && c <= 96) || (c >= 123 && c <= 126) || /\p{P}/u.test(ch); };
const isCJK = (c) => (c >= 0x4E00 && c <= 0x9FFF) || (c >= 0x3400 && c <= 0x4DBF) || (c >= 0x20000 && c <= 0x2A6DF) || (c >= 0xF900 && c <= 0xFAFF);
function basicTokens(text) {
  let t = '';
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if (c === 0 || c === 0xFFFD || (/\p{Cc}/u.test(ch) && !/\s/.test(ch))) continue;
    t += isCJK(c) ? ` ${ch} ` : (/\s/.test(ch) ? ' ' : ch);
  }
  t = t.toLowerCase().normalize('NFD').replace(/\p{Mn}/gu, '');
  const out = [];
  for (const word of t.split(' ')) {
    if (!word) continue;
    let cur = '';
    for (const ch of word) { if (isPunct(ch)) { if (cur) out.push(cur); out.push(ch); cur = ''; } else cur += ch; }
    if (cur) out.push(cur);
  }
  return out;
}
function wordPiece(word) {
  if (word.length > 100) return [vocab.get('[UNK]')];
  const ids = []; let start = 0;
  while (start < word.length) {
    let end = word.length, id = null;
    while (start < end) {
      const piece = (start > 0 ? '##' : '') + word.slice(start, end);
      if (vocab.has(piece)) { id = vocab.get(piece); break; }
      end--;
    }
    if (id === null) return [vocab.get('[UNK]')];
    ids.push(id); start = end;
  }
  return ids;
}
function encode(text) {
  const ids = [vocab.get('[CLS]')];
  for (const w of basicTokens(text)) { for (const id of wordPiece(w)) { if (ids.length >= MAX_TOKENS - 1) break; ids.push(id); } if (ids.length >= MAX_TOKENS - 1) break; }
  ids.push(vocab.get('[SEP]'));
  return ids;
}

async function embed(texts) {
  const out = [];
  for (let i = 0; i < texts.length; i += 8) {
    const batch = texts.slice(i, i + 8).map(encode);
    const len = Math.max(...batch.map((b) => b.length));
    const n = batch.length;
    const ids = new BigInt64Array(n * len), mask = new BigInt64Array(n * len), types = new BigInt64Array(n * len);
    batch.forEach((b, r) => b.forEach((id, j) => { ids[r * len + j] = BigInt(id); mask[r * len + j] = 1n; }));
    const feeds = {
      input_ids: new ort.Tensor('int64', ids, [n, len]),
      attention_mask: new ort.Tensor('int64', mask, [n, len]),
    };
    if (session.inputNames.includes('token_type_ids')) feeds.token_type_ids = new ort.Tensor('int64', types, [n, len]);
    const res = await session.run(feeds);
    const hidden = res[session.outputNames[0]].data; const dim = hidden.length / (n * len);
    for (let r = 0; r < n; r++) {
      const v = new Float32Array(dim); const count = batch[r].length;
      for (let j = 0; j < count; j++) for (let d = 0; d < dim; d++) v[d] += hidden[(r * len + j) * dim + d];
      let norm = 0; for (let d = 0; d < dim; d++) { v[d] /= count; norm += v[d] * v[d]; }
      norm = Math.sqrt(norm) || 1; for (let d = 0; d < dim; d++) v[d] /= norm;
      out.push(v);
    }
  }
  return out;
}

self.onmessage = async (e) => {
  const { id, type, texts } = e.data;
  try {
    if (!ready) ready = init();
    await ready;
    if (type === 'init') return self.postMessage({ id, ok: true });
    const vectors = await embed(texts);
    self.postMessage({ id, ok: true, vectors }, vectors.map((v) => v.buffer));
  } catch (err) {
    ready = null;
    self.postMessage({ id, ok: false, error: String(err && err.message || err) });
  }
};
