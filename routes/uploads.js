'use strict';
// Upload in Stücken: große Dateien werden in Blöcke geteilt, mehrere Blöcke laufen parallel (schneller, wenn eine einzelne Verbindung der Engpass ist),
// einzelne Blöcke lassen sich wiederholen und ein abgebrochener Upload setzt später dort fort, wo er aufgehört hat.
const crypto = require('crypto');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { app } = require('../lib/app');
const { can, findUser } = require('../lib/auth');
const { DATA, ctxOf, httpError, wrap } = require('../lib/core');
const { diskInfo } = require('../lib/backupUtil');
const { ingestBackup } = require('./backups');
const { startImport } = require('./server');

const DIR = path.join(DATA, '.uploads');
const CHUNK = 16 * 1024 * 1024;
const MAX_SIZE = 64 * 1024 ** 3;
const KINDS = { backup: { perm: 'backups.manage', re: /\.(tar\.gz|tgz)$/i, msg: 'Nur Dateien im Format .tar.gz (oder .tgz) sind möglich' }, server: { perm: 'install', re: /\.(zip|tar\.gz|tgz)$/i, msg: 'Nur .zip, .tar.gz und .tgz sind möglich' } };
fs.mkdirSync(DIR, { recursive: true });
// Liegengebliebene Uploads (älter als zwei Tage) aufräumen
try { for (const n of fs.readdirSync(DIR)) { const f = path.join(DIR, n); if (Date.now() - fs.statSync(f).mtimeMs > 2 * 86400000) fs.rmSync(f, { force: true }); } } catch {}

const sessions = new Map(); // id -> { id, user, kind, name, size, got:Set, file, busy }
const ID_RE = /^[a-f0-9]{24}$/;
const metaFile = (id) => path.join(DIR, id + '.json');
const partFile = (id) => path.join(DIR, id + '.part');
const saveMeta = (s) => fsp.writeFile(metaFile(s.id), JSON.stringify({ id: s.id, user: s.user, kind: s.kind, name: s.name, size: s.size, got: [...s.got] })).catch(() => {});
// Nach einem Neustart des Panels weitermachen können
try {
  for (const n of fs.readdirSync(DIR).filter((x) => x.endsWith('.json'))) {
    const m = JSON.parse(fs.readFileSync(path.join(DIR, n), 'utf8'));
    if (ID_RE.test(m.id) && fs.existsSync(partFile(m.id))) sessions.set(m.id, { ...m, got: new Set(m.got), busy: false });
  }
} catch {}

function mine(req) {
  const id = String(req.params.id);
  const s = ID_RE.test(id) && sessions.get(id);
  if (!s || s.user !== req.user) throw httpError(404, 'Upload nicht gefunden (abgelaufen?)');
  return s;
}
const chunkCount = (size) => Math.ceil(size / CHUNK);
const chunkLen = (s, i) => Math.min(CHUNK, s.size - i * CHUNK);
async function drop(s) { sessions.delete(s.id); await fsp.rm(partFile(s.id), { force: true }).catch(() => {}); await fsp.rm(metaFile(s.id), { force: true }).catch(() => {}); }

// Nach dem Verarbeiten bleibt nur das Ergebnis kurz abrufbar (die Datei ist weg bzw. verschoben)
async function keepResult(s) { s.done = true; await fsp.rm(partFile(s.id), { force: true }).catch(() => {}); await fsp.rm(metaFile(s.id), { force: true }).catch(() => {}); setTimeout(() => sessions.delete(s.id), 10 * 60000).unref(); }

