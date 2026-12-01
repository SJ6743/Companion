/* Companion — personal offline knowledge library
   1.1: topics per section (automatic), duplicate protection, any .txt encoding
   1.2: on-device AI for meaning (sorting, related knowledge, search), better file reading */
'use strict';

const APP_VERSION = '1.2.0';
const TARGET_CHUNK = 1200;
const MAX_CHUNK = 2000;
const SAME = 0.85;      // share of a new section already in the library => duplicate, skipped
const SIMILAR = 0.4;    // => similar, added with a notice
const TOPIC_MATCH = 0.2;   // (word-based backup) similarity needed to file a part under an existing topic
const CLUSTER_MATCH = 0.06; // (word-based backup) similarity needed to keep two new parts in one new topic
/* Meaning-based (AI) thresholds, measured on real test documents */
const AI = {
  TOPIC: 0.5,        // a part this close to one of your topics goes there
  RELATED: 0.6,      // two sections this close cover the same knowledge ("Also in your library")
  SUBJECT: 0.25,     // minimum match to a broad subject, with a clear lead over the runner-up:
  SUBJECT_LEAD: 0.03,
  NO_THEME: 0.2,     // parts of a document this unlike each other are sorted one by one
  OUTLIER: 0.15,     // a section this unlike the rest of its document is split out
  BLOCK_COHESION: 0.4, BLOCK_RATIO: 1.25, // a block much more like itself than like the rest is split out
  CLUSTER: 0.25,     // unrelated parts this alike share a topic
  SEARCH_MIN: 0.33,  // weakest meaning match shown in search when no words match
};

/* ---------------- Utilities ---------------- */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const titleCase = (s) => s.replace(/(^|[\s(\-/])(\p{L})/gu, (m, a, c) => a + c.toUpperCase());
function toast(msg, ms = 3000, action) {
  document.querySelectorAll('.toast').forEach((x) => x.remove());
  const t = document.createElement('div');
  t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
  if (action) { const b = document.createElement('button'); b.textContent = action.label; b.onclick = action.fn; t.appendChild(b); }
  document.body.appendChild(t); if (ms) setTimeout(() => t.remove(), ms);
  return t;
}
function loadScript(src) {
  return new Promise((res, rej) => {
    if (document.querySelector(`script[src="${src}"]`)) return res();
    const s = document.createElement('script'); s.src = src; s.onload = res;
    s.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(s);
  });
}
function hash(str) { // cyrb53: fast 53-bit string hash
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) { const ch = str.charCodeAt(i); h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/* ---------------- Words ---------------- */
const STOP = new Set(('a an and are as at be been but by can could did do does for from had has have he her his how i if in into is it its ' +
  'me my no not of on or our she so such than that the their them then there these they this those to too us was we were what when where ' +
  'which while who whom why will with would you your about above after again all also am any because before being below between both ' +
  'during each few further here just more most must only other over own same should some through under until up very off out once ' +
  'shall may might upon onto via per etc eg ie one two').split(' '));
const DULL = new Set(('zero three four five six seven eight nine ten hundred thousand million first second third using used use make made like well new ' +
  'however therefore example figure page chapter section table part note notes introduction summary conclusion overview appendix contents ' +
  'reference references preface abstract chapter unit lesson module continued equal equals way thing things get got').split(' '));
const GENERIC_HEADING = /^(chapter|part|section|unit|lesson|module|appendix)\b|^(introduction|summary|conclusions?|overview|contents|table of contents|references|bibliography|preface|abstract|notes|index|glossary|foreword|acknowledg\w*)$/i;

function stem(w) {
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 4 && /(ss|sh|ch|x|z)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !/(ss|us|is)$/.test(w)) return w.slice(0, -1);
  return w;
}
function processTerm(term) {
  const w = term.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[’']s$/, '');
  if (!w || STOP.has(w)) return null;
  return stem(w);
}
const WORD_RE = /[\p{L}\p{N}][\p{L}\p{N}'’\-]*[\p{L}\p{N}]|[\p{L}\p{N}]/gu;
const tokenize = (text) => text.match(WORD_RE) || [];
const normalize = (text) => text.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();


/* Built-in subject vocabulary: gives Companion general knowledge of which words belong together */
const SUBJECTS = {
  'Electrical': 'voltage current resistance resistor ohm ampere amp volt watt kilowatt circuit transformer motor generator inductor inductance capacitor capacitance conductor cable wire wiring breaker fuse earthing earth phase alternating electric electrical electricity electromagnetic induction winding rotor stator switchgear substation transmission distribution relay frequency hertz insulation kwh grid busbar contactor starter slip torque reactive apparent impedance reactance',
  'Electronics': 'transistor diode semiconductor microcontroller arduino pcb oscilloscope amplifier logic signal sensor led microprocessor embedded firmware soldering analog analogue chip integrated multimeter rectifier regulator',
  'Energy': 'energy solar panel battery inverter generator geothermal heat pump heating cooling insulation borehole fuel gas paraffin renewable thermal kilowatt-hour efficiency',
  'Computers and online security': 'coding program programming software computer variable function array string compile compiler python java javascript database server internet website app algorithm debug syntax linux windows byte memory cpu laptop password email browser cloud hacker hacking phishing account authentication backup',
  'Mathematics': 'equation algebra calculus derivative integral matrix vector theorem proof geometry triangle angle trigonometry sine cosine logarithm probability statistics median fraction formula polynomial',
  'Physics': 'force mass acceleration velocity newton gravity momentum kinetic friction wave light optics thermodynamics quantum particle atom nuclear radiation magnetic',
  'Chemistry': 'chemical element compound molecule reaction acid oxidation bond periodic electron proton neutron concentration catalyst organic carbon hydrogen',
  'Biology': 'biology photosynthesis chlorophyll cell gene genetic dna protein enzyme organism species ecosystem plant leaf glucose oxygen evolution bacteria',
  'Health': 'health medical medicine doctor disease illness symptom treatment patient hospital clinic blood pressure heart sleep immune infection virus vaccine diabetes cholesterol diet nutrition vitamin fibre fiber calorie hydration dehydration pain headache kidney liver lung brain healthy diagnosis prescription dose tablet urine thirst digestion cancer nurse pharmacy obesity',
  'First aid': 'cpr bleeding wound tourniquet bandage injury unconscious unresponsive paramedic defibrillator aed choking burn fracture gauze trauma',
  'Fitness': 'exercise workout training running gym strength cardio stretch stretching squat fitness jogging walking marathon athlete endurance',
  'Mental wellbeing': 'stress anxiety depression focus attention mood mindfulness notification distraction habit wellbeing burnout',
  'Cooking': 'recipe cook cooking bake baking oven boil fry roast grill pan pot sauce dough flour butter egg onion garlic tomato pasta rice bread meat chicken beef spice ingredient tablespoon teaspoon knead simmer stir chop dish meal kitchen braai pap stew soup',
  'Vehicles': 'car vehicle engine tyre tire brake clutch gearbox oil coolant radiator mileage petrol diesel exhaust suspension steering wheel spark plug alternator dashboard driving driver gear',
  'Money': 'money finance financial budget saving savings invest investment interest loan debt credit bank tax income expense salary pension retirement insurance stock dividend inflation mortgage rent payment price cost rand currency',
  'Business': 'business company customer client market marketing sales selling product strategy management manager team project meeting employee staff supplier revenue profit entrepreneur startup',
  'Law': 'law legal court contract regulation rights lawyer attorney judge claim liability compliance licence license permit legislation',
  'Home and DIY': 'plumbing pipe tap leak geyser paint wall roof tile brick cement concrete floor door window drill screw nail timber wood repair install ceiling gutter toilet drain',
  'Farming and gardening': 'plant seed soil compost fertiliser fertilizer irrigation crop harvest vegetable tree prune garden farm farming livestock cattle goat poultry orchard lawn sowing seedling weed bulb',
  'Faith': 'god prayer pray church bible scripture faith worship jesus christ spirit holy psalm sermon mosque quran allah gospel',
  'Family': 'child children parent parenting baby toddler teenager marriage wife husband family son daughter',
  'Language and writing': 'grammar vocabulary sentence verb noun essay writing language spelling pronunciation paragraph translation',
  'Safety': 'safety hazard risk ppe accident emergency lockout isolation incident protective helmet goggles',
  'Travel and navigation': 'travel flight airport passport visa hotel trip tourist luggage booking map route navigation compass',
  'Media and information': 'news media video misinformation fake deepfake verify verification source journalist rumour viral',
};
/* The same subjects described in plain words, for the AI to compare meaning against */
const SUBJECT_TEXT = {
  'Electrical': 'Electrical engineering and electricity: voltage, current, circuits, transformers, motors, cables, wiring, earthing, breakers and power systems.',
  'Electronics': 'Electronics: transistors, diodes, microcontrollers, circuit boards, sensors, amplifiers and soldering.',
  'Energy': 'Energy for the home: solar panels, batteries, generators, geothermal heat pumps, heating, cooling, insulation and saving energy.',
  'Computers and online security': 'Computers, software and online security: passwords, hacking, email accounts, apps, the internet, programming and data.',
  'Mathematics': 'Mathematics: equations, algebra, calculus, geometry, statistics, probability and formulas.',
  'Physics': 'Physics: force, motion, gravity, energy, waves, heat, light and atoms.',
  'Chemistry': 'Chemistry: elements, compounds, chemical reactions, acids, molecules and the periodic table.',
  'Biology': 'Biology and life science: plants, animals, cells, photosynthesis, genetics, ecosystems and how living things work.',
  'Health': 'Health and medicine: illness, symptoms, doctors, blood pressure, sleep, nutrition, diet, medication and staying healthy.',
  'First aid': 'First aid and emergencies: CPR, bleeding, injuries, wounds, tourniquets and helping someone until paramedics arrive.',
  'Fitness': 'Fitness and exercise: workouts, running, strength training, gym and physical activity.',
  'Mental wellbeing': 'Mental wellbeing: stress, anxiety, focus, attention, mood, habits and mindfulness.',
  'Cooking': 'Cooking and food preparation: recipes, baking, ingredients, meals and kitchen tips.',
  'Vehicles': 'Cars and vehicles: engines, tyres, brakes, oil, servicing, driving and repairs.',
  'Money': 'Personal finance and money: saving, budgeting, banks, loans, debt, interest, investing, tax and insurance.',
  'Business': 'Business: customers, selling, marketing, sales, pricing, running a small business, profit and management.',
  'Law': 'Law and legal matters: contracts, rights, courts, regulations, permits and lawyers.',
  'Home and DIY': 'Home maintenance and DIY: plumbing, repairs, tools, painting, building and fixing things around the house.',
  'Farming and gardening': 'Farming and gardening: growing crops and vegetables, soil, seeds, planting, harvesting, livestock and gardens.',
  'Faith': 'Faith and religion: God, prayer, church, the Bible, worship and spirituality.',
  'Family': 'Family and parenting: children, raising kids, marriage and relationships at home.',
  'Language and writing': 'Language and writing: grammar, vocabulary, essays and learning languages.',
  'Safety': 'Safety: hazards, protective equipment, preventing accidents and emergency preparedness.',
  'Travel and navigation': 'Travel and navigation: maps, routes, directions, trips and finding your way.',
  'Media and information': 'Media and information: news, fake videos, misinformation, verifying sources and AI tools.',
};
const SUBJECT_TERMS = new Map();
for (const [name, words] of Object.entries(SUBJECTS)) for (const w of words.split(' ')) {
  const k = processTerm(w); if (!k) continue;
  (SUBJECT_TERMS.get(k) || SUBJECT_TERMS.set(k, []).get(k)).push(name);
}
function subjectOf(counts) {
  const sc = new Map();
  for (const [k, f] of counts) for (const x of SUBJECT_TERMS.get(k) || []) sc.set(x, (sc.get(x) || 0) + Math.min(f, 3));
  const arr = [...sc.entries()].sort((a, b) => b[1] - a[1]);
  if (!arr.length) return null;
  const [name, score] = arr[0]; const second = arr[1] ? arr[1][1] : 0;
  return score >= 3 && score >= second * 1.4 ? { name, score } : null;
}

/* Term vectors (for topics) */
function termCounts(text, into = new Map(), weight = 1) {
  for (const tok of tokenize(text)) {
    if (tok.length < 3 || /^\d/.test(tok)) continue;
    const k = processTerm(tok); if (!k || k.length < 3 || DULL.has(k)) continue;
    into.set(k, (into.get(k) || 0) + weight);
  }
  return into;
}
function weigh(counts, model) {
  const v = new Map(); let norm = 0;
  for (const [k, f] of counts) {
    const w = (1 + Math.log(f)) * (Math.log((model.N + 1) / ((model.df.get(k) || 0) + 1)) + 1);
    v.set(k, w); norm += w * w;
  }
  norm = Math.sqrt(norm) || 1;
  for (const [k, w] of v) v.set(k, w / norm);
  return v;
}
function cosine(a, b) {
  if (a.size > b.size) [a, b] = [b, a];
  let s = 0; for (const [k, w] of a) { const o = b.get(k); if (o) s += w * o; }
  return s;
}
function addCounts(a, b) { for (const [k, f] of b) a.set(k, (a.get(k) || 0) + f); return a; }

/* Shingles (for duplicates): overlapping 5-word phrases, sampled */
function shingles(text, all = false) {
  const words = normalize(text).split(' ').filter(Boolean);
  const out = new Set();
  if (words.length < 5) { if (words.length) out.add(hash(words.join(' '))); return out; }
  const keepAll = all || words.length < 60;
  for (let i = 0; i + 5 <= words.length; i++) {
    const h = hash(words.slice(i, i + 5).join(' '));
    if (keepAll || h % 4 === 0) out.add(h);
  }
  return out;
}

/* ---------------- Storage (IndexedDB) ---------------- */
let db;
const docs = new Map();    // id -> {id,title,topic,type,added,sections,chars,keywords}
const chunks = new Map();  // id -> {id,docId,docTitle,topic,heading,text,order,page,related}
const vectors = new Map(); // chunk id -> Float32Array(384), the section's meaning fingerprint
let index;

function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('companion', 2);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('docs')) d.createObjectStore('docs', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('chunks')) d.createObjectStore('chunks', { keyPath: 'id' }).createIndex('docId', 'docId');
      if (!d.objectStoreNames.contains('vectors')) d.createObjectStore('vectors', { keyPath: 'id' }); // meaning fingerprints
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
    const t = db.transaction(['docs', 'chunks', 'vectors'], 'readwrite');
    fn(t.objectStore('docs'), t.objectStore('chunks'), t.objectStore('vectors'));
    t.oncomplete = () => { model = null; aiModel = null; res(); };
    t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error('Save was interrupted'));
  });
}

