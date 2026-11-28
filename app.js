/* Companion, Phase 1 — personal offline knowledge library */
'use strict';

const APP_VERSION = '1.0.0';
const TARGET_CHUNK = 1200;   // characters per section piece
const MAX_CHUNK = 2000;

/* ---------------- Utilities ---------------- */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
function toast(msg, ms = 2600) {
  const t = document.createElement('div');
  t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
  document.body.appendChild(t); setTimeout(() => t.remove(), ms);
}
function loadScript(src) {
  return new Promise((res, rej) => {
    if (document.querySelector(`script[src="${src}"]`)) return res();
    const s = document.createElement('script'); s.src = src; s.onload = res;
    s.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(s);
  });
}
const titleCase = (s) => s.replace(/\b\p{L}/gu, (c) => c.toUpperCase());

/* ---------------- Words: stop words, simple stemming ---------------- */
const STOP = new Set(('a an and are as at be been but by can could did do does for from had has have he her his how i if in into is it its ' +
  'me my no not of on or our she so such than that the their them then there these they this those to too us was we were what when where ' +
  'which while who whom why will with would you your about above after again all also am any because before being below between both ' +
  'during each few further here just more most must only other over own same should some through under until up very off out once ' +
  'shall may might upon onto via per etc eg ie one two').split(' '));

