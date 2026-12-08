'use strict';
// Backups
const { spawn } = require('child_process');
const multer = require('multer');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { app } = require('../lib/app');
const { S, audit, config, ctxOf, httpError, run, sleep, wrap } = require('../lib/core');
const { pushLog, sendCommand } = require('../lib/minecraft');
const { notify } = require('../lib/notify');
const { assertSpace, copyToTarget, diskInfo, inspectArchive, testTarget, topFolders, verifyArchive } = require('../lib/backupUtil');

const fmtBytes = (n) => (n >= 1024 ** 3 ? (n / 1024 ** 3).toFixed(1) + ' GB' : n >= 1024 ** 2 ? Math.round(n / 1024 ** 2) + ' MB' : Math.round(n / 1024) + ' KB');
// Die Datei wird gleich im Backup-Ordner zwischengespeichert, dann genügt am Ende ein Umbenennen statt Kopieren (bei GB-großen Dateien ein großer Unterschied)
const upload = multer({ dest: path.join(config.backupDir, '.upload-tmp'), limits: { fileSize: 16 * 1024 ** 3, files: 1 } });
// Liegengebliebene Zwischendateien abgebrochener Uploads (älter als ein Tag) aufräumen
try { const d = path.join(config.backupDir, '.upload-tmp'); for (const n of fs.readdirSync(d)) { const f = path.join(d, n); if (Date.now() - fs.statSync(f).mtimeMs > 86400000) fs.rmSync(f, { force: true }); } } catch {}
const copyState = { last: null }; // Ergebnis der letzten Kopie an den zweiten Ort

/* ---- Backups ---- */
const BACKUP_RE = /^[\w.\-]+\.tar\.gz$/;