/* ---------------- Brain: on-device AI (runs in brain-worker.js) ---------------- */
const BRAIN_FILES = [['ort.wasm.min.js', 0.05], ['ort-wasm-simd-threaded.mjs', 0.03], ['ort-wasm-simd-threaded.wasm', 11.2], ['vocab.txt', 0.23], ['minilm.onnx', 23]];
const BRAIN_MB = Math.round(BRAIN_FILES.reduce((n, f) => n + f[1], 0));
const brain = { state: 'off', worker: null, n: 0, calls: new Map(), note: '', learned: 0, toLearn: 0, subjects: null };
const pref = {
  get: (k) => { try { return localStorage.getItem('companion.' + k); } catch (_) { return null; } },
  set: (k, v) => { try { localStorage.setItem('companion.' + k, v); } catch (_) {} },
};
const baseHeading = (h) => h.replace(/ \(continued\)$/, '').replace(/ \(new parts\)$/, '');
const meaningText = (heading, text) => baseHeading(heading) + '\n' + text;
function dot(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }
function centroid(list, weights) {
  if (!list.length) return null;
  const v = new Float32Array(list[0].length);
  list.forEach((x, k) => { const w = weights ? weights[k] : 1; for (let i = 0; i < v.length; i++) v[i] += x[i] * w; });
  let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= n;
  return v;
}
function brainCall(type, texts) {
  return new Promise((res, rej) => {
    const id = ++brain.n; brain.calls.set(id, { res, rej });
    brain.worker.postMessage({ id, type, texts });
  });
}
async function embed(texts) {
  if (brain.state !== 'ready' || !texts.length) return null;
  try { return await brainCall('embed', texts); } catch (e) { return null; }
}
/* Download the AI files once (with progress), then they live in the phone's storage */
async function downloadBrain(onProgress) {
  let done = 0;
  for (const [file, mb] of BRAIN_FILES) {
    const have = 'caches' in window && (await caches.match(file).catch(() => null));
    if (have) { done += mb; onProgress(done); continue; }
    const r = await fetch(file);
    if (!r.ok) throw new Error(`Couldn’t download ${file}`);
    if (r.body && r.body.getReader) {
      const reader = r.body.getReader(); let got = 0;
      for (;;) { const { done: end, value } = await reader.read(); if (end) break; got += value.length; onProgress(done + got / 1048576); }
    } else await r.arrayBuffer();
    done += mb; onProgress(done);
  }
}
async function startBrain(firstTime) {
  if (brain.state === 'loading' || brain.state === 'ready') return;
  if (!window.Worker || typeof WebAssembly !== 'object') { brain.state = 'unsupported'; brain.note = 'This phone’s browser can’t run the AI, so Companion uses word matching.'; return brainChanged(); }
  brain.state = 'loading'; brain.note = firstTime ? `Downloading… 0 of ${BRAIN_MB} MB` : 'Starting…'; brainChanged();
  try {
    await downloadBrain((mb) => { brain.note = `Downloading… ${Math.min(BRAIN_MB, Math.round(mb))} of ${BRAIN_MB} MB`; brainChanged(true); });
    brain.note = 'Starting…'; brainChanged(true);
    brain.worker = new Worker('brain-worker.js');
    brain.worker.onmessage = (e) => { const c = brain.calls.get(e.data.id); if (!c) return; brain.calls.delete(e.data.id); e.data.ok ? c.res(e.data.vectors) : c.rej(new Error(e.data.error)); };
    brain.worker.onerror = (e) => { brain.calls.forEach((c) => c.rej(new Error('The AI stopped'))); brain.calls.clear(); };
    await brainCall('init');
    const names = Object.keys(SUBJECT_TEXT);
    const sv = await brainCall('embed', names.map((n) => SUBJECT_TEXT[n]));
    brain.subjects = names.map((n, i) => [n, sv[i]]);
    brain.state = 'ready'; brain.note = ''; pref.set('brain', 'on'); aiModel = null;
    brainChanged();
    learnLibrary();
  } catch (e) {
    if (brain.worker) brain.worker.terminate(); brain.worker = null;
    brain.state = 'failed';
    brain.note = navigator.onLine === false ? 'No connection. Connect to Wi‑Fi or data and try again; it only needs downloading once.' : `The AI couldn’t start (${e.message || e}). Companion keeps working with word matching.`;
    brainChanged();
  }
}
/* Give every saved section a meaning fingerprint (once), a few at a time */
let learning = false;
async function learnLibrary() {
  if (learning || brain.state !== 'ready') return;
  learning = true;
  try {
    for (;;) {
      const todo = [...chunks.values()].filter((c) => !vectors.has(c.id));
      brain.toLearn = todo.length + brain.learned;
      if (!todo.length) break;
      const batch = todo.slice(0, 16);
      const vs = await embed(batch.map((c) => meaningText(c.heading, c.text)));
      if (!vs) break;
      await write((D, C, V) => batch.forEach((c, i) => { if (chunks.has(c.id)) V.put({ id: c.id, v: vs[i] }); }));
      batch.forEach((c, i) => { if (chunks.has(c.id)) vectors.set(c.id, vs[i]); });
      brain.learned += batch.length; brainChanged(true);
    }
    if (brain.learned) { const before = brain.learned; brain.learned = 0; brain.toLearn = 0; if (before > 3) await linkLibrary(); }
  } finally { learning = false; brainChanged(); }
}
/* After learning an existing library, link sections in different documents that cover the same knowledge */
async function linkLibrary() {
  const ids = [...vectors.keys()].filter((id) => chunks.has(id));
  const changed = [];
  for (let i = 0; i < ids.length; i++) {
    const a = chunks.get(ids[i]); const va = vectors.get(ids[i]); const found = [];
    for (let j = 0; j < ids.length; j++) {
      if (i === j) continue; const b = chunks.get(ids[j]); if (b.docId === a.docId) continue;
      const s = dot(va, vectors.get(ids[j])); if (s >= AI.RELATED) found.push([b.id, s]);
    }
    const rel = found.sort((x, y) => y[1] - x[1]).slice(0, 3).map((x) => x[0]);
    if (rel.join() !== (a.related || []).join()) changed.push({ ...a, related: rel });
  }
  if (changed.length) { await write((D, C) => changed.forEach((c) => C.put(c))); changed.forEach((c) => chunks.set(c.id, c)); }
}
let brainRenderTimer;
function brainChanged(soft) {
  clearTimeout(brainRenderTimer);
  brainRenderTimer = setTimeout(() => {
    document.querySelectorAll('[data-brain-status]').forEach((el) => (el.innerHTML = brainStatusHTML()));
    if (!soft && view === 'search') renderBrainCard();
  }, soft ? 250 : 0);
}
function brainStatusHTML() {
  const learned = [...chunks.keys()].filter((id) => vectors.has(id)).length;
  if (brain.state === 'ready') return learning || learned < chunks.size
    ? `<p class="lead">Smart features are on. Companion is learning your library: ${learned.toLocaleString()} of ${plural(chunks.size, 'section', 'sections')} understood so far.</p>`
    : `<p class="lead">Smart features are on. Companion understands the meaning of all ${plural(chunks.size, 'section', 'sections')}, works offline, and nothing leaves this phone.</p><button class="btn quiet" id="brainOff">Turn off smart features</button>`;
  if (brain.state === 'loading') return `<p class="lead">${esc(brain.note)}</p>`;
  if (brain.state === 'unsupported') return `<p class="lead">${esc(brain.note)}</p>`;
  return `${brain.state === 'failed' ? `<p class="notice">${esc(brain.note)}</p>` : ''}<p class="lead">Let Companion understand meaning, not just words: better topic sorting, links between related knowledge, and search that finds answers even when you use different words. It’s a one-time download of about ${BRAIN_MB} MB (best on Wi‑Fi), then it works offline and nothing leaves this phone.</p><button class="btn" id="brainOn">${brain.state === 'failed' ? 'Try again' : 'Turn on smart features'}</button>`;
}
function renderBrainCard() {
  const el = $('brainCard'); if (!el) return;
  const snoozed = +(pref.get('brainSnooze') || 0) > Date.now();
  const show = brain.state === 'off' && !snoozed && pref.get('brain') !== 'off';
  el.innerHTML = show ? `<div class="card brain"><strong>Make Companion smarter</strong><p class="meta">Understand meaning, not just words. One-time download of about ${BRAIN_MB} MB, best on Wi‑Fi. Works offline afterwards.</p><div class="row" style="margin-top:10px"><button class="btn" id="brainOn">Turn on</button><button class="btn quiet" id="brainLater">Not now</button></div></div>`
    : brain.state === 'loading' ? `<p class="summary" data-brain-status>${brainStatusHTML()}</p>` : '';
}

/* ---------------- Library model: topic profiles + duplicate finder (built when needed) ---------------- */
let model = null;
function getModel() {
  if (model) return model;
  const df = new Map(); const topicCounts = new Map();
  const exact = new Map(); const sh = new Map(); const shCount = new Map();
  for (const c of chunks.values()) {
    const counts = termCounts(c.heading, new Map(), 2); termCounts(c.text, counts);
    for (const k of counts.keys()) df.set(k, (df.get(k) || 0) + 1);
    addCounts(topicCounts.get(c.topic) || topicCounts.set(c.topic, new Map()).get(c.topic), counts);
    exact.set(hash(normalize(c.text)), c.id);
    const s = shingles(c.text); shCount.set(c.id, s.size);
    for (const h of s) { const l = sh.get(h); if (l) l.push(c.id); else sh.set(h, [c.id]); }
  }
  model = { N: chunks.size, df, exact, sh, shCount, topics: new Map() };
  for (const [t, counts] of topicCounts) model.topics.set(t, weigh(counts, model));
  // which of your topics is the home for each broad subject
  model.home = new Map(); const homeScore = new Map();
  for (const [t, counts] of topicCounts) {
    const sub = subjectOf(counts); if (!sub) continue;
    const named = t.toLowerCase() === sub.name.toLowerCase();
    const score = sub.score + (named ? 1e6 : 0);
    if (!homeScore.has(sub.name) || score > homeScore.get(sub.name)) { homeScore.set(sub.name, score); model.home.set(sub.name, t); }
  }
  for (const name of Object.keys(SUBJECTS)) { for (const t of topicCounts.keys()) if (t.toLowerCase() === name.toLowerCase()) model.home.set(name, t); }
  return model;
}
/* How much of `text` already exists? -> {kind:'same'|'similar'|null, ref}
   Sampled phrases find likely matches quickly; each likely match is then checked against its full text. */
