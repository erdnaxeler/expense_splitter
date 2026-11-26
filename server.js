// Expense Splitter — zero-dependency Node server.
// Serves the single-page app and a tiny JSON state API, persisting to a file.
// Runs anywhere Node runs (Railway, Render, a VPS, your laptop). No paywalls.

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data.json');
const INDEX = path.join(__dirname, 'public', 'index.html');

// Keep in sync with CUR in public/index.html. EUR is the base the rates are quoted against.
const CURRENCIES = ['EUR', 'USD'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function emptyState() {
  return { people: [], expenses: [], payments: [], currency: 'EUR', rates: {}, rev: 0, updatedAt: 0 };
}

function readState() {
  try {
    const s = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    if (s && Array.isArray(s.people)) return s;
  } catch (e) {}
  return emptyState();
}

function writeState(s) {
  try {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(s));
    return true;
  } catch (e) {
    console.error('Could not write data file:', e.message);
    return false;
  }
}

// Exchange rates the app looked up: { 'YYYY-MM-DD': { d: 'YYYY-MM-DD', USD: 1.08 } }.
// Only well-formed entries are kept.
function cleanRates(rates) {
  const out = {};
  if (!rates || typeof rates !== 'object') return out;
  for (const [day, v] of Object.entries(rates)) {
    if (!DAY.test(day) || !v || typeof v !== 'object' || !DAY.test(v.d)) continue;
    const entry = { d: v.d };
    let any = false;
    for (const c of CURRENCIES) {
      const n = Number(v[c]);
      if (c !== 'EUR' && isFinite(n) && n > 0) { entry[c] = n; any = true; }
    }
    if (any) out[day] = entry;
  }
  return out;
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readJson(req, res, done) {
  let body = '';
  req.on('data', c => { body += c; if (body.length > 5e6) req.destroy(); }); // 5MB guard
  req.on('end', () => {
    let incoming;
    try { incoming = JSON.parse(body); } catch (e) { return sendJson(res, 400, { error: 'bad json' }); }
    done(incoming);
  });
}

const server = http.createServer((req, res) => {
  // Ignore any query string (chat apps add tracking parameters to shared links).
  const [url, query = ''] = req.url.split('?');

  // Pages loaded before the app was last updated must reload before they read or write data,
  // otherwise an old page can overwrite newer data (or its own saved copy) with a stale list.
  if (url.startsWith('/api/') && !/(^|&)v=2(&|$)/.test(query)) {
    return sendJson(res, 409, { error: 'reload', message: 'This page is out of date. Reload it.' });
  }

  // --- API: read whole state ---
  if (url === '/api/state' && req.method === 'GET') {
    return sendJson(res, 200, readState());
  }

  // --- API: replace whole state ---
  if (url === '/api/state' && req.method === 'POST') {
    return readJson(req, res, incoming => {
      if (!incoming || !Array.isArray(incoming.people)) return sendJson(res, 400, { error: 'bad state' });
      const cur = readState();
      const next = {
        people: incoming.people,
        expenses: Array.isArray(incoming.expenses) ? incoming.expenses : [],
        payments: Array.isArray(incoming.payments) ? incoming.payments : [],
        currency: CURRENCIES.includes(incoming.currency) ? incoming.currency : (cur.currency || 'EUR'),
        // rates are facts about a day, so they are only ever added to
        rates: Object.assign(cleanRates(cur.rates), cleanRates(incoming.rates)),
        rev: (cur.rev || 0) + 1,
        updatedAt: Date.now()
      };
      const ok = writeState(next);
      return sendJson(res, ok ? 200 : 500, ok ? { rev: next.rev, updatedAt: next.updatedAt } : { error: 'write failed' });
    });
  }

  // --- API: add exchange rates without touching anything else ---
  if (url === '/api/rates' && req.method === 'POST') {
    return readJson(req, res, incoming => {
      const add = cleanRates(incoming);
      if (!Object.keys(add).length) return sendJson(res, 400, { error: 'bad rates' });
      const cur = readState();
      const next = Object.assign({}, cur, {
        rates: Object.assign(cleanRates(cur.rates), add),
        rev: (cur.rev || 0) + 1,
        updatedAt: Date.now()
      });
      const ok = writeState(next);
      return sendJson(res, ok ? 200 : 500, ok ? { rev: next.rev, updatedAt: next.updatedAt } : { error: 'write failed' });
    });
  }

  if (url === '/health') { res.writeHead(200); return res.end('ok'); }

  // --- static: the app ---
  if (url === '/' || url === '/index.html') {
    return fs.readFile(INDEX, (err, data) => {
      if (err) { res.writeHead(500); return res.end('index.html missing'); }
      // no-cache = "check with the server first", so phones pick up a new version right away
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  }

  res.writeHead(404); res.end('not found');
});

server.listen(PORT, () => console.log('Expense Splitter running on port ' + PORT));
