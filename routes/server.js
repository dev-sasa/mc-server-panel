'use strict';
// Server-Steuerung, Panel-Konfiguration, Passwort, vorhandenen Server einbinden
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { app } = require('../lib/app');
const { parseTarget } = require('../lib/backupUtil');
const { detect } = require('../lib/detect');
const { extractTar, inspectArchive, streamLines } = require('../lib/backupUtil');
const multer = require('multer');
const { pushLog } = require('../lib/minecraft');
const { clearSessionCookie, dropSessions, findUser } = require('../lib/auth');
const { MEM_RE, S, audit, checkPassword, config, ctxOf, hashPassword, httpError, run, saveConfig, wrap } = require('../lib/core');
const { logBuf, sendCommand, startServer, statusObj, stopServer } = require('../lib/minecraft');

/* ---- Server-Steuerung ---- */
app.get('/api/status', (req, res) => res.json(statusObj()));
app.get('/api/log', (req, res) => res.json({ lines: logBuf }));
app.post('/api/server/start', wrap(async (req, res) => { await startServer(); audit(ctxOf(req), 'server_start'); res.json({ ok: true }); }));
app.post('/api/server/stop', wrap(async (req, res) => { stopServer(); audit(ctxOf(req), 'server_stop'); res.json({ ok: true }); }));
app.post('/api/server/restart', wrap(async (req, res) => {
  if (!S.proc) { await startServer(); audit(ctxOf(req), 'server_restart', 'Server lief nicht – nur gestartet'); return res.json({ ok: true }); }
  S.restartAfterStop = true;
  stopServer();
  audit(ctxOf(req), 'server_restart');
  res.json({ ok: true });
}));
app.post('/api/server/kill', wrap(async (req, res) => {
  if (!S.proc) throw httpError(409, 'Server läuft nicht');
  S.stopRequested = true;
  S.proc.kill('SIGKILL');
  audit(ctxOf(req), 'server_kill');
  res.json({ ok: true });
}));
app.post('/api/server/command', wrap(async (req, res) => {
  sendCommand(req.body.cmd);
  audit(ctxOf(req), 'command', req.body.cmd);
  res.json({ ok: true });
}));