async function createBackup(prefix = 'backup') {
  if (S.backupBusy) throw httpError(409, 'Backup läuft bereits');
  S.backupBusy = true;
  try {
    await fsp.mkdir(config.backupDir, { recursive: true });
    await assertSpace(config.serverDir, config.backupDir, fmtBytes); // vor dem Sichern: ist genug Platz da?
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const name = `${prefix}-${stamp}.tar.gz`;
    const file = path.join(config.backupDir, name);
    const wasRunning = !!S.proc && S.state === 'running';
    if (wasRunning) { try { sendCommand('save-off'); sendCommand('save-all flush'); } catch {} await sleep(4000); }
    try {
      const base = path.resolve(config.serverDir);
      const baseName = path.basename(base);
      const excludes = (config.backupExclude || []).map((p) => `--exclude=${baseName}/${p}`);
      await run('nice', ['-n', '19', 'tar', '-czf', file, ...excludes, '-C', path.dirname(base), baseName]);
    } catch (e) {
      await fsp.unlink(file).catch(() => {}); // halbfertige Datei nicht liegen lassen
      throw e;
    } finally {
      if (wasRunning && S.proc) { try { sendCommand('save-on'); } catch {} }
    }
    try { await verifyArchive(file); } catch (e) { // ein defektes Backup ist schlimmer als keins: sofort melden und entfernen
      await fsp.unlink(file).catch(() => {});
      throw httpError(500, `Backup ${name} ist beim Prüfen durchgefallen und wurde verworfen. ${e.message}`);
    }
    pushLog(`[Panel] Backup erstellt und geprüft: ${name}`);
    notify('backup', '📦 Backup erstellt', `${name} (${fmtBytes((await fsp.stat(file)).size)})`, 'ok');
    if (config.backupCopy) { // zweiter Ort: ein Fehler macht das Backup selbst nicht ungültig
      try { await copyToTarget(file, config.backupCopy); copyState.last = { t: Date.now(), name, ok: true }; pushLog(`[Panel] Backup kopiert nach ${config.backupCopy}`); }
      catch (e) { const msg = String(e.message).trim().split('\n').pop(); copyState.last = { t: Date.now(), name, ok: false, msg }; pushLog(`[Panel] Kopie an ${config.backupCopy} fehlgeschlagen: ${msg}`); audit(null, 'backup_copy_failed', `${name}: ${msg}`); }
    }
    return name;
  } catch (e) {
    notify('backupFail', '⚠️ Backup fehlgeschlagen', String(e.message).slice(0, 500), 'bad');
    throw e;
  } finally { S.backupBusy = false; }
}
async function listBackups() {
  const names = (await fsp.readdir(config.backupDir)).filter((n) => BACKUP_RE.test(n));
  const items = await Promise.all(names.map(async (n) => {
    const st = await fsp.stat(path.join(config.backupDir, n));
    return { name: n, size: st.size, mtime: st.mtimeMs };
  }));
  return items.sort((a, b) => b.mtime - a.mtime);
}
async function pruneBackups() {
  if (!config.backupKeep) return;
  const auto = (await listBackups()).filter((b) => b.name.startsWith('auto-'));
  for (const b of auto.slice(config.backupKeep)) await fsp.unlink(path.join(config.backupDir, b.name)).catch(() => {});
}
function backupName(req) {
  const n = req.params.name;
  if (!BACKUP_RE.test(n)) throw httpError(400, 'Ungültiger Backup-Name');
  return path.join(config.backupDir, n);
}
app.get('/api/backups', wrap(async (req, res) => {
  const items = await listBackups();
  const disk = await diskInfo(config.backupDir).catch(() => null);
  res.json({ items, busy: S.backupBusy, disk: disk && { ...disk, used: items.reduce((a, b) => a + b.size, 0) }, copy: { target: config.backupCopy || '', last: copyState.last } });
}));
// Ein Backup hochladen (zum Beispiel von einem anderen Server oder aus der Kopie an einem zweiten Ort)
// Nimmt eine fertig hochgeladene Datei als Backup auf (Prüfung, Namen vergeben, in den Backup-Ordner verschieben). Gibt den Namen zurück.
async function ingestBackup(tmpPath, originalName, size, ctx, onProgress) {
  let name = path.basename(String(originalName)).replace(/[^\w.\-]+/g, '_').replace(/^\.+/, '');
  name = name.replace(/\.tgz$/i, '.tar.gz');
  if (!BACKUP_RE.test(name)) throw httpError(400, 'Nur Dateien im Format .tar.gz (oder .tgz) sind möglich');
  await fsp.mkdir(config.backupDir, { recursive: true });
  const disk = await diskInfo(config.backupDir).catch(() => null);
  if (disk && disk.free < size * 1.05) throw httpError(507, `Zu wenig Speicherplatz: frei ${fmtBytes(disk.free)}, die Datei ist ${fmtBytes(size)} groß.`);
  await inspectArchive(tmpPath, null, onProgress); // gültig, sichere Pfade, keine Symlinks – ob alles in „server/“ liegt oder direkt im Archiv, ist beides erlaubt
  if (!name.startsWith('upload-')) name = 'upload-' + name; // „upload-“ wird nie automatisch aufgeräumt
  if (fs.existsSync(path.join(config.backupDir, name))) name = name.replace(/\.tar\.gz$/, '') + '-' + Date.now() + '.tar.gz';
  await fsp.rename(tmpPath, path.join(config.backupDir, name)).catch(async () => { await fsp.copyFile(tmpPath, path.join(config.backupDir, name)); }); // Umbenennen, notfalls Kopieren
  audit(ctx, 'backup_upload', `${name} (${fmtBytes(size)})`);
  return name;
}
// Ein Backup hochladen (einfacher Weg in einer Anfrage; die Oberfläche nutzt für große Dateien den Upload in Stücken, siehe routes/uploads.js)
app.post('/api/backups/upload', upload.single('file'), wrap(async (req, res) => {
  const f = req.file;
  if (!f) throw httpError(400, 'Keine Datei empfangen');
  try { res.json({ ok: true, name: await ingestBackup(f.path, f.originalname, f.size, ctxOf(req)) }); }
  finally { await fsp.unlink(f.path).catch(() => {}); }
}));
// Kopierziel (Ordner oder benutzer@host:/pfad) ausprobieren
app.post('/api/backups/copy-test', wrap(async (req, res) => {
  const spec = await testTarget(req.body.target);
  audit(ctxOf(req), 'backup_copy_test', spec);
  res.json({ ok: true });
}));
// Archiv eines vorhandenen Backups erneut prüfen
app.post('/api/backups/:name/verify', wrap(async (req, res) => {
  const f = backupName(req);
  if (!fs.existsSync(f)) throw httpError(404, 'Backup nicht gefunden');
  try { await verifyArchive(f); } catch (e) { throw httpError(422, e.message); }
  audit(ctxOf(req), 'backup_verify', path.basename(f));
  res.json({ ok: true });
}));
app.post('/api/backups', wrap(async (req, res) => {
  const name = await createBackup('backup');
  audit(ctxOf(req), 'backup_create', name);
  res.json({ ok: true, name });
}));
app.get('/api/backups/:name/download', wrap(async (req, res) => res.download(backupName(req))));
app.delete('/api/backups/:name', wrap(async (req, res) => {
  const f = backupName(req);
  await fsp.unlink(f);
  audit(ctxOf(req), 'backup_delete', path.basename(f));
  res.json({ ok: true });
}));
// Inhalt eines Backups (oberste zwei Ebenen) für die Auswahl beim Wiederherstellen
// „Flach“ = die Dateien liegen direkt im Archiv (wie bei anderen Panels), nicht in einem Ordner „server“
const SERVER_BASE = () => path.basename(path.resolve(config.serverDir));
async function isFlat(file) {
  const tops = await topFolders(file);
  return !(tops.length === 1 && tops[0] === SERVER_BASE());
}
const backupTreeCache = new Map();
async function listBackupTree(file, mtime) {
  const key = file + ':' + mtime;
  if (backupTreeCache.has(key)) return backupTreeCache.get(key);
  const flat = await isFlat(file);
  return new Promise((resolve, reject) => {
    const child = spawn('tar', ['-tzf', file]);
    const tops = new Map();
    let buf = '', base = null, err = '';
    const addLine = (line) => {
      if (!line) return;
      const isDir = line.endsWith('/');
      const parts = line.replace(/\/+$/, '').split('/');
      if (!flat) { // Backups dieses Panels: alles liegt in einem Wurzelordner, der hier abgeschnitten wird
        if (base === null) base = parts[0];
        if (parts[0] !== base || parts.length < 2) return; // der Wurzelordner selbst
      }
      const rest = flat ? parts : parts.slice(1);
      let t = tops.get(rest[0]);
      if (!t) { t = { dir: false, files: 0, kids: new Map(), more: false }; tops.set(rest[0], t); }
      if (rest.length > 1 || isDir) t.dir = true;
      if (!isDir) t.files++;
      if (rest.length >= 2) {
        let k = t.kids.get(rest[1]);
        if (!k) { if (t.kids.size >= 300) { t.more = true; return; } k = { dir: false, files: 0 }; t.kids.set(rest[1], k); }
        if (rest.length > 2 || isDir) k.dir = true;
        if (!isDir) k.files++;
      }
    };
    child.stdout.on('data', (d) => { buf += d.toString('utf8'); const lines = buf.split('\n'); buf = lines.pop(); lines.forEach(addLine); });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('error', (e) => reject(e));
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(err.trim() || 'Backup konnte nicht gelesen werden'));
      addLine(buf);
      const sort = (a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name);
      const entries = [...tops].map(([name, t]) => ({
        name, path: name, dir: t.dir, files: t.files, more: t.more,
        kids: [...t.kids].map(([kn, k]) => ({ name: kn, path: name + '/' + kn, dir: k.dir, files: k.files })).sort(sort),
      })).sort(sort);
      const result = { entries, flat };
      if (backupTreeCache.size > 20) backupTreeCache.clear();
      backupTreeCache.set(key, result);
      resolve(result);
    });
  });
}
// Die Inhaltsliste liest das ganze Archiv und dauert bei großen Welten Minuten. Sie läuft im Hintergrund; die Seite fragt nach (pending).
const treeJobs = new Map(); // Schlüssel -> { promise, error }
app.get('/api/backups/:name/contents', wrap(async (req, res) => {
  const file = backupName(req);
  const st = await fsp.stat(file).catch(() => { throw httpError(404, 'Backup nicht gefunden'); });
  const key = file + ':' + st.mtimeMs;
  let job = treeJobs.get(key);
  if (!job) {
    job = { error: null, done: false };
    job.promise = listBackupTree(file, st.mtimeMs).then((r) => { job.done = true; job.result = r; }, (e) => { job.done = true; job.error = e; });
    treeJobs.set(key, job);
    setTimeout(() => treeJobs.delete(key), 30 * 60 * 1000).unref();
  }
  if (!job.done) await Promise.race([job.promise, new Promise((r) => setTimeout(r, 3000))]); // kleine Archive sind sofort da
  if (!job.done) return res.json({ pending: true });
  treeJobs.delete(key);
  if (job.error) throw httpError(500, job.error.message);
  res.json(job.result);
}));