function stem(w) {
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 4 && w.endsWith('es') && /(ss|sh|ch|x|z)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) return w.slice(0, -1);
  return w;
}
function processTerm(term) {
  const w = term.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[’']s$/, '');
  if (!w || STOP.has(w)) return null;
  return stem(w);
}
const WORD_RE = /[\p{L}\p{N}][\p{L}\p{N}'’\-]*[\p{L}\p{N}]|[\p{L}\p{N}]/gu;
function tokenize(text) { return text.match(WORD_RE) || []; }

/* ---------------- Storage (IndexedDB) ---------------- */
let db;
const docs = new Map();    // id -> {id,title,topic,type,added,sections,chars,keywords}
const chunks = new Map();  // id -> {id,docId,docTitle,topic,heading,text,order,page}
let index;

function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('companion', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('docs')) d.createObjectStore('docs', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('chunks')) d.createObjectStore('chunks', { keyPath: 'id' }).createIndex('docId', 'docId');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
function getAll(store) {
  return new Promise((res, rej) => {
    const r = db.transaction(store).objectStore(store).getAll();
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
function write(fn) {
  return new Promise((res, rej) => {
    const t = db.transaction(['docs', 'chunks'], 'readwrite');
    fn(t.objectStore('docs'), t.objectStore('chunks'));
    t.oncomplete = () => res(); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error('Save was interrupted'));
  });
}

/* ---------------- Search index ---------------- */
function newIndex() {
  return new MiniSearch({
    fields: ['heading', 'text', 'docTitle', 'topic'],
    idField: 'id',
    processTerm,
    searchOptions: {
      boost: { heading: 2.5, docTitle: 1.6, topic: 1.6, text: 1 },
      fuzzy: (t) => (t.length >= 11 ? 2 : t.length >= 4 ? 1 : false),
      prefix: (t) => t.length >= 3,
      combineWith: 'OR',
    },
  });
}
const indexable = (c) => ({ id: c.id, heading: c.heading, text: c.text, docTitle: c.docTitle, topic: c.topic });

/* ---------------- Text to sections ---------------- */
function splitLong(paragraph) {
  if (paragraph.length <= MAX_CHUNK) return [paragraph];
  const sentences = paragraph.match(/[^.!?]+[.!?]+["’”)]*\s*|[^.!?]+$/g) || [paragraph];
  const out = []; let cur = '';
  for (const s of sentences) {
    if ((cur + s).length > TARGET_CHUNK && cur) { out.push(cur.trim()); cur = ''; }
    if (s.length > MAX_CHUNK) { for (let i = 0; i < s.length; i += TARGET_CHUNK) out.push(s.slice(i, i + TARGET_CHUNK)); continue; }
    cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
/* blocks: [{type:'h'|'p', text, page}] -> sections [{heading,text,page}] */
function blocksToSections(blocks, fallbackHeading) {
  const sections = [];
  let heading = fallbackHeading, paras = [], page = null, part = 0;
  const flush = () => {
    if (!paras.length) return;
    let buf = [], len = 0, start = paras[0].page;
    const push = () => {
      if (!buf.length) return;
      sections.push({ heading: part ? `${heading} (continued)` : heading, text: buf.join('\n\n'), page: start });
      part++; buf = []; len = 0;
    };
    for (const p of paras) {
      for (const piece of splitLong(p.text)) {
        if (len + piece.length > TARGET_CHUNK && buf.length) { push(); start = p.page; }
        buf.push(piece); len += piece.length + 2;
      }
    }
    push(); paras = [];
  };
  for (const b of blocks) {
    const text = b.text.replace(/[ \t\u00a0]+/g, ' ').trim();
    if (!text) continue;
    if (b.type === 'h') { flush(); heading = text.slice(0, 140); part = 0; page = b.page; }
    else paras.push({ text, page: b.page ?? page });
  }
  flush();
  return sections;
}

function textToBlocks(raw) {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const blocks = []; let para = [];
  const endPara = () => { if (para.length) { blocks.push({ type: 'p', text: para.join('\n') }); para = []; } };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trimEnd();
    const md = line.match(/^\s{0,3}#{1,6}\s+(.+)/);
    const prevBlank = i === 0 || !lines[i - 1].trim();
    const nextBlank = i === lines.length - 1 || !lines[i + 1].trim();
    const capsHeading = prevBlank && nextBlank && line.length > 3 && line.length < 70 && /\p{L}/u.test(line) && line === line.toUpperCase();
    if (md || capsHeading) { endPara(); blocks.push({ type: 'h', text: (md ? md[1] : titleCase(line.toLowerCase())).trim() }); }
    else if (!line.trim()) endPara();
    else para.push(line.trim());
  }
  endPara();
  return blocks;
}

async function readPdf(file) {
  await loadScript('pdf.min.js');
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'pdf.worker.min.js';
  const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
  let title = '';
  try { const meta = await pdf.getMetadata(); title = (meta.info && meta.info.Title || '').trim(); } catch (_) {}
  const lines = []; // {text,size,y,page,gapBefore}
  for (let p = 1; p <= pdf.numPages; p++) {
    setStatus(`Reading ${file.name}: page ${p} of ${pdf.numPages}`);
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    let cur = null;
    const endLine = () => { if (cur && cur.text.trim()) lines.push(cur); cur = null; };
    for (const it of tc.items) {
      if (typeof it.str !== 'string') continue;
      const size = Math.round(Math.hypot(it.transform[2], it.transform[3]) * 10) / 10 || 10;
      const y = it.transform[5];
      if (cur && Math.abs(y - cur.y) > Math.max(cur.size, size) * 0.6) endLine();
      if (!cur) cur = { text: '', size, y, page: p, prevY: lines.length && lines[lines.length - 1].page === p ? lines[lines.length - 1].y : null };
      cur.text += it.str; cur.size = Math.max(cur.size, it.str.trim() ? size : 0);
      if (it.hasEOL) endLine();
    }
    endLine();
    page.cleanup();
  }
  if (!lines.length) throw new Error('This PDF has no readable text. It may be scanned pages (pictures), which Companion can’t read yet.');
  // body text size = most common size, weighted by characters
  const weight = new Map();
  for (const l of lines) weight.set(l.size, (weight.get(l.size) || 0) + l.text.length);
  const body = [...weight.entries()].sort((a, b) => b[1] - a[1])[0][0];
  // repeated header/footer lines (same text on many pages) are dropped
  const freq = new Map();
  for (const l of lines) { const k = l.text.trim().toLowerCase().replace(/\d+/g, '#'); freq.set(k, (freq.get(k) || 0) + 1); }
  const pages = pdf.numPages;
  const blocks = []; let para = null;
  for (const l of lines) {
    const t = l.text.replace(/\s+/g, ' ').trim();
    const key = t.toLowerCase().replace(/\d+/g, '#');
    if (pages >= 3 && freq.get(key) >= Math.max(3, pages * 0.5) && t.length < 90) continue;
    if (/^\d{1,4}$/.test(t)) continue; // bare page numbers
    const isHeading = l.size >= body * 1.15 && t.length < 120 && /\p{L}/u.test(t) && !/[.,;:]$/.test(t);
    const gap = l.prevY != null ? Math.abs(l.prevY - l.y) : 0;
    if (isHeading) {
      if (para) { blocks.push(para); para = null; }
      const last = blocks[blocks.length - 1];
      if (last && last.type === 'h' && last.page === l.page && last.text.length + t.length < 120) last.text += ' ' + t; // multi-line heading
      else blocks.push({ type: 'h', text: t, page: l.page });
      continue;
    }
    if (para && (gap > body * 1.9 || l.page !== para.page && /[.!?:]["’”)]?$/.test(para.text))) { blocks.push(para); para = null; }
    if (!para) para = { type: 'p', text: t, page: l.page };
    else if (/[A-Za-z]-$/.test(para.text) && /^\p{Ll}/u.test(t)) para.text = para.text.slice(0, -1) + t; // join hyphenated word
    else para.text += ' ' + t;
  }
  if (para) blocks.push(para);
  const avgChars = lines.reduce((n, l) => n + l.text.length, 0) / pages;
  return { title, blocks, warning: avgChars < 40 ? 'Very little text was found. Some pages may be scanned pictures, which can’t be read yet.' : '' };
}

async function readDocx(file) {
  await loadScript('mammoth.browser.min.js');
  const { value: html } = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() }, { styleMap: ["p[style-name='Title'] => h1:fresh"] });
  const dom = new DOMParser().parseFromString(html, 'text/html');
  const blocks = [];
  for (const el of dom.body.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,tr')) {
    if (el.tagName === 'P' && el.closest('li,td,th')) continue;
    if (el.tagName === 'TR') {
      const cells = [...el.children].map((c) => c.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean);
      if (cells.length) blocks.push({ type: 'p', text: cells.join(' | ') });
    } else if (el.tagName === 'LI') {
      const c = el.cloneNode(true); c.querySelectorAll('ul,ol').forEach((n) => n.remove());
      blocks.push({ type: 'p', text: '• ' + c.textContent.trim() });
    } else {
      blocks.push({ type: /^H\d$/.test(el.tagName) ? 'h' : 'p', text: el.textContent });
    }
  }
  // Merge consecutive bullet points into one paragraph so lists stay together
  const merged = [];
  for (const b of blocks) {
    const last = merged[merged.length - 1];
    if (b.type === 'p' && b.text.startsWith('• ') && last && last.type === 'p' && last.text.startsWith('• ')) last.text += '\n' + b.text;
    else merged.push({ ...b });
  }
  const firstHeading = merged[0] && merged[0].type === 'h' ? merged[0].text.trim() : '';
  return { title: firstHeading, blocks: merged, warning: '' };
}

/* ---------------- Keywords and topic suggestions ---------------- */
function docFrequency() {
  const df = new Map();
  for (const d of docs.values()) for (const k of d.keywords || []) df.set(k, (df.get(k) || 0) + 1);
  return df;
}
const NUMBER_WORDS = new Set('zero three four five six seven eight nine ten hundred thousand million first second third also using used use make made like well new however therefore example figure page chapter section table'.split(' '));
function keywordsFor(sections, n = 8, title = '') {
  const tf = new Map(); const display = new Map();
  for (const tok of tokenize(title)) { const k = processTerm(tok); if (k && k.length >= 3 && !NUMBER_WORDS.has(k)) { tf.set(k, (tf.get(k) || 0) + 6); display.set(k, tok.toLowerCase()); } }
  for (const s of sections) {
    for (const [i, w] of [s.heading, s.text].entries()) {
      for (const tok of tokenize(w)) {
        if (tok.length < 3 || /^\d/.test(tok)) continue;
        const k = processTerm(tok); if (!k || k.length < 3 || NUMBER_WORDS.has(k)) continue;
        tf.set(k, (tf.get(k) || 0) + (i === 0 ? 3 : 1));
        if (!display.has(k)) display.set(k, tok.toLowerCase());
      }
    }
  }
  const df = docFrequency(); const N = docs.size + 1;
  return [...tf.entries()]
    .map(([k, f]) => [k, Math.log(1 + f) * Math.log((N + 1) / ((df.get(k) || 0) + 1) + 1)])
    .sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => display.get(k));
}
function topics() {
  const m = new Map();
  for (const d of docs.values()) m.set(d.topic, (m.get(d.topic) || 0) + 1);
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}
function suggestTopic(keywords) {
  const mine = new Set(keywords.map(processTerm));
  let best = null, bestScore = 0;
  const per = new Map();
  for (const d of docs.values()) {
    const s = per.get(d.topic) || new Set();
    for (const k of d.keywords || []) s.add(processTerm(k));
    per.set(d.topic, s);
  }
  for (const [t, set] of per) {
    let shared = 0; for (const k of mine) if (set.has(k)) shared++;
    if (processTerm(t) && mine.has(processTerm(t))) shared += 2;
    if (shared > bestScore) { bestScore = shared; best = t; }
  }
  if (best && bestScore >= 2) return best;
  return keywords[0] ? titleCase(keywords[0]) : 'General';
}

/* ---------------- Saving and deleting ---------------- */
async function persistStorage() {
  try { if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) await navigator.storage.persist(); } catch (_) {}
}
async function saveDoc({ title, topic, type, sections, keywords }) {
  const doc = { id: uid(), title: title.trim() || 'Untitled', topic: (topic || '').trim() || 'General', type, added: Date.now(), sections: sections.length, chars: sections.reduce((n, s) => n + s.text.length, 0), keywords };
  const cs = sections.map((s, i) => ({ id: uid(), docId: doc.id, docTitle: doc.title, topic: doc.topic, heading: s.heading, text: s.text, order: i, page: s.page ?? null }));
  await write((D, C) => { D.put(doc); cs.forEach((c) => C.put(c)); });
  docs.set(doc.id, doc); cs.forEach((c) => { chunks.set(c.id, c); index.add(indexable(c)); });
  persistStorage();
  return doc;
}
async function deleteDoc(id) {
  const cs = docChunks(id);
  await write((D, C) => { D.delete(id); cs.forEach((c) => C.delete(c.id)); });
  cs.forEach((c) => { chunks.delete(c.id); index.discard(c.id); });
  docs.delete(id);
}
async function updateDoc(id, changes) {
  const doc = { ...docs.get(id), ...changes };
  const cs = docChunks(id).map((c) => ({ ...c, docTitle: doc.title, topic: doc.topic }));
  await write((D, C) => { D.put(doc); cs.forEach((c) => C.put(c)); });
  docs.set(id, doc); cs.forEach((c) => { chunks.set(c.id, c); index.replace(indexable(c)); });
}
const docChunks = (docId) => [...chunks.values()].filter((c) => c.docId === docId).sort((a, b) => a.order - b.order);

/* ---------------- Search with ranking ---------------- */
let currentTopic = null;
let lastQuery = '';

function parseQuery(q) {
  const phrases = []; let rest = q.replace(/["“”]([^"“”]+)["“”]/g, (_, p) => { phrases.push(p.trim().toLowerCase()); return ' ' + p + ' '; });
  const terms = [];
  for (const tok of tokenize(rest)) { const t = processTerm(tok); if (t && !terms.includes(t)) terms.push(t); }
  return { phrases, terms, raw: q.trim().toLowerCase().replace(/\s+/g, ' ') };
}
function positions(text, wanted) {
  // returns [{term, pos}] for tokens whose processed form matches one of wanted (stem or prefix)
  const out = []; let pos = 0;
  for (const tok of tokenize(text)) {
    const p = processTerm(tok);
    if (p) for (const w of wanted) if (p === w || (w.length >= 3 && p.startsWith(w))) { out.push({ term: w, pos }); break; }
    pos++;
  }
  return out;
}
function proximity(hits, terms) {
  // smallest window containing each distinct matched term; bonus when in the same order as typed
  const distinct = new Set(hits.map((h) => h.term));
  if (distinct.size < 2) return { prox: 0, ordered: false };
  let best = Infinity, bestOrdered = false;
  for (let i = 0; i < hits.length; i++) {
    const seen = new Map();
    for (let j = i; j < hits.length && hits[j].pos - hits[i].pos < 40; j++) {
      if (!seen.has(hits[j].term)) seen.set(hits[j].term, hits[j].pos);
      if (seen.size === distinct.size) {
        const span = hits[j].pos - hits[i].pos;
        const order = [...seen.keys()].map((t) => terms.indexOf(t));
        const ordered = order.every((v, k) => k === 0 || v > order[k - 1]);
        if (span < best || (span === best && ordered)) { best = span; bestOrdered = ordered; }
        break;
      }
    }
  }
  if (best === Infinity) return { prox: 0, ordered: false };
  return { prox: 1 / (1 + Math.max(0, best - distinct.size + 1) / 3), ordered: bestOrdered };
}
function runSearch(q) {
  const { phrases, terms, raw } = parseQuery(q);
  if (!terms.length && !phrases.length) return [];
  const hits = index.search(terms.join(' ') || q, { filter: currentTopic ? (r) => chunks.get(r.id)?.topic === currentTopic : undefined });
  const out = [];
  for (const h of hits) {
    const c = chunks.get(h.id); if (!c) continue;
    const hay = (c.heading + ' \n ' + c.text).toLowerCase();
    if (phrases.some((p) => !hay.includes(p))) continue;
    const matchedTerms = new Set(h.terms.map(processTerm).filter(Boolean));
    const coverage = terms.length ? h.queryTerms.length / terms.length : 1;
    const pos = positions(c.heading + ' ' + c.text, terms);
    const { prox, ordered } = proximity(pos, terms);
    const exact = raw.length > 3 && terms.length > 1 && hay.includes(raw) ? 1 : 0;
    const inHeading = terms.length && terms.every((t) => (c.heading.toLowerCase()).includes(t)) ? 0.4 : 0;
    const score = h.score * (0.35 + coverage * coverage) * (1 + exact + 0.6 * prox + (ordered ? 0.25 : 0) + inHeading);
    out.push({ c, score, highlight: new Set([...terms, ...matchedTerms]) });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 60);
}
function markText(text, highlight) {
  // escape + wrap matching words in <mark>
  let out = '', last = 0;
  for (const m of text.matchAll(WORD_RE)) {
    const p = processTerm(m[0]);
    if (p && [...highlight].some((w) => p === w || (w.length >= 3 && p.startsWith(w)))) {
      out += esc(text.slice(last, m.index)) + '<mark>' + esc(m[0]) + '</mark>'; last = m.index + m[0].length;
    }
  }
  return out + esc(text.slice(last));
}
function snippet(text, highlight, len = 230) {
  const flat = text.replace(/\s+/g, ' ');
  const matches = [];
  for (const m of flat.matchAll(WORD_RE)) {
    const p = processTerm(m[0]);
    if (p && [...highlight].some((w) => p === w || (w.length >= 3 && p.startsWith(w)))) matches.push({ i: m.index, p });
  }
  let start = 0;
  if (matches.length) {
    // pick the stretch of text holding the most different search words, then show it with a little lead-in
    const lead = 40, span = len - lead - 30;
    let best = -1;
    for (const m of matches) {
      const d = new Set(matches.filter((x) => x.i >= m.i && x.i < m.i + span).map((x) => x.p)).size;
      if (d > best) { best = d; start = m.i; }
    }
    start = Math.max(0, start - lead);
    const sentence = Math.max(flat.lastIndexOf('. ', start + lead), flat.lastIndexOf('? ', start + lead));
    if (sentence >= start - 20 && sentence < start + lead) start = sentence + 2;
    else { const sp = flat.lastIndexOf(' ', start); if (start > 0 && sp > start - 25) start = sp + 1; }
  }
  let piece = flat.slice(start, start + len);
  if (start + len < flat.length) piece = piece.replace(/\s+\S*$/, '') + '…';
  return (start > 0 ? '…' : '') + markText(piece, highlight);
}
function sourceLine(c) {
  const d = docs.get(c.docId);
  let s = `From ${d ? d.title : c.docTitle}`;
  if (c.page) s += `, page ${c.page}`;
  if (!currentTopic) s += ` (${c.topic})`;
  return esc(s);
}

/* ---------------- Screens ---------------- */
let view = 'search';
let readerFrom = 'search';
let libPath = { topic: null, docId: null };

function show(name) {
  document.querySelectorAll('[data-view]').forEach((v) => v.classList.toggle('hidden', v.id !== 'view-' + name));
  const tab = name === 'reader' ? readerFrom : name;
  document.querySelectorAll('nav.tabs button').forEach((b) => b.dataset.tab === tab ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  view = name;
  window.scrollTo(0, 0);
}
function refreshCounts() {
  $('libCount').textContent = docs.size ? plural(docs.size, 'document', 'documents') : '';
  $('topicList').innerHTML = topics().map(([t]) => `<option value="${esc(t)}">`).join('');
}

/* Search screen */
function renderChips() {
  const ts = topics();
  if (currentTopic && !ts.some(([t]) => t === currentTopic)) currentTopic = null;
  $('topicChips').innerHTML = ts.length < 2 ? '' :
    `<button class="chip" data-topic="" aria-pressed="${!currentTopic}">All topics</button>` +
    ts.map(([t]) => `<button class="chip" data-topic="${esc(t)}" aria-pressed="${currentTopic === t}">${esc(t)}</button>`).join('');
}
function renderSearch() {
  const q = $('q').value;
  lastQuery = q;
  $('clearQ').classList.toggle('hidden', !q);
  renderChips();
  const empty = $('searchEmpty'); empty.innerHTML = '';
  $('results').innerHTML = ''; $('summary').textContent = '';
  if (!docs.size) {
    empty.innerHTML = `<div class="empty"><h3>Your library is empty</h3><p>Add notes, PDFs or Word documents. Once they’re in, you can search them any time, even with no data or Wi‑Fi.</p><button class="btn" data-go="add">Add knowledge</button></div>`;
    return;
  }
  if (!q.trim()) {
    const recent = [...docs.values()].sort((a, b) => b.added - a.added).slice(0, 5);
    empty.innerHTML = `<div class="empty"><p>Search ${plural(chunks.size, 'section', 'sections')} across ${plural(docs.size, 'document', 'documents')}. Put words in quotes, like “power factor”, to find that exact phrase.</p></div>` +
      `<p class="summary">Recently added</p><ul class="list">${recent.map((d) => `<li><button data-doc="${d.id}"><span class="name">${esc(d.title)}<span class="sub">${esc(d.topic)}</span></span><span class="n">${plural(d.sections, 'section', 'sections')}</span></button></li>`).join('')}</ul>`;
    return;
  }
  const res = runSearch(q);
  if (!res.length) {
    empty.innerHTML = `<div class="empty"><h3>Nothing found for “${esc(q.trim())}”</h3><p>Try fewer or different words${currentTopic ? ', or search all topics' : ''}. If you haven’t added this yet, you can add it now.</p><div class="row">${currentTopic ? '<button class="btn quiet" data-alltopics>Search all topics</button>' : ''}<button class="btn quiet" data-go="add">Add knowledge</button></div></div>`;
    return;
  }
  const docCount = new Set(res.map((r) => r.c.docId)).size;
  $('summary').textContent = `${plural(res.length, 'section', 'sections')} in ${plural(docCount, 'document', 'documents')}`;
  $('results').innerHTML = res.map((r) =>
    `<li class="result"><button data-chunk="${r.c.id}"><h3>${markText(r.c.heading, r.highlight)}</h3><p class="src">${sourceLine(r.c)}</p><p class="snip">${snippet(r.c.text, r.highlight)}</p></button></li>`).join('');
}

/* Reader */
function openChunk(id, from) {
  const c = chunks.get(id); if (!c) return;
  readerFrom = from || readerFrom;
  const hl = lastQuery && readerFrom === 'search' ? new Set(parseQuery(lastQuery).terms) : new Set();
  const list = docChunks(c.docId); const i = list.findIndex((x) => x.id === id);
  const d = docs.get(c.docId);
  const body = c.text.split(/\n{2,}/).map((p) => `<p>${markText(p, hl).replace(/\n/g, '<br>')}</p>`).join('');
  $('readerBody').innerHTML =
    `<h2>${esc(c.heading)}</h2><p class="src">From ${esc(d.title)}${c.page ? `, page ${c.page}` : ''}. Topic: ${esc(d.topic)}. Section ${i + 1} of ${list.length}.</p>` +
    `<div class="body">${body}</div>` +
    `<div class="pager"><button class="btn quiet" ${i > 0 ? `data-chunk="${list[i - 1].id}"` : 'disabled'}>‹ Previous</button><button class="btn quiet" ${i < list.length - 1 ? `data-chunk="${list[i + 1].id}"` : 'disabled'}>Next ›</button></div>` +
    `<button class="btn quiet" data-doc="${d.id}">See all sections of this document</button>`;
  show('reader');
}

/* Library */
async function renderLibrary() {
  const el = $('libBody');
  if (libPath.docId && docs.has(libPath.docId)) {
    const d = docs.get(libPath.docId);
    const list = docChunks(d.id);
    el.innerHTML = `<button class="back" data-lib="topic">‹ ${esc(d.topic)}</button>
      <h2 class="title">${esc(d.title)}</h2>
      <p class="lead">${esc(d.topic)}. Added ${new Date(d.added).toLocaleDateString()}. ${plural(list.length, 'section', 'sections')}.${d.keywords?.length ? ` Key words: ${esc(d.keywords.slice(0, 6).join(', '))}.` : ''}</p>
      <ul class="list">${list.map((c) => `<li><button data-chunk="${c.id}" data-from="library"><span class="name">${esc(c.heading)}<span class="sub">${esc(c.text.slice(0, 90).replace(/\s+/g, ' '))}…</span></span>${c.page ? `<span class="n">p. ${c.page}</span>` : ''}</button></li>`).join('')}</ul>
      <div class="section-gap"><label class="f" for="editTitle">Title</label><input class="t" id="editTitle" value="${esc(d.title)}">
      <label class="f" for="editTopic">Topic</label><input class="t" id="editTopic" list="topicList" value="${esc(d.topic)}">
      <div class="row" style="margin-top:14px"><button class="btn" id="saveEdit">Save changes</button><button class="btn danger" id="delDoc">Delete document</button></div></div>`;
    return;
  }
  if (libPath.topic) {
    const ds = [...docs.values()].filter((d) => d.topic === libPath.topic).sort((a, b) => a.title.localeCompare(b.title));
    if (!ds.length) { libPath.topic = null; return renderLibrary(); }
    el.innerHTML = `<button class="back" data-lib="root">‹ Library</button><h2 class="title">${esc(libPath.topic)}</h2>
      <p class="lead">${plural(ds.length, 'document', 'documents')}</p>
      <ul class="list">${ds.map((d) => `<li><button data-doc="${d.id}"><span class="name">${esc(d.title)}<span class="sub">${esc((d.keywords || []).slice(0, 4).join(', '))}</span></span><span class="n">${plural(d.sections, 'section', 'sections')}</span></button></li>`).join('')}</ul>
      <div class="section-gap"><label class="f" for="renameTopic">Rename this topic</label><div class="row"><input class="t" id="renameTopic" value="${esc(libPath.topic)}" style="flex:1;min-width:0"><button class="btn quiet" id="saveTopic">Rename</button></div>
      <p class="small">Using an existing topic name merges the two topics.</p></div>`;
    return;
  }
  const ts = topics();
  let storage = '';
  try {
    if (navigator.storage?.estimate) {
      const { usage } = await navigator.storage.estimate();
      const persisted = navigator.storage.persisted ? await navigator.storage.persisted() : false;
      storage = `Companion is using about ${(usage / 1048576).toFixed(1)} MB on this phone. ${persisted ? 'Android has agreed to keep this data permanently.' : 'Android may clear this data if the phone runs very low on space, so keep a backup.'}`;
    }
  } catch (_) {}
  el.innerHTML = `<h2 class="title">Library</h2>
    ${ts.length ? `<p class="lead">${plural(docs.size, 'document', 'documents')} in ${plural(ts.length, 'topic', 'topics')}</p>
    <ul class="list">${ts.map(([t, n]) => `<li><button data-topic-open="${esc(t)}"><span class="name">${esc(t)}</span><span class="n">${n}</span></button></li>`).join('')}</ul>`
    : `<div class="empty"><h3>No topics yet</h3><p>Topics appear here as you add documents and notes.</p><button class="btn" data-go="add">Add knowledge</button></div>`}
    <div class="section-gap"><h2 class="title" style="font-size:21px">Backup</h2>
    <p class="lead">${esc(storage)} A backup file holds your whole library. Save one now and then, and keep a copy somewhere safe, such as Google Drive.</p>
    <div class="row"><button class="btn" id="exportBtn" ${docs.size ? '' : 'disabled'}>Save backup file</button><button class="btn quiet" id="importBtn">Restore from backup</button></div>
    <input type="file" id="importInput" class="hidden" accept=".json,application/json"></div>
    <p class="small section-gap">Companion ${APP_VERSION}. Your library never leaves this phone unless you share a backup file.</p>`;
}

/* Add: files */
let pending = [];
const setStatus = (s) => { $('fileStatus').textContent = s; };
async function handleFiles(files) {
  $('pickFiles').disabled = true;
  for (const file of files) {
    const ext = file.name.split('.').pop().toLowerCase();
    const base = file.name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();
    try {
      setStatus(`Reading ${file.name}…`);
      let r;
      if (ext === 'pdf') r = await readPdf(file);
      else if (ext === 'docx') r = await readDocx(file);
      else if (ext === 'txt' || ext === 'md' || file.type.startsWith('text/')) r = { title: '', blocks: textToBlocks(await file.text()), warning: '' };
      else if (ext === 'doc') throw new Error('Old Word files (.doc) can’t be read. Open it in Word or Google Docs and save it as .docx first.');
      else throw new Error('This file type isn’t supported. Use PDF, Word (.docx) or text files.');
      const title = r.title && r.title.length > 3 && !/^untitled|microsoft word/i.test(r.title) ? r.title : base;
      const sections = blocksToSections(r.blocks, title);
      if (!sections.length) throw new Error('No text was found in this file.');
      const keywords = keywordsFor(sections, 8, title);
      pending.push({ key: uid(), title, topic: suggestTopic(keywords), type: ext, sections, keywords, warning: r.warning, name: file.name });
    } catch (e) {
      pending.push({ key: uid(), error: e.message || String(e), name: file.name });
    }
    renderPending();
  }
  setStatus(''); $('pickFiles').disabled = false;
}
function renderPending() {
  const ok = pending.filter((p) => !p.error);
  $('pending').innerHTML = pending.map((p) => p.error
    ? `<div class="card err"><strong>${esc(p.name)}</strong><p class="meta">${esc(p.error)}</p><button class="btn quiet" data-drop="${p.key}">Remove</button></div>`
    : `<div class="card" data-key="${p.key}">
        <div class="meta">${esc(p.name)}: ${plural(p.sections.length, 'section', 'sections')}, ${Math.round(p.sections.reduce((n, s) => n + s.text.length, 0) / 1000)}k characters${p.warning ? `. ${esc(p.warning)}` : ''}</div>
        <label class="f">Title</label><input class="t" data-f="title" value="${esc(p.title)}">
        <label class="f">Topic</label><input class="t" data-f="topic" list="topicList" value="${esc(p.topic)}">
        <div class="sugg">${p.keywords.slice(0, 6).map((k) => `<button data-usetopic="${esc(titleCase(k))}">${esc(k)}</button>`).join('')}</div>
        <div class="row" style="margin-top:10px"><button class="btn quiet" data-drop="${p.key}">Don’t add</button></div>
      </div>`).join('');
  $('pendingActions').classList.toggle('hidden', !pending.length);
  $('savePending').disabled = !ok.length;
  $('savePending').textContent = ok.length > 1 ? `Save ${ok.length} documents to library` : 'Save to library';
}
async function savePending() {
  const ok = pending.filter((p) => !p.error);
  $('savePending').disabled = true;
  try {
    for (const p of ok) { setStatus(`Saving ${p.title}…`); await saveDoc(p); }
    toast(ok.length > 1 ? `Saved ${ok.length} documents` : `Saved “${ok[0].title}”`);
    pending = []; renderPending(); setStatus(''); refreshCounts();
  } catch (e) {
    setStatus('Saving failed: ' + (e.message || e) + '. Your phone may be out of space.');
    $('savePending').disabled = false;
  }
}

/* Add: note */
async function saveNote() {
  const text = $('noteText').value.trim();
  if (!text) { toast('Write or paste something first'); return; }
  const title = $('noteTitle').value.trim() || text.split('\n')[0].replace(/^#+\s*/, '').slice(0, 60);
  const sections = blocksToSections(textToBlocks(text), title);
  const keywords = keywordsFor(sections, 8, title);
  const topic = $('noteTopic').value.trim() || suggestTopic(keywords);
  try {
    const d = await saveDoc({ title, topic, type: 'note', sections, keywords });
    $('noteTitle').value = ''; $('noteText').value = ''; $('noteTopic').value = '';
    refreshCounts(); toast(`Saved “${d.title}” in ${d.topic}`);
  } catch (e) { toast('Saving failed: ' + (e.message || e)); }
}

/* Backup */
async function exportBackup() {
  const data = { app: 'companion', format: 1, exported: new Date().toISOString(), docs: [...docs.values()], chunks: [...chunks.values()] };
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const name = `companion-backup-${new Date().toISOString().slice(0, 10)}.json`;
  const file = new File([blob], name, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'Companion backup' }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast('Backup saved to your Downloads');
}
async function importBackup(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'companion' || !Array.isArray(data.docs) || !Array.isArray(data.chunks)) throw new Error('This isn’t a Companion backup file.');
    const newDocs = data.docs.filter((d) => !docs.has(d.id));
    const ids = new Set(newDocs.map((d) => d.id));
    const newChunks = data.chunks.filter((c) => ids.has(c.docId) && !chunks.has(c.id));
    await write((D, C) => { newDocs.forEach((d) => D.put(d)); newChunks.forEach((c) => C.put(c)); });
    newDocs.forEach((d) => docs.set(d.id, d)); newChunks.forEach((c) => { chunks.set(c.id, c); index.add(indexable(c)); });
    refreshCounts(); renderLibrary(); persistStorage();
    toast(newDocs.length ? `Restored ${plural(newDocs.length, 'document', 'documents')}` : 'Everything in that backup is already in your library');
  } catch (e) { toast('Restore failed: ' + (e.message || e), 4000); }
}

/* ---------------- Events ---------------- */
function setMode(text) {
  $('modeFiles').setAttribute('aria-selected', !text); $('modeText').setAttribute('aria-selected', text);
  $('addFiles').classList.toggle('hidden', text); $('addText').classList.toggle('hidden', !text);
}
function go(tab) {
  if (tab === 'search') { show('search'); renderSearch(); }
  else if (tab === 'library') { show('library'); renderLibrary(); }
  else if (tab === 'add') { show('add'); }
}

document.addEventListener('click', async (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.tab) { if (b.dataset.tab === 'library') libPath = { topic: null, docId: null }; return go(b.dataset.tab); }
  if (b.dataset.go) return go(b.dataset.go);
  if (b.dataset.chunk) return openChunk(b.dataset.chunk, b.dataset.from || (view === 'reader' ? readerFrom : view === 'library' ? 'library' : 'search'));
  if (b.dataset.doc) { const d = docs.get(b.dataset.doc); libPath = { topic: d.topic, docId: d.id }; readerFrom = 'library'; return go('library'); }
  if (b.dataset.topicOpen) { libPath = { topic: b.dataset.topicOpen, docId: null }; return go('library'); }
  if (b.dataset.lib) { libPath = b.dataset.lib === 'root' ? { topic: null, docId: null } : { topic: libPath.topic, docId: null }; return go('library'); }
  if (b.hasAttribute('data-topic')) { currentTopic = b.dataset.topic || null; return renderSearch(); }
  if (b.hasAttribute('data-alltopics')) { currentTopic = null; return renderSearch(); }
  if (b.dataset.drop) { pending = pending.filter((p) => p.key !== b.dataset.drop); return renderPending(); }
  if (b.dataset.usetopic) {
    const card = b.closest('.card'); const inp = card.querySelector('[data-f="topic"]'); inp.value = b.dataset.usetopic;
    pending.find((p) => p.key === card.dataset.key).topic = inp.value; return;
  }
  switch (b.id) {
    case 'readerBack': return readerFrom === 'library' ? go('library') : go('search');
    case 'clearQ': $('q').value = ''; renderSearch(); return $('q').focus();
    case 'modeFiles': return setMode(false);
    case 'modeText': return setMode(true);
    case 'pickFiles': return $('fileInput').click();
    case 'savePending': return savePending();
    case 'cancelPending': pending = []; return renderPending();
    case 'saveNote': return saveNote();
    case 'exportBtn': return exportBackup();
    case 'importBtn': return $('importInput').click();
    case 'saveEdit': {
      const title = $('editTitle').value.trim(); const topic = $('editTopic').value.trim();
      if (!title || !topic) return toast('Title and topic can’t be empty');
      await updateDoc(libPath.docId, { title, topic }); libPath.topic = topic; refreshCounts(); renderLibrary(); return toast('Changes saved');
    }
    case 'delDoc': {
      const d = docs.get(libPath.docId);
      if (!confirm(`Delete “${d.title}” from your library? This can’t be undone unless you have a backup.`)) return;
      await deleteDoc(d.id); libPath.docId = null; refreshCounts(); renderLibrary(); return toast('Document deleted');
    }
    case 'saveTopic': {
      const to = $('renameTopic').value.trim(); const from = libPath.topic;
      if (!to || to === from) return;
      for (const d of [...docs.values()].filter((d) => d.topic === from)) await updateDoc(d.id, { topic: to });
      libPath.topic = to; if (currentTopic === from) currentTopic = to; refreshCounts(); renderLibrary(); return toast(`Renamed to ${to}`);
    }
  }
});
document.addEventListener('input', (e) => {
  const card = e.target.closest('.card[data-key]');
  if (card && e.target.dataset.f) { const p = pending.find((x) => x.key === card.dataset.key); if (p) p[e.target.dataset.f] = e.target.value; }
});
let searchTimer;
$('q').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(renderSearch, 160); });
$('searchForm').addEventListener('submit', (e) => { e.preventDefault(); $('q').blur(); renderSearch(); });
$('fileInput').addEventListener('change', (e) => { const f = [...e.target.files]; e.target.value = ''; if (f.length) handleFiles(f); });
document.addEventListener('change', (e) => { if (e.target.id === 'importInput' && e.target.files[0]) { const f = e.target.files[0]; e.target.value = ''; importBackup(f); } });

/* ---------------- Start ---------------- */
async function start() {
  try {
    db = await openDB();
    const [ds, cs] = await Promise.all([getAll('docs'), getAll('chunks')]);
    ds.forEach((d) => docs.set(d.id, d));
    index = newIndex();
    if (cs.length) {
      $('summary').textContent = 'Getting your library ready…';
      cs.forEach((c) => chunks.set(c.id, c));
      await index.addAllAsync(cs.map(indexable), { chunkSize: 200 });
    }
  } catch (e) {
    $('searchEmpty').innerHTML = `<div class="empty"><h3>Companion couldn’t open its storage</h3><p>${esc(e.message || e)}. Close the app completely and open it again.</p></div>`;
    return;
  }
  refreshCounts();
  // Text shared from other apps (Chrome's Share menu) arrives in the address
  const params = new URLSearchParams(location.search);
  const shared = [params.get('text'), params.get('url')].filter(Boolean).join('\n\n');
  if (shared) {
    history.replaceState(null, '', location.pathname);
    $('noteTitle').value = params.get('title') || '';
    $('noteText').value = shared;
    setMode(true); show('add');
    toast('Shared text is ready. Pick a topic and save it.');
  } else renderSearch();
}

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
start();