function textOf(id, extra) { return (extra && extra.text && extra.text.get(id)) || chunks.get(id)?.text || ''; }
function checkDuplicate(text, m, extra) {
  const ex = m.exact.get(hash(normalize(text))) || (extra && extra.exact.get(hash(normalize(text))));
  if (ex) return { kind: 'same', ref: ex, share: 1 };
  const q = shingles(text, true); if (!q.size) return { kind: null };
  const cand = new Map();
  for (const src of extra ? [m.sh, extra.sh] : [m.sh]) {
    for (const h of q) { const l = src.get(h); if (l) for (const id of new Set(l)) cand.set(id, (cand.get(id) || 0) + 1); }
  }
  // count how much of the new text exists anywhere among the likely matches combined,
  // so text that straddles two stored sections is still recognised
  let best = null, bestN = 0; const covered = new Set(); const known = [];
  for (const [id] of [...cand.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)) {
    const full = shingles(textOf(id, extra), true); let n = 0;
    known.push(textOf(id, extra));
    for (const h of q) if (full.has(h)) { n++; covered.add(h); }
    if (n > bestN) { bestN = n; best = id; }
  }
  const share = covered.size / q.size;
  if (q.size < 3) return { kind: share >= 1 ? 'same' : null, ref: best, share };
  if (share >= SAME) return { kind: 'same', ref: best, share, known };
  if (share >= SIMILAR) return { kind: 'similar', ref: best, share, known };
  return { kind: null, share };
}
/* Sentences of `text` that aren't already in the library (for text that is mostly a duplicate).
   Compared by three-word phrases, so a sentence with a word or two changed still counts as known. */