/* ---- Panel-Konfiguration ---- */
app.get('/api/config', (req, res) => {
  const { users, discord, webhook, ...rest } = config;
  res.json({ ...rest, serverTime: new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }), serverTz: Intl.DateTimeFormat().resolvedOptions().timeZone });
});
app.put('/api/config', wrap(async (req, res) => {
  const b = req.body;
  if (!MEM_RE.test(b.memMin) || !MEM_RE.test(b.memMax)) throw httpError(400, 'RAM im Format 2G oder 2048M angeben');
  if (!b.jarFile || /[\/\\]/.test(b.jarFile)) throw httpError(400, 'Ungültiger Dateiname für die Server-JAR');
  if (!b.javaPath) throw httpError(400, 'Java-Pfad fehlt');
  const port = parseInt(b.port, 10);
  if (!(port > 0 && port < 65536)) throw httpError(400, 'Ungültiger Panel-Port');
  const times = [...new Set((Array.isArray(b.restartTimes) ? b.restartTimes : []).map(String))];
  if (times.length > 12 || times.some((t) => !/^([01]\d|2[0-3]):[0-5]\d$/.test(t))) throw httpError(400, 'Ungültige Neustart-Zeit (Format HH:MM, höchstens 12 Zeiten)');
  times.sort();
  const bTimes = [...new Set((Array.isArray(b.backupTimes) ? b.backupTimes : []).map(String))];
  if (bTimes.length > 12 || bTimes.some((t) => !/^([01]\d|2[0-3]):[0-5]\d$/.test(t))) throw httpError(400, 'Ungültige Backup-Zeit (Format HH:MM, höchstens 12 Zeiten)');
  bTimes.sort();
  const bEx = [...new Set((Array.isArray(b.backupExclude) ? b.backupExclude : []).map((x) => String(x).trim()).filter(Boolean))];
  if (bEx.length > 50 || bEx.some((x) => x.length > 200 || /[\0\r\n]/.test(x) || x.startsWith('/') || x.split('/').includes('..'))) throw httpError(400, 'Ungültiger Eintrag bei „Nicht sichern“ (relativ zum Server-Ordner, kein „..“, höchstens 50 Zeilen)');
  const bCopy = parseTarget(b.backupCopy); // wirft bei ungültigem Ziel
  const before = { ...config };
  Object.assign(config, {
    javaPath: String(b.javaPath),
    jarFile: String(b.jarFile),
    memMin: b.memMin,
    memMax: b.memMax,
    extraArgs: String(b.extraArgs || ''),
    autoRestart: !!b.autoRestart,
    restartTimes: times,
    backupTimes: bTimes,
    backupExclude: bEx,
    backupCopy: bCopy ? bCopy.spec : '',
    restartWarn: b.restartWarn !== false,
    backupIntervalHours: Math.max(0, parseInt(b.backupIntervalHours, 10) || 0),
    backupKeep: Math.max(0, parseInt(b.backupKeep, 10) || 0),
    port,
  });
  saveConfig();
  const changes = ['javaPath', 'jarFile', 'memMin', 'memMax', 'extraArgs', 'autoRestart', 'restartTimes', 'restartWarn', 'backupIntervalHours', 'backupKeep', 'backupTimes', 'backupExclude', 'backupCopy', 'port']
    .filter((k) => String(before[k]) !== String(config[k])).map((k) => `${k}: ${before[k]} → ${config[k]}`);
  audit(ctxOf(req), 'config_save', changes.join(', ') || 'keine Änderung');
  res.json({ ok: true, note: 'Ein geänderter Panel-Port gilt erst nach Neustart des Panels.' });
}));
/* ---- Vorhandenen Server einbinden: erkennen, was im Server-Ordner liegt, und übernehmen ---- */
app.get('/api/server/detect', wrap(async (req, res) => res.json(await detect())));
app.post('/api/server/adopt', wrap(async (req, res) => {
  if (S.proc) throw httpError(409, 'Bitte zuerst den Server stoppen');
  const b = req.body || {};
  const jar = String(b.jarFile || ''), args = String(b.launchArgsFile || '');
  const base = path.resolve(config.serverDir);
  if (!jar && !args) throw httpError(400, 'Bitte eine Server-Datei oder Argumentdatei angeben');
  if (jar && (/[\/\\]/.test(jar) || !/\.jar$/i.test(jar) || !fs.existsSync(path.join(base, jar)))) throw httpError(400, 'Diese .jar-Datei liegt nicht im Server-Ordner');
  if (args) {
    const full = path.resolve(base, args);
    if (!full.startsWith(base + path.sep) || /\.\./.test(args) || !fs.existsSync(full)) throw httpError(400, 'Diese Argumentdatei liegt nicht im Server-Ordner');
  }
  const type = String(b.type || ''), version = String(b.version || '').trim();
  if (type && !['vanilla', 'paper', 'purpur', 'folia', 'spigot', 'fabric', 'quilt', 'forge', 'neoforge'].includes(type)) throw httpError(400, 'Unbekannte Server-Software');
  if (version && !/^[\w.\-]{1,40}$/.test(version)) throw httpError(400, 'Ungültige Minecraft-Version');
  if (jar) config.jarFile = jar;
  config.launchArgsFile = args;
  config.serverType = type; config.serverVersion = version;
  saveConfig();
  audit(ctxOf(req), 'config_save', `Vorhandenen Server eingebunden: ${args || jar} (${type || '?'} ${version})`);
  res.json({ ok: true });
}));
/* ---- Erster Upload: komplette Server-Dateien (.zip, .tar.gz) hochladen, entpacken und erkennen lassen ---- */
const importUpload = multer({ dest: path.join(path.dirname(path.resolve(config.serverDir)), '.import-tmp'), limits: { fileSize: 32 * 1024 ** 3, files: 1 } });
let importJob = null; // { name, state: 'running' | 'done' | 'error', step, startedAt, error, result }
const isZip = (n) => /\.zip$/i.test(n);
async function checkImportArchive(file, zip, onProgress) {
  if (!zip) return inspectArchive(file, null, onProgress); // gültig, sichere Pfade, keine Symlinks
  let count = 0;
  await streamLines('unzip', ['-Z1', file], (n) => { count++; if (n.startsWith('/') || n.split('/').includes('..')) throw httpError(422, 'Das Archiv enthält unsichere Pfade und wird abgelehnt'); });
  await streamLines('unzip', ['-Z', file], (l) => { if (/^l/.test(l)) throw httpError(422, 'Das Archiv enthält Verknüpfungen (Symlinks) und wird aus Sicherheitsgründen abgelehnt'); });
  if (!count) throw httpError(422, 'Das Archiv ist leer');
}
async function runImport(file, name) {
  const base = path.resolve(config.serverDir);
  const parent = path.dirname(base);
  const zip = isZip(name);
  importJob.step = 'check';
  importJob.pct = 0;
  const job = importJob;
  await checkImportArchive(file, zip, (f) => { job.pct = Math.round(f * 100); });
  job.pct = 0;
  importJob.step = 'extract';
  const tmp = await fsp.mkdtemp(path.join(parent, '.import-'));
  try {
    if (zip) await run('unzip', ['-q', '-o', file, '-d', tmp]);
    else await extractTar(file, tmp, (f) => { job.pct = Math.round(f * 100); });
    job.pct = null;
    // Liegt alles in einem einzigen Ordner (zum Beispiel „mein-server/“), wird dieser Ordner der Server-Ordner
    let src = tmp;
    const entries = (await fsp.readdir(tmp)).filter((n) => n !== '__MACOSX' && n !== '.DS_Store');
    if (entries.length === 1 && (await fsp.stat(path.join(tmp, entries[0]))).isDirectory()) src = path.join(tmp, entries[0]);
    if (!entries.length) throw httpError(422, 'Das Archiv ist leer');
    importJob.step = 'swap';
    const old = base + '.before-import';
    await fsp.rm(old, { recursive: true, force: true });
    const hadFiles = await fsp.readdir(base).then((l) => l.length > 0).catch(() => false);
    if (hadFiles) await fsp.rename(base, old); else await fsp.rm(base, { recursive: true, force: true });
    try { await fsp.rename(src, base); }
    catch (e) { if (hadFiles) await fsp.rename(old, base).catch(() => {}); throw e; }
    importJob.hadOld = hadFiles ? old : '';
    importJob.step = 'detect';
    importJob.result = await detect();
  } finally { await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {}); }
}
// Startet die Verarbeitung (prüfen, entpacken, erkennen) im Hintergrund. Wirft, wenn gerade etwas anderes läuft. Die Datei wird danach gelöscht.
function startImport(filePath, name, ctx) {
  if (!/\.(zip|tar\.gz|tgz)$/i.test(name)) throw httpError(400, 'Nur .zip, .tar.gz und .tgz sind möglich');
  if (S.proc) throw httpError(409, 'Bitte zuerst den Server stoppen');
  if (S.restoring || S.backupBusy || S.installBusy) throw httpError(409, 'Es läuft gerade ein Backup, eine Wiederherstellung oder eine Installation – bitte warten.');
  S.restoring = true; S.backupBusy = true;
  importJob = { name, state: 'running', step: 'check', pct: null, startedAt: Date.now(), error: '', result: null, hadOld: '' };
  const job = importJob;
  pushLog(`[Panel] Server-Upload ${name} wird verarbeitet …`);
  runImport(filePath, name)
    .then(() => { job.state = 'done'; audit(ctx, 'server_import', `${name}${job.hadOld ? ' (alter Server-Ordner: ' + path.basename(job.hadOld) + ')' : ''}`); pushLog('[Panel] Server-Upload fertig: ' + name); })
    .catch((e) => { job.state = 'error'; job.error = e.message || 'Fehlgeschlagen'; pushLog('[Panel] Server-Upload fehlgeschlagen: ' + job.error); })
    .finally(() => { S.restoring = false; S.backupBusy = false; fsp.rm(filePath, { force: true }).catch(() => {}); });
}
app.post('/api/server/import', importUpload.single('file'), wrap(async (req, res) => {
  const f = req.file;
  if (!f) throw httpError(400, 'Keine Datei empfangen');
  try { startImport(f.path, path.basename(String(f.originalname)), ctxOf(req)); }
  catch (e) { await fsp.rm(f.path, { force: true }).catch(() => {}); throw e; }
  res.json({ ok: true, started: true });
}));
app.get('/api/server/import-status', (req, res) => res.json(importJob || { state: 'idle' }));
app.post('/api/password', wrap(async (req, res) => {
  const { current, next } = req.body;
  const me = findUser(req.user);
  if (!checkPassword(current, me.passwordHash)) throw httpError(403, 'Aktuelles Passwort falsch');
  if (!next || next.length < 8) throw httpError(400, 'Neues Passwort: mindestens 8 Zeichen');
  me.passwordHash = hashPassword(next);
  saveConfig();
  audit(ctxOf(req), 'password_change');
  dropSessions(me.username);
  clearSessionCookie(req, res);
  res.json({ ok: true });
}));

module.exports = { startImport };