function cleanRestorePaths(list) {
  if (!Array.isArray(list) || !list.length) throw httpError(400, 'Keine Auswahl getroffen');
  if (list.length > 300) throw httpError(400, 'Zu viele Einträge ausgewählt');
  const out = [...new Set(list.map((p) => String(p).replace(/\/+$/, '')))];
  for (const p of out) {
    if (!p || p.length > 300 || p.startsWith('/') || /\\|\0/.test(p) || p.split('/').some((x) => !x || x === '.' || x === '..')) throw httpError(400, 'Ungültiger Pfad: ' + p);
  }
  return out.filter((p) => !out.some((q) => q !== p && p.startsWith(q + '/'))); // Unterpunkte entfallen, wenn der Ordner schon gewählt ist
}
async function doRestore(file, bodyPaths, ctx) {
  if (Array.isArray(bodyPaths) && bodyPaths.length) { // nur ausgewählte Ordner/Dateien zurückspielen
    const paths = cleanRestorePaths(bodyPaths);
    const base = path.resolve(config.serverDir);
    const baseName = path.basename(base);
    const flat = await isFlat(file);
    if (flat) await inspectArchive(file, null); // fremde Archive vorher auf unsichere Pfade und Symlinks prüfen
    const old = base + '.before-restore';
    await fsp.rm(old, { recursive: true, force: true });
    await fsp.mkdir(old, { recursive: true });
    const moved = [];
    try {
      for (const p of paths) { // aktuellen Stand der gewählten Einträge beiseitelegen
        const src = path.join(base, p);
        if (!fs.existsSync(src)) continue;
        const dst = path.join(old, p);
        await fsp.mkdir(path.dirname(dst), { recursive: true });
        await fsp.rename(src, dst);
        moved.push([src, dst]);
      }
      if (flat) await run('tar', ['-xzf', file, '-C', base, '--no-same-owner', ...paths]);
      else await run('tar', ['-xzf', file, '-C', path.dirname(base), ...paths.map((p) => `${baseName}/${p}`)]);
    } catch (e) { // bei Fehler alles zurücklegen
      for (const [src, dst] of moved.reverse()) {
        await fsp.rm(src, { recursive: true, force: true }).catch(() => {});
        await fsp.mkdir(path.dirname(src), { recursive: true }).catch(() => {});
        await fsp.rename(dst, src).catch(() => {});
      }
      throw e;
    }
    audit(ctx, 'backup_restore', `${path.basename(file)} (Auswahl: ${paths.join(', ').slice(0, 300)})`);
    return `${paths.length} Eintrag/Einträge wiederhergestellt. Der vorherige Stand liegt unter ${old}.`;
  }
  const base = path.resolve(config.serverDir);
  const flat = await isFlat(file);
  // Fremde Archive (Dateien direkt im Archiv) vor dem Austauschen auf unsichere Pfade und Symlinks prüfen; läuft im Hintergrund, bei großen Archiven dauert es
  if (flat) await inspectArchive(file, null);
  const old = base + '.before-restore';
  await fsp.rm(old, { recursive: true, force: true });
  await fsp.rename(base, old);
  try {
    if (flat) { await fsp.mkdir(base, { recursive: true }); await run('tar', ['-xzf', file, '-C', base, '--no-same-owner']); }
    else await run('tar', ['-xzf', file, '-C', path.dirname(base)]);
  } catch (e) {
    await fsp.rm(base, { recursive: true, force: true });
    await fsp.rename(old, base);
    throw e;
  }
  audit(ctx, 'backup_restore', path.basename(file));
  return `Wiederhergestellt${flat ? ' (Archiv ohne Ordner „server“: Dateien direkt in den Server-Ordner entpackt)' : ''}. Der vorherige Stand liegt unter ${old}.`;
}