function tri(text) { const w = normalize(text).split(' ').filter(Boolean); const out = new Set(); for (let i = 0; i + 3 <= w.length; i++) out.add(w[i] + ' ' + w[i + 1] + ' ' + w[i + 2]); return out; }
function newSentences(text, knownTexts) {
  const known = new Set(); for (const t of knownTexts) for (const g of tri(t)) known.add(g);
  const sentences = text.split(/(?<=[.!?…])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
  return sentences.filter((sen) => {
    if (normalize(sen).split(' ').length < 6) return false;
    const q = tri(sen); let n = 0;
    for (const g of q) if (known.has(g)) n++;
    return n / q.size < 0.5;
  });
}
function refTitle(ref) {
  if (!ref) return '';
  if (String(ref).startsWith('pending:')) return pending.find((p) => p.key === ref.split(':')[1])?.title || 'another file you picked';
  const c = chunks.get(ref); return c ? (docs.get(c.docId)?.title || c.docTitle) : '';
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

/* ---------------- Reading files ---------------- */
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
/* blocks [{type:'h'|'p', level, text, page}] -> {sections:[{heading,text,page,part}], parts:[name]}
   "parts" are the document's main divisions (its top heading level that occurs at least twice). */
function blocksToSections(blocks, fallbackHeading) {
  const levels = new Map();
  for (const b of blocks) if (b.type === 'h' && b.text.trim()) levels.set(b.level || 1, (levels.get(b.level || 1) || 0) + 1);
  const partLevel = [...levels.keys()].sort((a, b) => a - b).find((l) => levels.get(l) >= 2) ?? null;

  const sections = []; const parts = [fallbackHeading];
  let heading = fallbackHeading, paras = [], page = null, piece = 0, part = 0;
  const flush = () => {
    if (!paras.length) return;
    let buf = [], len = 0, start = paras[0].page;
    const push = () => {
      if (!buf.length) return;
      sections.push({ heading: piece ? `${heading} (continued)` : heading, text: buf.join('\n\n'), page: start, part });
      piece++; buf = []; len = 0;
    };
    for (const p of paras) for (const s of splitLong(p.text)) {
      if (len + s.length > TARGET_CHUNK && buf.length) { push(); start = p.page; }
      buf.push(s); len += s.length + 2;
    }
    push(); paras = [];
  };
  for (const b of blocks) {
    const text = b.text.replace(/[ \t\u00a0]+/g, ' ').trim();
    if (!text) continue;
    if (b.type === 'h') {
      flush(); heading = text.slice(0, 140); piece = 0; page = b.page;
      if (partLevel != null && (b.level || 1) <= partLevel) { parts.push(heading); part = parts.length - 1; }
    } else paras.push({ text, page: b.page ?? page });
  }
  flush();
  return { sections, parts };
}

/* Plain text -> blocks. Handles three styles:
   - Markdown-like (# headings), underlined or ALL CAPS headings
   - normal text with blank lines between paragraphs (short lone lines become headings)
   - text copied out of a PDF: hard line breaks inside sentences, no blank lines, page numbers and
     repeated page headers. Lines are rejoined into paragraphs and headings are found by their shape. */
const ENDS_SENTENCE = /[.!?:;,"”’)\]]$/;
const looksLikeHeading = (line) => line.length >= 3 && line.length < 90 && /^[\p{Lu}\d]/u.test(line) && !ENDS_SENTENCE.test(line) &&
  line.split(/\s+/).length <= 12 && /\p{L}{2}/u.test(line) && !/^[•\-*–]/.test(line);
function textToBlocks(raw) {
  let lines = raw.replace(/\r\n?/g, '\n').replace(/\f/g, '\n').split('\n').map((l) => l.replace(/\s+$/, ''));
  const nonEmpty = lines.filter((l) => l.trim());
  if (!nonEmpty.length) return [];
  const blankShare = (lines.length - nonEmpty.length) / lines.length;
  const lens = nonEmpty.map((l) => l.trim().length).sort((a, b) => a - b);
  const width = lens[Math.floor(lens.length * 0.8)] || 80;
  const wrapped = nonEmpty.length >= 8 && blankShare < 0.08 && width >= 50;

  // page numbers and short lines repeated on several "pages" (running headers/footers)
  const count = new Map();
  for (const l of nonEmpty) { const k = l.trim().replace(/\d+/g, '#'); count.set(k, (count.get(k) || 0) + 1); }
  const isArtifact = (l) => { const t = l.trim(); return /^(page\s*)?\d{1,4}(\s*(of|\/)\s*\d{1,4})?$/i.test(t) || (t.length < 60 && count.get(t.replace(/\d+/g, '#')) >= 2 && !ENDS_SENTENCE.test(t) && wrapped); };

  const blocks = [];
  if (wrapped) {
    lines = nonEmpty.map((l) => l.trim()).filter((l) => !isArtifact(l));
    let para = null;
    const endPara = () => { if (para) { blocks.push({ type: 'p', text: para }); para = null; } };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i], next = lines[i + 1] || '';
      const md = line.match(/^#{1,6}\s+(.+)/);
      const prevEnded = para === null || /[.!?:"”’)]$/.test(para);
      if (md || (prevEnded && looksLikeHeading(line) && line.length < width * 0.8 && (!next || /^[\p{Lu}\d"“•]/u.test(next)))) {
        endPara();
        let text = md ? md[1] : line;
        // a heading that wrapped onto a second short line ("…at a Small" + "Scale")
        if (next && next.length < 30 && !ENDS_SENTENCE.test(next) && line.length > width * 0.4 && (!lines[i + 2] || /^[\p{Lu}\d]/u.test(lines[i + 2]))) { text += ' ' + next; i++; }
        blocks.push({ type: 'h', level: 2, text });
        continue;
      }
      if (para === null) para = line;
      else if (/\p{L}-$/u.test(para) && /^\p{Ll}/u.test(line)) para += line; // keep compound words like well-drained
      else para += ' ' + line;
      // a short line that finishes a sentence ends the paragraph
      if (/[.!?:"”’)]$/.test(line) && line.length < width * 0.85) endPara();
    }
    endPara();
    return blocks;
  }

  let para = [];
  const endPara = () => { if (para.length) { blocks.push({ type: 'p', text: para.join('\n') }); para = []; } };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isArtifact(line)) continue;
    const md = line.match(/^\s{0,3}(#{1,6})\s+(.+)/);
    const prevBlank = i === 0 || !lines[i - 1].trim();
    const nextBlank = i === lines.length - 1 || !lines[i + 1].trim();
    const t = line.trim();
    const caps = prevBlank && nextBlank && t.length > 3 && t.length < 70 && /\p{L}/u.test(t) && t === t.toUpperCase() && !/[.,;]$/.test(t);
    const underlined = i + 1 < lines.length && /^\s*(=+|-+)\s*$/.test(lines[i + 1]) && t && t.length < 80;
    const lone = prevBlank && nextBlank && looksLikeHeading(t) && lines.slice(i + 1).some((l) => l.trim());
    if (md) { endPara(); blocks.push({ type: 'h', level: md[1].length, text: md[2].trim() }); }
    else if (underlined) { endPara(); blocks.push({ type: 'h', level: lines[i + 1].includes('=') ? 1 : 2, text: t }); i++; }
    else if (caps) { endPara(); blocks.push({ type: 'h', level: 1, text: titleCase(t.toLowerCase()) }); }
    else if (lone) { endPara(); blocks.push({ type: 'h', level: 2, text: t }); }
    else if (!t) endPara();
    else para.push(t);
  }
  endPara();
  return blocks;
}
/* The first heading, when the text opens with it, is the document's title */
function takeTitle(blocks) {
  if (blocks[0] && blocks[0].type === 'h' && blocks[0].text.length < 100) return blocks.shift().text.replace(/^(bonus|chapter \d+|part \d+)\s*[:.]\s*/i, '');
  return '';
}

/* Text files: handles Notepad's UTF-8, "Unicode" (UTF-16) and ANSI (Windows-1252) */
function decodeText(buf) {
  const b = new Uint8Array(buf);
  let enc = null, skip = 0;
  if (b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) { enc = 'utf-8'; skip = 3; }
  else if (b[0] === 0xFF && b[1] === 0xFE) { enc = 'utf-16le'; skip = 2; }
  else if (b[0] === 0xFE && b[1] === 0xFF) { enc = 'utf-16be'; skip = 2; }
  else {
    let evenZero = 0, oddZero = 0; const n = Math.min(b.length, 2000);
    for (let i = 0; i < n; i++) if (b[i] === 0) (i % 2 ? oddZero++ : evenZero++);
    if (oddZero > n * 0.2) enc = 'utf-16le'; else if (evenZero > n * 0.2) enc = 'utf-16be';
  }
  let text;
  if (enc) text = new TextDecoder(enc).decode(b.subarray(skip));
  else { try { text = new TextDecoder('utf-8', { fatal: true }).decode(b); } catch (_) { text = new TextDecoder('windows-1252').decode(b); } }
  text = text.replace(/\u0000/g, '');
  const ctrl = (text.slice(0, 4000).match(/[\u0001-\u0008\u000E-\u001F]/g) || []).length;
  if (ctrl > 40) throw new Error('This file doesn’t look like text. Use PDF, Word (.docx) or text files.');
  return text;
}

async function readPdf(buf, name) {
  await loadScript('pdf.min.js');
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'pdf.worker.min.js';
  const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
  let title = '';
  try { const meta = await pdf.getMetadata(); title = (meta.info && meta.info.Title || '').trim(); } catch (_) {}
  const lines = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    setStatus(`Reading ${name}: page ${p} of ${pdf.numPages}`);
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
  const weight = new Map();
  for (const l of lines) weight.set(l.size, (weight.get(l.size) || 0) + l.text.length);
  const body = [...weight.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const freq = new Map();
  for (const l of lines) { const k = l.text.trim().toLowerCase().replace(/\d+/g, '#'); freq.set(k, (freq.get(k) || 0) + 1); }
  const pages = pdf.numPages;
  const isHeading = (l, t) => l.size >= body * 1.15 && t.length < 120 && /\p{L}/u.test(t) && !/[.,;:]$/.test(t);
  const headingSizes = [...new Set(lines.filter((l) => isHeading(l, l.text.trim())).map((l) => l.size))].sort((a, b) => b - a);
  const blocks = []; let para = null;
  for (const l of lines) {
    const t = l.text.replace(/\s+/g, ' ').trim();
    const key = t.toLowerCase().replace(/\d+/g, '#');
    if (pages >= 3 && freq.get(key) >= Math.max(3, pages * 0.5) && t.length < 90) continue;
    if (/^\d{1,4}$/.test(t)) continue;
    const gap = l.prevY != null ? Math.abs(l.prevY - l.y) : 0;
    if (isHeading(l, t)) {
      if (para) { blocks.push(para); para = null; }
      const level = Math.min(headingSizes.indexOf(l.size) + 1, 6);
      const last = blocks[blocks.length - 1];
      if (last && last.type === 'h' && last.page === l.page && last.level === level && last.text.length + t.length < 120) last.text += ' ' + t;
      else blocks.push({ type: 'h', level, text: t, page: l.page });
      continue;
    }
    if (para && (gap > body * 1.9 || l.page !== para.page && /[.!?:]["’”)]?$/.test(para.text))) { blocks.push(para); para = null; }
    if (!para) para = { type: 'p', text: t, page: l.page };
    else if (/[A-Za-z]-$/.test(para.text) && /^\p{Ll}/u.test(t)) para.text = para.text.slice(0, -1) + t;
    else para.text += ' ' + t;
  }
  if (para) blocks.push(para);
  const avgChars = lines.reduce((n, l) => n + l.text.length, 0) / pages;
  return { title, blocks, warning: avgChars < 40 ? 'Very little text was found. Some pages may be scanned pictures, which can’t be read yet.' : '' };
}

async function readDocx(buf) {
  await loadScript('mammoth.browser.min.js');
  const { value: html } = await mammoth.convertToHtml({ arrayBuffer: buf }, { styleMap: ["p[style-name='Title'] => h1.doc-title:fresh", "p[style-name='Subtitle'] => p.doc-subtitle:fresh"] });
  const dom = new DOMParser().parseFromString(html, 'text/html');
  const blocks = []; let title = '';
  // a paragraph written entirely in bold, short and without a full stop, is a heading
  const boldHeading = (el) => {
    const text = el.textContent.replace(/\s+/g, ' ').trim();
    if (!text || text.length > 120 || /[.,;]$/.test(text)) return null;
    const bold = [...el.querySelectorAll('strong')].map((b) => b.textContent).join('').replace(/\s+/g, ' ').trim();
    if (bold.length < text.length * 0.95) return null;
    const letters = text.replace(/[^\p{L}]/gu, '');
    const caps = letters.length > 3 && letters === letters.toUpperCase();
    return { type: 'h', level: caps ? 1 : 2, text: caps ? titleCase(text.toLowerCase()).replace(/\s*\|\s*/g, ': ') : text, bold: true };
  };
  for (const el of dom.body.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,tr')) {
    if (el.tagName === 'P' && el.closest('li,td,th')) continue;
    if (el.classList.contains('doc-title')) { if (!title) title = el.textContent.trim(); continue; }
    if (el.classList.contains('doc-subtitle')) continue;
    if (el.tagName === 'TR') {
      const cells = [...el.children].map((c) => c.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean);
      if (cells.length) blocks.push({ type: 'p', text: cells.join(' | ') });
    } else if (el.tagName === 'LI') {
      const c = el.cloneNode(true); c.querySelectorAll('ul,ol').forEach((n) => n.remove());
      blocks.push({ type: 'p', text: '• ' + c.textContent.trim() });
    } else if (/^H\d$/.test(el.tagName)) blocks.push({ type: 'h', level: +el.tagName[1], text: el.textContent.trim() });
    else blocks.push(boldHeading(el) || { type: 'p', text: el.textContent });
  }
  // bold or heading lines before the first paragraph are the document's title block
  if (!title) {
    const lead = []; while (blocks[0] && blocks[0].type === 'h' && lead.length < 3) lead.push(blocks.shift());
    if (lead.length) {
      const named = lead.filter((h) => h.level > 1 || !h.bold);
      title = (named.length ? named[named.length - 1] : lead[0]).text;
      if (lead.length > 1 && !blocks.some((b) => b.type === 'h')) blocks.unshift(...lead.filter((h) => h.text !== title));
    }
  }
  const merged = [];
  for (const b of blocks) {
    const last = merged[merged.length - 1];
    if (b.type === 'p' && b.text.startsWith('• ') && last && last.type === 'p' && last.text.startsWith('• ')) last.text += '\n' + b.text;
    else merged.push({ ...b });
  }
  return { title, blocks: merged, warning: '' };
}

async function readFile(file) {
  const buf = await file.arrayBuffer();
  const b = new Uint8Array(buf.slice(0, 8));
  const ext = (file.name.match(/\.([^.]+)$/) || [, ''])[1].toLowerCase();
  const isPdf = b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46;
  const isZip = b[0] === 0x50 && b[1] === 0x4B;
  const isOldDoc = b[0] === 0xD0 && b[1] === 0xCF && b[2] === 0x11 && b[3] === 0xE0;
  if (isPdf) return { type: 'pdf', ...(await readPdf(buf, file.name)) };
  if (isOldDoc || ext === 'doc') throw new Error('Old Word files (.doc) can’t be read. Open it in Word or Google Docs and save it as .docx first.');
  if (isZip) {
    if (ext && ext !== 'docx') throw new Error(`.${ext} files aren’t supported. Use PDF, Word (.docx) or text files.`);
    try { return { type: 'docx', ...(await readDocx(buf)) }; } catch (_) { throw new Error('This Word file couldn’t be opened. It may be damaged or password protected.'); }
  }
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'mp3', 'mp4', 'xlsx', 'pptx', 'zip', 'apk'].includes(ext)) throw new Error(`.${ext} files aren’t supported. Use PDF, Word (.docx) or text files.`);
  if (ext === 'rtf') throw new Error('Rich text (.rtf) files can’t be read yet. Save it as .docx or .txt first.');
  const blocks = textToBlocks(decodeText(buf));
  return { type: 'txt', title: takeTitle(blocks), blocks, warning: '' };
}

/* ---------------- Automatic topics ---------------- */
function existingTopic(name) {
  const n = name.trim().toLowerCase();
  for (const t of topicNames()) if (t.toLowerCase() === n) return t;
  return null;
}
function topKeywords(counts, m, n = 6) {
  return [...counts.entries()]
    .map(([k, f]) => [k, (1 + Math.log(f)) * (Math.log((m.N + 1) / ((m.df.get(k) || 0) + 1)) + 1)])
    .sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k);
}
/* Decide a topic for every part of a new document.
   Returns groups: [{name, existing:bool, sectionIdx:[...], keywords}] */
function autoTopics(sections, parts, title, m) {
  // 1. word profile for each part of the document
  const partCounts = parts.map(() => new Map());
  sections.forEach((s) => { termCounts(s.heading, partCounts[s.part], 2); termCounts(s.text, partCounts[s.part]); });
  const items = parts.map((name, i) => ({ name, idx: sections.map((s, j) => (s.part === i ? j : -1)).filter((j) => j >= 0), counts: partCounts[i] }))
    .filter((p) => p.idx.length);
  const docCounts = items.reduce((a, p) => addCounts(a, p.counts), new Map());
  termCounts(title, docCounts, 4);

  // 2. each part goes, in order of preference, to: one of your topics it closely resembles;
  //    your topic for its broad subject; a new topic named after its broad subject
  const groups = new Map();
  const add = (name, existing, item) => {
    const g = groups.get(name) || groups.set(name, { name, existing, sectionIdx: [], counts: new Map() }).get(name);
    g.sectionIdx.push(...item.idx); addCounts(g.counts, item.counts);
  };
  const bestTopic = (v) => {
    let best = null, bestSim = 0;
    for (const [t, tv] of m.topics) { const s = cosine(v, tv); if (s > bestSim) { bestSim = s; best = t; } }
    return bestSim >= TOPIC_MATCH ? best : null;
  };
  const unsure = [];
  for (const it of items) {
    it.v = weigh(it.counts, m);
    const sub = subjectOf(it.counts);
    const t = bestTopic(it.v);
    if (t) add(t, true, it);
    else if (sub && m.home.has(sub.name)) add(m.home.get(sub.name), true, it);
    else if (sub) { const ex = existingTopic(sub.name); add(ex || sub.name, !!ex, it); }
    else unsure.push(it);
  }
  // 3. parts with no clear subject: join the part of this document they resemble most,
  //    else group them together, else join the document's main topic (or the whole document's subject)
  const docSub = subjectOf(docCounts);
  const clusters = [];
  for (const it of unsure) {
    let target = null, bs = CLUSTER_MATCH;
    for (const g of groups.values()) { const s = cosine(it.v, weigh(g.counts, m)); if (s >= bs) { bs = s; target = { g }; } }
    for (const c of clusters) { const s = cosine(it.v, weigh(c.counts, m)); if (s >= bs) { bs = s; target = { c }; } }
    if (target && target.g) add(target.g.name, target.g.existing, it);
    else if (target && target.c) { target.c.items.push(it); addCounts(target.c.counts, it.counts); }
    else clusters.push({ items: [it], counts: new Map(it.counts) });
  }
  const size = (c) => c.items.reduce((n, it) => n + it.idx.reduce((a, j) => a + sections[j].text.length, 0), 0);
  const main = () => [...groups.values()].sort((a, b) => b.sectionIdx.length - a.sectionIdx.length)[0];
  const titleWords = new Set(tokenize(title).map(processTerm).filter(Boolean));
  for (const c of clusters) {
    if (groups.size && (size(c) < 600 || clusters.length + groups.size > 4)) { const g = main(); c.items.forEach((it) => add(g.name, g.existing, it)); continue; }
    let name;
    if (!groups.size && clusters.length === 1 && docSub) name = m.home.get(docSub.name) || docSub.name;
    else if (!groups.size && clusters.length === 1) {
      const kw = topKeywords(c.counts, m, 6); const k = kw.find((w) => titleWords.has(w)) || kw[0];
      const t = bestTopic(weigh(docCounts, m));
      name = t || (k ? titleCase(k) : 'General');
    } else if (c.items.length === 1 && !GENERIC_HEADING.test(c.items[0].name) && c.items[0].name.split(/\s+/).length <= 5 && c.items[0].name !== title) {
      name = c.items[0].name.replace(/^[\d.)\s]+/, '').replace(/[:.]$/, '');
    } else { const kw = topKeywords(c.counts, m, 1); name = kw[0] ? titleCase(kw[0]) : 'General'; }
    const ex = existingTopic(name);
    c.items.forEach((it) => add(ex || name, !!ex, it));
  }
  // 4. a part too small to stand alone joins the document's main topic
  if (groups.size > 1) {
    const g0 = main();
    for (const g of [...groups.values()]) {
      if (g === g0) continue;
      const chars = g.sectionIdx.reduce((a, j) => a + sections[j].text.length, 0);
      if (chars < 150 && !g.existing) { g0.sectionIdx.push(...g.sectionIdx); groups.delete(g.name); }
    }
  }
  return [...groups.values()].map((g) => ({ name: g.name, existing: g.existing, sectionIdx: g.sectionIdx.sort((a, b) => a - b), keywords: topKeywords(g.counts, m, 5) }));
}

/* ---------------- Meaning-based (AI) topics and related knowledge ---------------- */
let aiModel = null;
function getAiModel() {
  if (aiModel) return aiModel;
  const byTopic = new Map();
  for (const c of chunks.values()) { const v = vectors.get(c.id); if (!v) continue; (byTopic.get(c.topic) || byTopic.set(c.topic, { vs: [], ws: [] }).get(c.topic)).vs.push(v); byTopic.get(c.topic).ws.push(Math.sqrt(c.text.length)); }
  const topics = new Map(); for (const [t, x] of byTopic) topics.set(t, centroid(x.vs, x.ws));
  // which of your topics is the home of each broad subject
  const home = new Map(); const homeScore = new Map();
  for (const [t, v] of topics) {
    const sub = bestSubject(v); if (!sub) continue;
    if (!homeScore.has(sub.name) || sub.score > homeScore.get(sub.name)) { homeScore.set(sub.name, sub.score); home.set(sub.name, t); }
  }
  for (const t of topics.keys()) for (const n of Object.keys(SUBJECT_TEXT)) if (t.toLowerCase() === n.toLowerCase()) home.set(n, t);
  aiModel = { topics, home };
  return aiModel;
}
function bestSubject(v) {
  if (!brain.subjects || !v) return null;
  const sc = brain.subjects.map(([n, sv]) => [n, dot(v, sv)]).sort((a, b) => b[1] - a[1]);
  return sc[0][1] >= AI.SUBJECT && sc[0][1] - sc[1][1] >= AI.SUBJECT_LEAD ? { name: sc[0][0], score: sc[0][1], lead: sc[0][1] - sc[1][1] } : null;
}
function bestTopic(v, M) {
  let best = null, bs = 0;
  for (const [t, tv] of M.topics) { const s = dot(v, tv); if (s > bs) { bs = s; best = t; } }
  return { topic: best, score: bs };
}
function cleanTitle(t) {
  let w = t.replace(/^(bonus|chapter \d+|part \d+|pillar \d+)\s*[:.\-–]\s*/i, '').replace(/^(a|an|the)\s+(practical\s+|short\s+|complete\s+)?(guide|introduction|handbook)\s+(to|on)\s+/i, '')
    .replace(/^\d+[.)]\s*/, '').replace(/[:.]$/, '').split(/\s+/).filter(Boolean);
  if (w.length > 6) { w = w.slice(0, 6); while (w.length > 2 && STOP.has(w[w.length - 1].toLowerCase())) w.pop(); }
  return w.join(' ');
}
/* Decide a topic for every part of a new document, by meaning.
   1. A document is one theme by default.
   2. A block that is far more like itself than like the rest (a "bonus" chapter), or a single section that
      doesn't fit the document at all, is split out.
   3. A document with no common theme is sorted part by part.
   4. Your own topics come first; then your topic for the part's broad subject; then a new topic. */
function aiTopics(sections, vecs, title) {
  const M = getAiModel();
  const units = [];
  sections.forEach((s, i) => { const h = baseHeading(s.heading); const u = units[units.length - 1];
    if (u && u.heading === h && u.part === s.part) u.idx.push(i); else units.push({ heading: h, part: s.part, idx: [i] }); });
  units.forEach((u) => { u.len = u.idx.reduce((a, i) => a + sections[i].text.length, 0); u.v = centroid(u.idx.map((i) => vecs[i])); });
  const W = (list) => list.map((u) => Math.sqrt(u.len));
  units.forEach((u, k) => { const others = units.filter((_, j) => j !== k); u.fit = others.length ? dot(u.v, centroid(others.map((o) => o.v), W(others))) : 1; });
  const fits = units.map((u) => u.fit).sort((a, b) => a - b);
  const medianFit = fits[Math.floor(fits.length / 2)];
  const noTheme = units.length >= 2 && medianFit < AI.NO_THEME;

  const blocks = []; // groups of unit indexes that get their own topic decision
  if (noTheme) {
    units.forEach((u, k) => blocks.push({ units: [k] }));
    for (;;) { // join unrelated parts that are alike
      let bi = -1, bj = -1, bs = AI.CLUSTER;
      for (let i = 0; i < blocks.length; i++) for (let j = i + 1; j < blocks.length; j++) {
        const s = dot(centroid(blocks[i].units.map((k) => units[k].v)), centroid(blocks[j].units.map((k) => units[k].v)));
        if (s >= bs) { bs = s; bi = i; bj = j; }
      }
      if (bi < 0) break; blocks[bi].units.push(...blocks[bj].units); blocks.splice(bj, 1);
    }
  } else {
    const separate = new Set();
    const partIds = [...new Set(units.map((u) => u.part))];
    if (partIds.length >= 3) for (const pid of partIds) {
      const mine = units.map((u, k) => (u.part === pid ? k : -1)).filter((k) => k >= 0);
      const secIdx = mine.flatMap((k) => units[k].idx); if (secIdx.length < 2) continue;
      let coh = 0, n = 0; for (const a of secIdx) for (const b of secIdx) if (a < b) { coh += dot(vecs[a], vecs[b]); n++; } coh /= n;
      const rest = units.filter((u) => u.part !== pid);
      const vsRest = dot(centroid(mine.map((k) => units[k].v), mine.map((k) => Math.sqrt(units[k].len))), centroid(rest.map((u) => u.v), W(rest)));
      if (coh >= AI.BLOCK_COHESION && coh >= AI.BLOCK_RATIO * vsRest) { blocks.push({ units: mine, block: true }); mine.forEach((k) => separate.add(k)); }
    }
    units.forEach((u, k) => { if (!separate.has(k) && units.length >= 3 && u.fit < AI.OUTLIER && u.fit < medianFit - 0.15) { blocks.push({ units: [k], outlier: true }); separate.add(k); } });
    const body = units.map((_, k) => k).filter((k) => !separate.has(k));
    if (body.length) blocks.unshift({ units: body, body: true });
  }

  const groups = new Map();
  const add = (name, existing, idxs) => { const g = groups.get(name) || groups.set(name, { name, existing, sectionIdx: [] }).get(name); g.sectionIdx.push(...idxs); };
  for (const b of blocks) {
    const us = b.units.map((k) => units[k]);
    const v = centroid(us.map((u) => u.v), us.map((u) => Math.sqrt(u.len)));
    const idxs = us.flatMap((u) => u.idx);
    // inside a document's main body, a part that clearly belongs to another of your topics goes there
    if (b.body && us.length > 1) {
      const bodyTopic = bestTopic(v, M);
      for (const u of [...us]) {
        const t = bestTopic(u.v, M);
        if (t.topic && t.score >= AI.TOPIC + 0.1 && t.topic !== bodyTopic.topic && t.score >= dot(u.v, bodyTopic.topic ? M.topics.get(bodyTopic.topic) : v) + 0.15) {
          add(t.topic, true, u.idx); us.splice(us.indexOf(u), 1);
        }
      }
      if (!us.length) continue;
    }
    const left = us.flatMap((u) => u.idx);
    const t = bestTopic(v, M);
    if (t.topic && t.score >= AI.TOPIC) { add(t.topic, true, left); continue; }
    // broad subject: of the whole block if its parts agree, else none
    const votes = new Map(); us.forEach((u) => { const sb = bestSubject(u.v); if (sb) votes.set(sb.name, (votes.get(sb.name) || 0) + u.len); });
    const total = us.reduce((a, u) => a + u.len, 0);
    const top = [...votes.entries()].sort((a, c) => c[1] - a[1])[0];
    const whole = bestSubject(v);
    let subject = null;
    if (us.length === 1) subject = whole && whole.name;
    else if (top && top[1] / total >= 0.5) subject = top[0];
    else if (top && whole && top[0] === whole.name && (top[1] / total >= 0.35 || (top[1] / total >= 0.25 && whole.lead >= 0.08))) subject = top[0]; // leaning one way, and the whole agrees
    if (subject) { const home = M.home.get(subject); const ex = home || existingTopic(subject); add(ex || subject, !!ex, left); continue; }
    // no single subject: name it after the document (main body) or its heading (split-out part)
    let name = b.body ? cleanTitle(title) : cleanTitle(us[0].heading);
    if (!name || GENERIC_HEADING.test(name)) name = cleanTitle(title) || 'General';
    const ex = existingTopic(name); add(ex || name, !!ex, left);
  }
  const m = getModel();
  return [...groups.values()].map((g) => {
    const counts = new Map(); g.sectionIdx.forEach((i) => { termCounts(sections[i].heading, counts, 2); termCounts(sections[i].text, counts); });
    return { ...g, existing: !!existingTopic(g.name), sectionIdx: g.sectionIdx.sort((a, b) => a - b), keywords: topKeywords(counts, m, 5) };
  });
}
/* For each new section, the saved sections (in other documents) that cover the same knowledge */
function findRelated(vecs) {
  const lib = [...vectors.entries()].filter(([id]) => chunks.has(id));
  return vecs.map((v) => {
    const found = [];
    for (const [id, lv] of lib) { const s = dot(v, lv); if (s >= AI.RELATED) found.push([id, s]); }
    return found.sort((a, b) => b[1] - a[1]).slice(0, 3).map((x) => x[0]);
  });
}

/* ---------------- Topics and library helpers ---------------- */
function topicStats() {
  const m = new Map(); // topic -> {sections, docs:Set}
  for (const c of chunks.values()) {
    const s = m.get(c.topic) || m.set(c.topic, { sections: 0, docs: new Set() }).get(c.topic);
    s.sections++; s.docs.add(c.docId);
  }
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}
const topicNames = () => topicStats().map(([t]) => t);
const docChunks = (docId) => [...chunks.values()].filter((c) => c.docId === docId).sort((a, b) => a.order - b.order);
function docTopics(docId) {
  const m = new Map(); for (const c of docChunks(docId)) m.set(c.topic, (m.get(c.topic) || 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t);
}

async function persistStorage() {
  try { if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist(); } catch (_) {}
}
/* sections: [{heading,text,page,topic}] */
async function saveDoc({ title, type, sections, keywords }) {
  const doc = { id: uid(), title: title.trim() || 'Untitled', type, added: Date.now(), sections: sections.length, chars: sections.reduce((n, s) => n + s.text.length, 0), keywords };
  const cs = sections.map((s, i) => ({ id: uid(), docId: doc.id, docTitle: doc.title, topic: s.topic, heading: s.heading, text: s.text, order: i, page: s.page ?? null, related: (s.related || []).filter((r) => chunks.has(r)) }));
  const tc = new Map(); cs.forEach((c) => tc.set(c.topic, (tc.get(c.topic) || 0) + 1));
  doc.topic = [...tc.entries()].sort((a, b) => b[1] - a[1])[0][0];
  // link back: the older sections now also point to the new ones
  const back = new Map();
  cs.forEach((c) => c.related.forEach((r) => { const o = back.get(r) || { ...chunks.get(r), related: [...(chunks.get(r).related || [])] }; if (!o.related.includes(c.id)) o.related.push(c.id); back.set(r, o); }));
  const vs = sections.map((s, i) => (s.vector ? { id: cs[i].id, v: s.vector } : null)).filter(Boolean);
  await write((D, C, V) => { D.put(doc); cs.forEach((c) => C.put(c)); back.forEach((c) => C.put(c)); vs.forEach((x) => V.put(x)); });
  docs.set(doc.id, doc); cs.forEach((c) => { chunks.set(c.id, c); index.add(indexable(c)); });
  back.forEach((c) => chunks.set(c.id, c)); vs.forEach((x) => vectors.set(x.id, x.v));
  if (vs.length < cs.length) setTimeout(learnLibrary, 500);
  persistStorage();
  return doc;
}
async function deleteDoc(id) {
  const cs = docChunks(id);
  await write((D, C, V) => { D.delete(id); cs.forEach((c) => { C.delete(c.id); V.delete(c.id); }); });
  cs.forEach((c) => { chunks.delete(c.id); index.discard(c.id); vectors.delete(c.id); });
  docs.delete(id);
}
/* Change chunks (and keep their documents' summary in step) */
async function updateChunks(list, changes) {
  const updated = list.map((c) => ({ ...c, ...changes }));
  updated.forEach((c) => chunks.set(c.id, c));
  const touched = new Set(updated.map((c) => c.docId));
  const ds = [...touched].map((id) => ({ ...docs.get(id), topic: docTopics(id)[0], ...(changes.docTitle ? { title: changes.docTitle } : {}) }));
  await write((D, C) => { updated.forEach((c) => C.put(c)); ds.forEach((d) => D.put(d)); });
  ds.forEach((d) => docs.set(d.id, d));
  updated.forEach((c) => index.replace(indexable(c)));
}

/* ---------------- Search with ranking ---------------- */
let currentTopic = null;
let lastQuery = '';

function parseQuery(q) {
  const phrases = []; const rest = q.replace(/["“”]([^"“”]+)["“”]/g, (_, p) => { phrases.push(p.trim().toLowerCase()); return ' ' + p + ' '; });
  const terms = [];
  for (const tok of tokenize(rest)) { const t = processTerm(tok); if (t && !terms.includes(t)) terms.push(t); }
  return { phrases, terms, raw: q.trim().toLowerCase().replace(/\s+/g, ' ') };
}
const matchesTerm = (p, w) => p === w || (w.length >= 3 && p.startsWith(w));
function positions(text, wanted) {
  const out = []; let pos = 0;
  for (const tok of tokenize(text)) {
    const p = processTerm(tok);
    if (p) for (const w of wanted) if (matchesTerm(p, w)) { out.push({ term: w, pos }); break; }
    pos++;
  }
  return out;
}
function proximity(hits, terms) {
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
function runSearch(q, qv) {
  const { phrases, terms, raw } = parseQuery(q);
  if (!terms.length && !phrases.length && !qv) return [];
  const hits = index.search(terms.join(' ') || q, { filter: currentTopic ? (r) => chunks.get(r.id)?.topic === currentTopic : undefined });
  const out = [];
  for (const h of hits) {
    const c = chunks.get(h.id); if (!c) continue;
    const hay = (c.heading + ' \n ' + c.text).toLowerCase();
    if (phrases.some((p) => !hay.includes(p))) continue;
    const matchedTerms = new Set(h.terms.map(processTerm).filter(Boolean));
    // matched only through a typo allowance (e.g. "heart" ~ "heat")? then it counts for much less
    const realMatch = terms.some((t) => [...matchedTerms].some((m) => matchesTerm(m, t) || matchesTerm(t, m)));
    const coverage = terms.length ? h.queryTerms.length / terms.length : 1;
    const { prox, ordered } = proximity(positions(c.heading + ' ' + c.text, terms), terms);
    const exact = raw.length > 3 && terms.length > 1 && hay.includes(raw) ? 1 : 0;
    const inHeading = terms.length && terms.every((t) => c.heading.toLowerCase().includes(t)) ? 0.4 : 0;
    const score = h.score * (0.35 + coverage * coverage) * (1 + exact + 0.6 * prox + (ordered ? 0.25 : 0) + inHeading) * (realMatch || !terms.length ? 1 : 0.25);
    out.push({ c, score, highlight: new Set([...terms, ...matchedTerms]) });
  }
  out.sort((a, b) => b.score - a.score);
  // meaning: blend in sections that are close in meaning, even when they share no words
  if (qv && vectors.size) {
    const sem = [];
    for (const [id, v] of vectors) {
      const c = chunks.get(id); if (!c || (currentTopic && c.topic !== currentTopic)) continue;
      const s = dot(qv, v); if (s >= AI.SEARCH_MIN - 0.08) sem.push([c, s]);
    }
    sem.sort((a, b) => b[1] - a[1]);
    const kwRank = new Map(out.map((r, i) => [r.c.id, i]));
    const semRank = new Map(sem.map(([c], i) => [c.id, i]));
    const semScore = new Map(sem.map(([c, s]) => [c.id, s]));
    for (const [c, sc] of sem.slice(0, 40)) {
      if (kwRank.has(c.id) || sc < AI.SEARCH_MIN) continue;
      const hay = (c.heading + ' \n ' + c.text).toLowerCase();
      if (phrases.some((p) => !hay.includes(p))) continue;
      out.push({ c, score: 0, highlight: new Set(terms), meaning: true });
    }
    // reciprocal-rank fusion: good in both lists rises to the top
    for (const r of out) {
      const v = vectors.get(r.c.id); const sim = semScore.has(r.c.id) ? semScore.get(r.c.id) : v ? dot(qv, v) : 0.3;
      // a word match that means something else (low meaning score) sinks; one that also means the same rises
      const a = kwRank.has(r.c.id) ? (1 / (8 + kwRank.get(r.c.id))) * Math.max(0.35, Math.min(1.3, 0.4 + sim * 1.5)) : 0;
      const b = semRank.has(r.c.id) ? 1.2 / (8 + semRank.get(r.c.id)) * Math.min(1, (sim - 0.15) / 0.35) : 0;
      r.fused = a + Math.max(0, b);
    }
    out.sort((x, y) => y.fused - x.fused);
  }
  // never show the same text twice
  const seen = new Set();
  return out.filter((r) => { const k = hash(normalize(r.c.text)); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 60);
}
function markText(text, highlight) {
  let out = '', last = 0;
  const hl = [...highlight];
  for (const m of text.matchAll(WORD_RE)) {
    const p = processTerm(m[0]);
    if (p && hl.some((w) => matchesTerm(p, w))) { out += esc(text.slice(last, m.index)) + '<mark>' + esc(m[0]) + '</mark>'; last = m.index + m[0].length; }
  }
  return out + esc(text.slice(last));
}
function snippet(text, highlight, len = 230) {
  const flat = text.replace(/\s+/g, ' ');
  const hl = [...highlight]; const matches = [];
  for (const m of flat.matchAll(WORD_RE)) { const p = processTerm(m[0]); if (p && hl.some((w) => matchesTerm(p, w))) matches.push({ i: m.index, p }); }
  let start = 0;
  if (matches.length) {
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
  document.querySelectorAll('nav.tabs button').forEach((b) => (b.dataset.tab === tab ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')));
  view = name;
  window.scrollTo(0, 0);
}
function refreshCounts() {
  $('libCount').textContent = docs.size ? plural(docs.size, 'document', 'documents') : '';
  $('topicList').innerHTML = topicNames().map((t) => `<option value="${esc(t)}">`).join('');
}

/* Search screen */
function renderChips() {
  const ts = topicNames();
  if (currentTopic && !ts.includes(currentTopic)) currentTopic = null;
  $('topicChips').innerHTML = ts.length < 2 ? '' :
    `<button class="chip" data-topic="" aria-pressed="${!currentTopic}">All topics</button>` +
    ts.map((t) => `<button class="chip" data-topic="${esc(t)}" aria-pressed="${currentTopic === t}">${esc(t)}</button>`).join('');
}
let searchToken = 0;
async function renderSearch() {
  const q = $('q').value;
  lastQuery = q; const token = ++searchToken;
  $('clearQ').classList.toggle('hidden', !q);
  renderChips(); renderBrainCard();
  const empty = $('searchEmpty'); empty.innerHTML = '';
  $('results').innerHTML = ''; $('summary').textContent = '';
  if (!docs.size) {
    empty.innerHTML = `<div class="empty"><h3>Your library is empty</h3><p>Add notes, PDFs or Word documents. Once they’re in, you can search them any time, even with no data or Wi‑Fi.</p><button class="btn" data-go="add">Add knowledge</button></div>`;
    return;
  }
  if (!q.trim()) {
    const recent = [...docs.values()].sort((a, b) => b.added - a.added).slice(0, 5);
    empty.innerHTML = `<div class="empty"><p>Search ${plural(chunks.size, 'section', 'sections')} across ${plural(docs.size, 'document', 'documents')}. Put words in quotes, like “power factor”, to find that exact phrase.</p></div>` +
      `<p class="summary">Recently added</p><ul class="list">${recent.map((d) => `<li><button data-doc="${d.id}"><span class="name">${esc(d.title)}<span class="sub">${esc(docTopics(d.id).join(', '))}</span></span><span class="n">${plural(d.sections, 'section', 'sections')}</span></button></li>`).join('')}</ul>`;
    return;
  }
  let res = runSearch(q);
  if (brain.state === 'ready' && vectors.size && q.trim().length > 2) {
    paintResults(q, res, true);
    const qv = await embed([q.trim()]);
    if (token !== searchToken) return;
    if (qv) res = runSearch(q, qv[0]);
  }
  paintResults(q, res, false);
}
function paintResults(q, res, provisional) {
  const empty = $('searchEmpty'); empty.innerHTML = '';
  if (!res.length) {
    if (provisional) { $('results').innerHTML = ''; $('summary').textContent = 'Searching by meaning…'; return; }
    empty.innerHTML = `<div class="empty"><h3>Nothing found for “${esc(q.trim())}”</h3><p>Try fewer or different words${currentTopic ? ', or search all topics' : ''}. If you haven’t added this yet, you can add it now.</p><div class="row">${currentTopic ? '<button class="btn quiet" data-alltopics>Search all topics</button>' : ''}<button class="btn quiet" data-go="add">Add knowledge</button></div></div>`;
    return;
  }
  const docCount = new Set(res.map((r) => r.c.docId)).size;
  $('summary').textContent = `${plural(res.length, 'section', 'sections')} in ${plural(docCount, 'document', 'documents')}`;
  $('results').innerHTML = res.map((r) =>
    `<li class="result"><button data-chunk="${r.c.id}"><h3>${markText(r.c.heading, r.highlight)}</h3><p class="src">${sourceLine(r.c)}${r.meaning ? '<span class="tag meaning">Related in meaning</span>' : ''}</p><p class="snip">${snippet(r.c.text, r.highlight)}</p></button></li>`).join('');
}

/* Reader */
let readerChunk = null;
function openChunk(id, from) {
  const c = chunks.get(id); if (!c) return;
  readerChunk = id;
  readerFrom = from || readerFrom;
  const hl = lastQuery && readerFrom === 'search' ? new Set(parseQuery(lastQuery).terms) : new Set();
  const list = docChunks(c.docId); const i = list.findIndex((x) => x.id === id);
  const d = docs.get(c.docId);
  const body = c.text.split(/\n{2,}/).map((p) => `<p>${markText(p, hl).replace(/\n/g, '<br>')}</p>`).join('');
  $('readerBody').innerHTML =
    `<h2>${esc(c.heading)}</h2><p class="src">From ${esc(d.title)}${c.page ? `, page ${c.page}` : ''}. Section ${i + 1} of ${list.length}.</p>` +
    `<div class="topicline"><span>Topic</span><input class="t" id="moveTopic" list="topicList" value="${esc(c.topic)}" aria-label="Topic of this section"><button class="btn quiet" id="moveBtn">Move</button></div>` +
    `<div class="body">${body}</div>` + relatedHTML(c) +
    `<div class="pager"><button class="btn quiet" ${i > 0 ? `data-chunk="${list[i - 1].id}"` : 'disabled'}>‹ Previous</button><button class="btn quiet" ${i < list.length - 1 ? `data-chunk="${list[i + 1].id}"` : 'disabled'}>Next ›</button></div>` +
    `<button class="btn quiet" data-doc="${d.id}">See all sections of this document</button>`;
  show('reader');
}

function relatedHTML(c) {
  const rel = (c.related || []).map((id) => chunks.get(id)).filter(Boolean);
  if (!rel.length) return '';
  return `<div class="related"><h3>Also in your library</h3><p class="small">The same knowledge, written elsewhere. Compare them, and keep or delete as you prefer.</p><ul class="list">${rel.map((r) =>
    `<li><button data-chunk="${r.id}"><span class="name">${esc(baseHeading(r.heading))}<span class="sub">From ${esc(docs.get(r.docId)?.title || r.docTitle)} (${esc(r.topic)})</span></span><span class="n">›</span></button></li>`).join('')}</ul></div>`;
}

/* Library */
async function renderLibrary() {
  const el = $('libBody');
  if (libPath.docId && docs.has(libPath.docId)) {
    const d = docs.get(libPath.docId);
    const list = docChunks(d.id);
    const backTo = libPath.topic && topicNames().includes(libPath.topic) ? libPath.topic : null;
    el.innerHTML = `<button class="back" data-lib="${backTo ? 'topic' : 'root'}">‹ ${esc(backTo || 'Library')}</button>
      <h2 class="title">${esc(d.title)}</h2>
      <p class="lead">Added ${new Date(d.added).toLocaleDateString()}. ${plural(list.length, 'section', 'sections')} in ${esc(docTopics(d.id).join(', '))}.</p>
      <ul class="list">${list.map((c) => `<li><button data-chunk="${c.id}" data-from="library"><span class="name">${esc(c.heading)}<span class="sub">${esc(c.topic)}: ${esc(c.text.slice(0, 80).replace(/\s+/g, ' '))}…</span></span>${c.page ? `<span class="n">p. ${c.page}</span>` : ''}</button></li>`).join('')}</ul>
      <div class="section-gap"><label class="f" for="editTitle">Title</label><div class="row"><input class="t" id="editTitle" value="${esc(d.title)}" style="flex:1;min-width:0"><button class="btn quiet" id="saveTitle">Rename</button></div>
      <label class="f" for="editTopic">Move every section of this document to one topic</label><div class="row"><input class="t" id="editTopic" list="topicList" placeholder="Topic name" style="flex:1;min-width:0"><button class="btn quiet" id="moveAll">Move all</button></div>
      <div class="row" style="margin-top:22px"><button class="btn danger" id="delDoc">Delete document</button></div></div>`;
    return;
  }
  if (libPath.topic) {
    const cs = [...chunks.values()].filter((c) => c.topic === libPath.topic);
    if (!cs.length) { libPath.topic = null; return renderLibrary(); }
    const byDoc = new Map(); cs.forEach((c) => byDoc.set(c.docId, (byDoc.get(c.docId) || 0) + 1));
    const ds = [...byDoc.keys()].map((id) => docs.get(id)).filter(Boolean).sort((a, b) => a.title.localeCompare(b.title));
    el.innerHTML = `<button class="back" data-lib="root">‹ Library</button><h2 class="title">${esc(libPath.topic)}</h2>
      <p class="lead">${plural(cs.length, 'section', 'sections')} from ${plural(ds.length, 'document', 'documents')}</p>
      <ul class="list">${ds.map((d) => `<li><button data-doc="${d.id}"><span class="name">${esc(d.title)}<span class="sub">${byDoc.get(d.id) === d.sections ? 'Whole document' : `${byDoc.get(d.id)} of ${d.sections} sections`}</span></span><span class="n">›</span></button></li>`).join('')}</ul>
      <div class="section-gap"><label class="f" for="renameTopic">Rename this topic</label><div class="row"><input class="t" id="renameTopic" value="${esc(libPath.topic)}" style="flex:1;min-width:0"><button class="btn quiet" id="saveTopic">Rename</button></div>
      <p class="small">Using an existing topic name merges the two topics.</p></div>`;
    return;
  }
  const ts = topicStats();
  let storage = '';
  try {
    if (navigator.storage?.estimate) {
      const { usage } = await navigator.storage.estimate();
      const persisted = navigator.storage.persisted ? await navigator.storage.persisted() : false;
      storage = `Companion is using about ${(usage / 1048576).toFixed(1)} MB on this phone. ${persisted ? 'Your phone has agreed to keep this data permanently.' : 'Your phone may clear this data if it runs very low on space, so keep a backup.'}`;
    }
  } catch (_) {}
  el.innerHTML = `<h2 class="title">Library</h2>
    ${ts.length ? `<p class="lead">${plural(docs.size, 'document', 'documents')} in ${plural(ts.length, 'topic', 'topics')}</p>
    <ul class="list">${ts.map(([t, s]) => `<li><button data-topic-open="${esc(t)}"><span class="name">${esc(t)}<span class="sub">${plural(s.sections, 'section', 'sections')} from ${plural(s.docs.size, 'document', 'documents')}</span></span><span class="n">›</span></button></li>`).join('')}</ul>`
    : `<div class="empty"><h3>No topics yet</h3><p>Topics appear here as you add documents and notes.</p><button class="btn" data-go="add">Add knowledge</button></div>`}
    <div class="section-gap"><h2 class="title" style="font-size:21px">Smart features</h2><div data-brain-status>${brainStatusHTML()}</div></div>
    ${docs.size ? `<div class="section-gap"><h2 class="title" style="font-size:21px">Duplicates</h2>
    <p class="lead">Find knowledge that’s in your library more than once and keep only the first copy.</p>
    <button class="btn quiet" id="dupBtn">Find and remove duplicates</button></div>` : ''}
    <div class="section-gap"><h2 class="title" style="font-size:21px">Backup</h2>
    <p class="lead">${esc(storage)} A backup file holds your whole library. Save one now and then, and keep a copy somewhere safe, such as Google Drive.</p>
    <div class="row"><button class="btn" id="exportBtn" ${docs.size ? '' : 'disabled'}>Save backup file</button><button class="btn quiet" id="importBtn">Restore from backup</button></div>
    <input type="file" id="importInput" class="hidden" accept=".json,application/json"></div>
    <p class="small section-gap">Companion ${APP_VERSION}. Your library never leaves this phone unless you share a backup file.</p>`;
}

/* ---------------- Adding: analysis shared by files and notes ---------------- */
let pending = [];
const setStatus = (s) => { $('fileStatus').textContent = s; };

async function analyse(item) {
  const m = getModel();
  const { sections, parts } = blocksToSections(item.blocks, item.title);
  item.sections = sections; item.parts = parts;
  item.vectors = null; item.related = null;
  if (brain.state === 'ready' && sections.length) {
    setStatus(`Understanding ${item.name || item.title}…`);
    item.vectors = await embed(sections.map((s) => meaningText(s.heading, s.text)));
  }
  if (item.vectors) {
    item.groups = aiTopics(sections, item.vectors, item.title);
    item.related = findRelated(item.vectors);
  } else item.groups = autoTopics(sections, parts, item.title, m);
}
/* Mark each pending section as new / similar / same, comparing with the library and earlier pending files */
function checkPendingDuplicates(list) {
  const m = getModel();
  const extra = { exact: new Map(), sh: new Map(), text: new Map() };
  for (const p of list) {
    if (p.error) continue;
    p.dup = p.sections.map((s) => {
      const d = checkDuplicate(s.text, m, extra);
      // mostly a duplicate, but with some new sentences: keep just those
      if ((d.kind === 'same' || (d.kind === 'similar' && d.share >= 0.5)) && d.known && d.share < 0.98) {
        const fresh = newSentences(s.text, d.known);
        if (fresh.join(' ').length >= 50) return { kind: 'partial', ref: d.ref, text: fresh.join(' '), count: fresh.length };
      }
      if (d.kind === 'similar' && d.share >= 0.5) return { kind: 'same', ref: d.ref, share: d.share }; // mostly known, nothing new worth keeping
      delete d.known; return d;
    });
    p.sections.forEach((s, i) => {
      if (p.dup[i].kind === 'same') return;
      const id = `pending:${p.key}:${i}`; const t = p.dup[i].kind === 'partial' ? p.dup[i].text : s.text;
      extra.exact.set(hash(normalize(t)), id); extra.text.set(id, t);
      for (const h of shingles(t)) { const l = extra.sh.get(h); if (l) l.push(id); else extra.sh.set(h, [id]); }
    });
  }
}
function dupSummary(p) {
  const same = p.dup.filter((d) => d.kind === 'same'); const sim = p.dup.filter((d) => d.kind === 'similar'); const part = p.dup.filter((d) => d.kind === 'partial');
  const where = (arr) => [...new Set(arr.map((d) => refTitle(d.ref)).filter(Boolean))].slice(0, 3).map((t) => `“${t}”`).join(', ');
  const rel = (p.related || []).filter((r, i) => r && r.length && p.dup[i].kind !== 'same');
  const relDocs = new Map(); rel.forEach((r) => { const t = refTitle(r[0]); if (t) relDocs.set(t, (relDocs.get(t) || 0) + 1); });
  return { same: same.length, similar: sim.length, partial: part.length, partialSentences: part.reduce((n, d) => n + d.count, 0),
    sameWhere: where([...same, ...part]), simWhere: where(sim), all: same.length === p.sections.length,
    related: rel.length, relWhere: [...relDocs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([t]) => `“${t}”`).join(' and ') };
}
/* Sections to save, each with its topic; duplicates left out */
function sectionsToSave(p) {
  const topicOf = new Map();
  p.groups.forEach((g) => g.sectionIdx.forEach((i) => topicOf.set(i, (g.name || '').trim() || 'General')));
  return p.sections.map((s, i) => {
    const d = p.dup[i]; if (d.kind === 'same') return null;
    const out = { ...s, topic: topicOf.get(i) || 'General', vector: p.vectors ? p.vectors[i] : null, related: (p.related && p.related[i]) || [] };
    if (d.kind === 'partial') { out.text = d.text; out.heading = baseHeading(s.heading) + ' (new parts)'; out.vector = null; }
    return out;
  }).filter(Boolean);
}

/* Add: files */
async function handleFiles(files) {
  $('pickFiles').disabled = true;
  for (const file of files) {
    const base = file.name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim() || 'Untitled';
    try {
      setStatus(`Reading ${file.name}…`);
      const r = await readFile(file);
      const title = r.title && r.title.length > 3 && !/^untitled|microsoft word/i.test(r.title) ? r.title : base;
      const item = { key: uid(), title, type: r.type, blocks: r.blocks, warning: r.warning, name: file.name };
      setStatus(`Sorting ${file.name} into topics…`);
      await new Promise((res) => setTimeout(res, 0));
      await analyse(item);
      if (!item.sections.length) throw new Error('No text was found in this file.');
      pending.push(item);
    } catch (e) {
      pending.push({ key: uid(), error: e.message || String(e), name: file.name });
    }
    checkPendingDuplicates(pending);
    renderPending();
  }
  setStatus(''); $('pickFiles').disabled = false;
}
function renderPending() {
  const savable = pending.filter((p) => !p.error && !dupSummary(p).all);
  $('pending').innerHTML = pending.map((p) => {
    if (p.error) return `<div class="card err"><strong>${esc(p.name)}</strong><p class="meta">${esc(p.error)}</p><button class="btn quiet" data-drop="${p.key}">Remove</button></div>`;
    const d = dupSummary(p);
    if (d.all) return `<div class="card warn"><strong>${esc(p.name)}</strong><p class="meta">Everything in this file is already in your library${d.sameWhere ? `, in ${esc(d.sameWhere)}` : ''}. It won’t be added again.</p><button class="btn quiet" data-drop="${p.key}">OK, remove</button></div>`;
    const notices = [];
    if (d.same) notices.push(`<p class="notice">${plural(d.same, 'section is', 'sections are')} already in your library${d.sameWhere ? ` (in ${esc(d.sameWhere)})` : ''} and will be skipped.</p>`);
    if (p.vectors) notices.push(`<p class="small ai-note">Sorted by meaning</p>`);
    if (d.partial) notices.push(`<p class="notice">${plural(d.partial, 'section was', 'sections were')} mostly in your library already. Only ${plural(d.partialSentences, 'new sentence', 'new sentences')} from ${d.partial === 1 ? 'it' : 'them'} will be kept.</p>`);
    if (d.related) notices.push(`<p class="notice">${plural(d.related, 'section covers', 'sections cover')} the same knowledge as ${esc(d.relWhere || 'sections already in your library')}, in different words. ${d.related === 1 ? 'It' : 'They'} will be added and linked, so you can compare them later.</p>`);
    if (d.similar) notices.push(`<p class="notice">${plural(d.similar, 'section is', 'sections are')} similar to knowledge you already have${d.simWhere ? ` in ${esc(d.simWhere)}` : ''}. ${d.similar === 1 ? 'It' : 'They'} will be added, so check you need both.</p>`);
    const groups = p.groups.map((g, gi) => {
      const kept = g.sectionIdx.filter((i) => p.dup[i].kind !== 'same');
      if (!kept.length) return '';
      const heads = kept.slice(0, 4).map((i) => p.sections[i].heading.replace(/ \(continued\)$/, ''));
      const isExisting = !!existingTopic(g.name);
      return `<div class="group"><div class="row"><input class="t" data-group="${gi}" list="topicList" value="${esc(g.name)}" aria-label="Topic name" style="flex:1;min-width:0"><span class="tag ${isExisting ? '' : 'new'}">${isExisting ? 'Existing topic' : 'New topic'}</span></div>
        <p class="meta">${plural(kept.length, 'section', 'sections')}: ${esc([...new Set(heads)].join('; '))}${kept.length > 4 ? '…' : ''}</p></div>`;
    }).join('');
    const multi = p.groups.filter((g) => g.sectionIdx.some((i) => p.dup[i].kind !== 'same')).length > 1;
    return `<div class="card" data-key="${p.key}">
      <div class="meta">${esc(p.name)}: ${plural(p.sections.length, 'section', 'sections')}${p.warning ? `. ${esc(p.warning)}` : ''}</div>
      ${notices.join('')}
      <label class="f">Title</label><input class="t" data-f="title" value="${esc(p.title)}">
      <label class="f">${multi ? `Companion found ${p.groups.length} topics in this file` : 'Topic'}</label>
      <p class="small" style="margin:0 0 6px">${multi ? 'Rename any topic, or type an existing topic’s name to merge into it.' : 'Rename it, or type an existing topic’s name to file it there.'}</p>
      ${groups}
      <div class="row" style="margin-top:10px">${multi ? `<button class="btn quiet" data-onetopic="${p.key}">Use one topic for all</button>` : ''}<button class="btn quiet" data-drop="${p.key}">Don’t add</button></div>
    </div>`;
  }).join('');
  $('pendingActions').classList.toggle('hidden', !pending.length);
  $('savePending').disabled = !savable.length;
  $('savePending').textContent = savable.length > 1 ? `Save ${savable.length} documents to library` : 'Save to library';
}
async function savePending() {
  const ok = pending.filter((p) => !p.error && !dupSummary(p).all);
  if (!ok.length) return;
  $('savePending').disabled = true;
  try {
    let skipped = 0;
    for (const p of ok) {
      setStatus(`Saving ${p.title}…`);
      const secs = sectionsToSave(p); skipped += p.sections.length - secs.length;
      if (secs.length) await saveDoc({ title: p.title, type: p.type, sections: secs, keywords: p.groups.flatMap((g) => g.keywords).slice(0, 8) });
    }
    toast(`${ok.length > 1 ? `Saved ${ok.length} documents` : `Saved “${ok[0].title}”`}${skipped ? `. ${plural(skipped, 'duplicate section', 'duplicate sections')} skipped.` : ''}`);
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
  const item = { key: uid(), title, type: 'note', blocks: textToBlocks(text) };
  await analyse(item); checkPendingDuplicates([item]);
  const d = dupSummary(item);
  if (d.all) { toast(`This is already in your library${d.sameWhere ? `, in ${d.sameWhere}` : ''}. Nothing new to add.`, 4500); return; }
  const chosen = $('noteTopic').value.trim();
  if (chosen) item.groups = [{ name: existingTopic(chosen) || chosen, sectionIdx: item.sections.map((_, i) => i), keywords: [] }];
  const secs = sectionsToSave(item);
  try {
    await saveDoc({ title, type: 'note', sections: secs, keywords: item.groups.flatMap((g) => g.keywords).slice(0, 8) });
    $('noteTitle').value = ''; $('noteText').value = ''; $('noteTopic').value = '';
    refreshCounts();
    const topicsUsed = [...new Set(secs.map((s) => s.topic))];
    let msg = `Saved “${title}” in ${topicsUsed.join(', ')}`;
    if (d.same) msg += `. ${plural(d.same, 'part was', 'parts were')} already in your library and skipped`;
    if (d.partial) msg += `. Only the new sentences were kept`;
    if (d.similar) msg += `. Similar knowledge exists in ${d.simWhere}`;
    if (d.related) msg += `. Linked to related knowledge in ${d.relWhere}`;
    toast(msg, 5000);
  } catch (e) { toast('Saving failed: ' + (e.message || e)); }
}

/* Duplicates cleanup */
function findLibraryDuplicates() {
  const exact = new Map(); const sh = new Map(); const remove = [];
  const ordered = [...chunks.values()].sort((a, b) => (docs.get(a.docId)?.added || 0) - (docs.get(b.docId)?.added || 0) || a.order - b.order);
  for (const c of ordered) {
    const r = checkDuplicate(c.text, { exact, sh }, null);
    if (r.kind === 'same' && chunks.get(r.ref)?.docId !== c.docId) { remove.push(c); continue; }
    if (r.kind === 'same' && hash(normalize(chunks.get(r.ref).text)) === hash(normalize(c.text))) { remove.push(c); continue; }
    exact.set(hash(normalize(c.text)), c.id);
    for (const h of shingles(c.text)) { const l = sh.get(h); if (l) l.push(c.id); else sh.set(h, [c.id]); }
  }
  return remove;
}
async function cleanDuplicates() {
  const remove = findLibraryDuplicates();
  if (!remove.length) { toast('No duplicates found. Your library is clean.'); return; }
  const byDoc = new Map(); remove.forEach((c) => byDoc.set(c.docId, (byDoc.get(c.docId) || 0) + 1));
  const emptied = [...byDoc].filter(([id, n]) => docs.get(id).sections <= n || docChunks(id).length <= n).map(([id]) => docs.get(id));
  const msg = `Found ${plural(remove.length, 'duplicate section', 'duplicate sections')} in ${plural(byDoc.size, 'document', 'documents')}. The first copy of each is kept.` +
    (emptied.length ? ` ${emptied.length === 1 ? `“${emptied[0].title}” is` : `${emptied.length} documents are`} a complete copy and will be removed.` : '') + ' Remove the duplicates?';
  if (!confirm(msg)) return;
  const emptiedIds = new Set(emptied.map((d) => d.id));
  const keepDocs = [...byDoc.keys()].filter((id) => !emptiedIds.has(id));
  await write((D, C, V) => { remove.forEach((c) => { C.delete(c.id); V.delete(c.id); }); emptiedIds.forEach((id) => D.delete(id)); });
  remove.forEach((c) => { chunks.delete(c.id); index.discard(c.id); vectors.delete(c.id); });
  emptiedIds.forEach((id) => docs.delete(id));
  const updated = keepDocs.map((id) => ({ ...docs.get(id), sections: docChunks(id).length, topic: docTopics(id)[0] }));
  if (updated.length) await write((D) => updated.forEach((d) => D.put(d)));
  updated.forEach((d) => docs.set(d.id, d));
  refreshCounts(); renderLibrary();
  toast(`Removed ${plural(remove.length, 'duplicate section', 'duplicate sections')}`);
}

/* Backup */
async function exportBackup() {
  // meaning fingerprints aren't included: Companion recreates them after a restore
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
    refreshCounts(); renderLibrary(); persistStorage(); learnLibrary();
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
  if (b.dataset.doc) { libPath = { topic: view === 'library' ? libPath.topic : null, docId: b.dataset.doc }; readerFrom = 'library'; return go('library'); }
  if (b.dataset.topicOpen) { libPath = { topic: b.dataset.topicOpen, docId: null }; return go('library'); }
  if (b.dataset.lib) { libPath = b.dataset.lib === 'root' ? { topic: null, docId: null } : { topic: libPath.topic, docId: null }; return go('library'); }
  if (b.hasAttribute('data-topic')) { currentTopic = b.dataset.topic || null; return renderSearch(); }
  if (b.hasAttribute('data-alltopics')) { currentTopic = null; return renderSearch(); }
  if (b.dataset.drop) { pending = pending.filter((p) => p.key !== b.dataset.drop); checkPendingDuplicates(pending); return renderPending(); }
  if (b.dataset.onetopic) {
    const p = pending.find((x) => x.key === b.dataset.onetopic);
    const first = p.groups.find((g) => g.sectionIdx.some((i) => p.dup[i].kind !== 'same')) || p.groups[0];
    p.groups = [{ name: first.name, sectionIdx: p.sections.map((_, i) => i), keywords: p.groups.flatMap((g) => g.keywords).slice(0, 5) }];
    return renderPending();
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
    case 'dupBtn': return cleanDuplicates();
    case 'brainOn': return startBrain(true);
    case 'brainLater': pref.set('brainSnooze', String(Date.now() + 7 * 864e5)); return renderBrainCard();
    case 'brainOff':
      if (!confirm('Turn off smart features? Companion will go back to matching words. Your knowledge stays as it is.')) return;
      pref.set('brain', 'off'); if (brain.worker) brain.worker.terminate(); brain.worker = null; brain.state = 'off'; return brainChanged();
    case 'moveBtn': {
      const c = chunks.get(readerChunk); const to = $('moveTopic').value.trim();
      if (!c || !to || to === c.topic) return;
      const name = existingTopic(to) || to;
      await updateChunks([c], { topic: name }); refreshCounts(); toast(`Moved to ${name}`); return openChunk(c.id);
    }
    case 'saveTitle': {
      const title = $('editTitle').value.trim(); if (!title) return toast('The title can’t be empty');
      await updateChunks(docChunks(libPath.docId), { docTitle: title }); refreshCounts(); renderLibrary(); return toast('Renamed');
    }
    case 'moveAll': {
      const to = $('editTopic').value.trim(); if (!to) return toast('Type a topic name first');
      const name = existingTopic(to) || to;
      await updateChunks(docChunks(libPath.docId), { topic: name }); libPath.topic = name; refreshCounts(); renderLibrary(); return toast(`All sections moved to ${name}`);
    }
    case 'delDoc': {
      const d = docs.get(libPath.docId);
      if (!confirm(`Delete “${d.title}” from your library? This can’t be undone unless you have a backup.`)) return;
      await deleteDoc(d.id); libPath.docId = null; refreshCounts(); renderLibrary(); return toast('Document deleted');
    }
    case 'saveTopic': {
      const to = $('renameTopic').value.trim(); const from = libPath.topic;
      if (!to || to === from) return;
      const name = existingTopic(to) && existingTopic(to) !== from ? existingTopic(to) : to;
      await updateChunks([...chunks.values()].filter((c) => c.topic === from), { topic: name });
      libPath.topic = name; if (currentTopic === from) currentTopic = name; refreshCounts(); renderLibrary(); return toast(`Renamed to ${name}`);
    }
  }
});
document.addEventListener('input', (e) => {
  const card = e.target.closest('.card[data-key]'); if (!card) return;
  const p = pending.find((x) => x.key === card.dataset.key); if (!p) return;
  if (e.target.dataset.f) p[e.target.dataset.f] = e.target.value;
  if (e.target.dataset.group != null) p.groups[+e.target.dataset.group].name = e.target.value;
});
document.addEventListener('change', (e) => {
  if (e.target.dataset && e.target.dataset.group != null) {
    // merging: two groups with the same name become one
    const card = e.target.closest('.card[data-key]'); const p = pending.find((x) => x.key === card.dataset.key);
    const merged = new Map();
    for (const g of p.groups) {
      const name = existingTopic(g.name) || g.name.trim() || 'General'; const k = name.toLowerCase();
      if (merged.has(k)) merged.get(k).sectionIdx.push(...g.sectionIdx); else merged.set(k, { ...g, name, sectionIdx: [...g.sectionIdx] });
    }
    p.groups = [...merged.values()]; renderPending();
  }
  if (e.target.id === 'importInput' && e.target.files[0]) { const f = e.target.files[0]; e.target.value = ''; importBackup(f); }
});
let searchTimer;
$('q').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(renderSearch, 160); });
$('searchForm').addEventListener('submit', (e) => { e.preventDefault(); $('q').blur(); renderSearch(); });
$('fileInput').addEventListener('change', (e) => { const f = [...e.target.files]; e.target.value = ''; if (f.length) handleFiles(f); });

/* ---------------- Start ---------------- */
async function start() {
  try {
    db = await openDB();
    const [ds, cs, vs] = await Promise.all([getAll('docs'), getAll('chunks'), getAll('vectors')]);
    ds.forEach((d) => docs.set(d.id, d));
    vs.forEach((x) => vectors.set(x.id, x.v instanceof Float32Array ? x.v : new Float32Array(x.v)));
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
  const params = new URLSearchParams(location.search);
  const shared = [params.get('text'), params.get('url')].filter(Boolean).join('\n\n');
  if (shared) {
    history.replaceState(null, '', location.pathname);
    $('noteTitle').value = params.get('title') || '';
    $('noteText').value = shared;
    setMode(true); show('add');
    toast('Shared text is ready. Check the topic and save it.');
  } else renderSearch();
  if (pref.get('brain') === 'on') setTimeout(() => startBrain(false), 400);
}

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController) toast('Companion has been updated.', 0, { label: 'Restart now', fn: () => location.reload() });
  });
}
start();