// Upload anlegen (oder einen vorhandenen mit gleicher Datei fortsetzen)
app.post('/api/uploads', wrap(async (req, res) => {
  const { kind, name, size } = req.body || {};
  const k = KINDS[kind];
  if (!k) throw httpError(400, 'Unbekannte Art');
  if (!can(findUser(req.user), k.perm)) throw httpError(403, 'Keine Berechtigung für diese Aktion');
  const nm = path.basename(String(name || ''));
  if (!k.re.test(nm)) throw httpError(400, k.msg);
  const sz = Number(size);
  if (!Number.isInteger(sz) || sz <= 0 || sz > MAX_SIZE) throw httpError(400, 'Ungültige Dateigröße');
  // gleiche Datei vom gleichen Benutzer: fortsetzen
  for (const s of sessions.values()) if (!s.done && s.user === req.user && s.kind === kind && s.name === nm && s.size === sz) return res.json({ id: s.id, chunk: CHUNK, got: [...s.got], resumed: true });
  const mineCount = [...sessions.values()].filter((s) => !s.done && s.user === req.user).length;
  if (mineCount >= 3) throw httpError(409, 'Es sind schon mehrere unfertige Uploads offen. Schließe sie ab oder brich sie ab.');
  const disk = await diskInfo(DIR).catch(() => null);
  if (disk && disk.free < sz * 2.1) throw httpError(507, 'Zu wenig Speicherplatz für den Upload (gebraucht wird etwa das Doppelte der Dateigröße, solange er verarbeitet wird).');
  const id = crypto.randomBytes(12).toString('hex');
  const fh = await fsp.open(partFile(id), 'w'); await fh.truncate(sz); await fh.close(); // Datei in voller Größe anlegen, die Blöcke werden an ihre Stelle geschrieben
  const s = { id, user: req.user, kind, name: nm, size: sz, got: new Set(), busy: false };
  sessions.set(id, s);
  await saveMeta(s);
  res.json({ id, chunk: CHUNK, got: [], resumed: false });
}));
app.get('/api/uploads/:id', wrap(async (req, res) => { const s = mine(req); res.json({ id: s.id, kind: s.kind, name: s.name, size: s.size, chunk: CHUNK, got: [...s.got], job: s.job || null }); }));

// Ein Block (roher Inhalt im Body)
app.put('/api/uploads/:id/:index', wrap(async (req, res) => {
  const s = mine(req);
  const i = Number(req.params.index);
  if (!Number.isInteger(i) || i < 0 || i >= chunkCount(s.size)) throw httpError(400, 'Ungültiger Block');
  const want = chunkLen(s, i);
  let n = 0;
  const out = fs.createWriteStream(partFile(s.id), { flags: 'r+', start: i * CHUNK });
  await new Promise((resolve, reject) => {
    req.on('data', (d) => { n += d.length; if (n > want) { req.destroy(); out.destroy(); reject(httpError(400, 'Block ist größer als erwartet')); } });
    req.on('error', reject); out.on('error', reject);
    out.on('finish', resolve);
    req.on('aborted', () => { out.destroy(); reject(httpError(499, 'Abgebrochen')); });
    req.pipe(out);
  });
  if (n !== want) throw httpError(400, `Block unvollständig (${n} von ${want} Bytes)`);
  s.got.add(i);
  saveMeta(s);
  res.json({ ok: true, got: s.got.size, total: chunkCount(s.size) });
}));

// Fertig: alle Blöcke sind da, die Datei wird verarbeitet
app.post('/api/uploads/:id/finish', wrap(async (req, res) => {
  const s = mine(req);
  if (s.busy || s.done) throw httpError(409, 'Wird schon verarbeitet');
  const missing = [];
  for (let i = 0; i < chunkCount(s.size); i++) if (!s.got.has(i)) missing.push(i);
  if (missing.length) throw httpError(409, `Es fehlen noch ${missing.length} Blöcke. Bitte den Upload fortsetzen.`);
  s.busy = true;
  const file = partFile(s.id);
  try {
    if (s.kind === 'backup') { // Prüfen dauert bei mehreren GB lange: im Hintergrund, mit Fortschritt (GET /api/uploads/:id)
      const ctx = ctxOf(req);
      s.job = { state: 'running', pct: 0, name: '', error: '' };
      const job = s.job;
      ingestBackup(file, s.name, s.size, ctx, (f) => { job.pct = Math.round(f * 100); })
        .then((name) => { job.name = name; job.state = 'done'; return keepResult(s); })
        .catch((e) => { job.state = 'error'; job.error = e.message || 'Fehlgeschlagen'; return keepResult(s); });
      return res.json({ ok: true, started: true });
    }
    startImport(file, s.name, ctxOf(req)); // löscht die Datei selbst, wenn fertig
    sessions.delete(s.id); await fsp.rm(metaFile(s.id), { force: true }).catch(() => {});
    res.json({ ok: true, started: true });
  } catch (e) { s.busy = false; if (e.status && e.status !== 409 && e.status !== 507) await drop(s); throw e; } // eine kaputte Datei wird verworfen, bei „gerade beschäftigt“ bleibt sie zum erneuten Versuch liegen
}));
app.delete('/api/uploads/:id', wrap(async (req, res) => { const s = mine(req); await drop(s); res.json({ ok: true }); }));