// Wiederherstellen: wahlweise sofort (Standard) oder als Hintergrundaufgabe (async: true) – bei großen Backups dauert es Minuten, und eine so lange offene Anfrage reißt gern ab
let restoreJob = null; // { name, state: 'running' | 'done' | 'error', startedAt, note, error }
app.post('/api/backups/:name/restore', wrap(async (req, res) => {
  if (S.proc) throw httpError(409, 'Bitte zuerst den Server stoppen');
  const file = backupName(req);
  if (S.restoring || S.backupBusy) throw httpError(409, 'Es läuft gerade ein Backup oder eine Wiederherstellung – bitte warten.');
  const ctx = ctxOf(req);
  if (!req.body.async) {
    S.restoring = true; S.backupBusy = true;
    try { return res.json({ ok: true, note: await doRestore(file, req.body.paths, ctx) }); } finally { S.restoring = false; S.backupBusy = false; }
  }
  if (!fs.existsSync(file)) throw httpError(404, 'Backup nicht gefunden');
  S.restoring = true; S.backupBusy = true;
  restoreJob = { name: path.basename(file), state: 'running', startedAt: Date.now(), note: '', error: '' };
  const job = restoreJob;
  pushLog(`[Panel] Wiederherstellung von ${job.name} gestartet …`);
  doRestore(file, req.body.paths, ctx).then((note) => { job.state = 'done'; job.note = note; pushLog('[Panel] ' + note); })
    .catch((e) => { job.state = 'error'; job.error = e.message || 'Fehlgeschlagen'; pushLog('[Panel] Wiederherstellung fehlgeschlagen: ' + job.error); })
    .finally(() => { S.restoring = false; S.backupBusy = false; });
  res.json({ ok: true, started: true });
}));
app.get('/api/backups/restore-status', (req, res) => res.json(restoreJob || { state: 'idle' }));

module.exports = { createBackup, listBackups, pruneBackups, ingestBackup };
