'use strict';
// Hilfen für Backups: Speicherplatz, Prüfung des Archivs, Kopie an einen zweiten Ort
const { spawn } = require('child_process');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { httpError, run } = require('./core');

/** Freier und gesamter Speicher des Datenträgers, auf dem `dir` liegt. */
async function diskInfo(dir) {
  if (typeof fsp.statfs === 'function') {
    const s = await fsp.statfs(dir);
    return { free: Number(s.bavail) * Number(s.bsize), total: Number(s.blocks) * Number(s.bsize) };
  }
  const out = await run('df', ['-Pk', dir]); // Ersatz für ältere Node-Versionen
  const f = out.trim().split('\n').pop().split(/\s+/);
  return { total: Number(f[1]) * 1024, free: Number(f[3]) * 1024 };
}
/** Belegter Platz eines Ordners in Bytes (du -sk). */
async function dirSize(dir) {
  try { return parseInt((await run('du', ['-sk', dir])).split(/\s+/)[0], 10) * 1024 || 0; } catch { return 0; }
}
/** Prüft vor dem Sichern, ob genug Platz da ist. Der Server-Ordner gilt als Obergrenze (gepackt ist es meist deutlich weniger). */
async function assertSpace(serverDir, backupDir, fmt) {
  const [need, disk] = await Promise.all([dirSize(serverDir), diskInfo(backupDir)]);
  if (need && disk.free < need * 1.05) {
    throw httpError(507, `Zu wenig Speicherplatz für ein Backup: frei ${fmt(disk.free)}, der Server-Ordner ist ${fmt(need)} groß. Ältere Backups löschen oder mehr Platz schaffen.`);
  }
  return { need, ...disk };
}

/** Liest das ganze Archiv (gzip-Prüfsumme und tar-Struktur). Wirft einen Fehler, wenn es defekt ist. */
function verifyArchive(file) {
  return new Promise((resolve, reject) => {
    const child = spawn('nice', ['-n', '19', 'tar', '-tzf', file], { stdio: ['ignore', 'ignore', 'pipe'] }); // niedrige Priorität, der Spielserver geht vor
    let err = '';
    child.stderr.on('data', (d) => { if (err.length < 2000) err += d; });
    child.on('error', (e) => reject(new Error('tar nicht ausführbar: ' + e.message)));
    child.on('close', (code) => (code === 0 ? resolve(true) : reject(new Error('Das Archiv ist defekt: ' + (err.trim().split('\n')[0] || 'Code ' + code)))));
  });
}

/** Führt ein Programm aus und gibt jede Ausgabezeile an onLine (nichts wird gesammelt). Wirft onLine einen Fehler, wird abgebrochen. */
function streamLines(cmd, args, onLine) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = '', err = '', stopped = false;
    const bad = (e) => { if (!stopped) { stopped = true; child.kill(); reject(e); } };
    child.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line) { try { onLine(line); } catch (e) { return bad(e); } } }
    });
    child.stderr.on('data', (d) => { if (err.length < 2000) err += d; });
    child.on('error', (e) => bad(e.code === 'ENOENT' ? httpError(501, `Dafür fehlt das Programm „${cmd}“ auf dem Server (zum Beispiel: sudo apt install ${cmd}).`) : e));
    child.on('close', (code) => { if (stopped) return; if (code === 0) resolve(); else reject(httpError(422, 'Das Archiv ist defekt oder kein gültiges Archiv: ' + (err.trim().split('\n')[0] || 'Code ' + code))); });
  });
}

/**
 * Prüft ein hochgeladenes Backup in einem Durchgang (Namensliste und Verknüpfungs-Art laufen gleichzeitig, es wird nichts im Speicher gesammelt):
 * gültig (gzip + tar), alles liegt im Ordner `baseName` (bei baseName = null entfällt diese Prüfung, für „flache“ Archive anderer Panels), keine unsicheren Pfade, keine Symlinks/Hardlinks.
 * Gibt { count } zurück oder wirft einen Fehler mit status 422.
 */
function inspectArchive(file, baseName, onProgress) {
  const prog = [0, 0];
  const report = () => { if (onProgress) onProgress(Math.min(1, (prog[0] + prog[1]) / 2 / (total || 1))); };
  let total = 0;
  const stream = (args, onLine, slot) => new Promise((resolve, reject) => {
    const child = spawn('tar', [...args, '-'], { stdio: ['pipe', 'pipe', 'pipe'] }); // Archiv über stdin, so lässt sich der Fortschritt zählen
    let buf = '', err = '', stopped = false, done = 0;
    const bad = (e) => { if (!stopped) { stopped = true; child.kill(); reject(e); } };
    const src = fs.createReadStream(file);
    src.on('data', (d) => { done += d.length; prog[slot] = done; report(); });
    src.on('error', bad);
    child.stdin.on('error', () => {});
    src.pipe(child.stdin);
    child.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line) { try { onLine(line); } catch (e) { return bad(e); } } }
    });
    child.stderr.on('data', (d) => { if (err.length < 2000) err += d; });
    child.on('error', (e) => bad(new Error('tar nicht ausführbar: ' + e.message)));
    child.on('close', (code) => { src.destroy(); if (stopped) return; if (code === 0) resolve(); else reject(httpError(422, 'Das ist kein gültiges Backup-Archiv. Das Archiv ist defekt: ' + (err.trim().split('\n')[0] || 'Code ' + code))); });
  });
  return fsp.stat(file).then((st) => {
    total = st.size;
    let count = 0;
    const names = stream(['-tzf'], (n) => {
      count++;
      if (n.startsWith('/') || n.split('/').includes('..') || n.includes('\0')) throw httpError(422, 'Das Archiv enthält unsichere Pfade und wird abgelehnt');
      if (baseName !== null && n.replace(/^\.\//, '').split('/')[0] !== baseName) throw httpError(422, `Das Archiv muss alles in einem Ordner „${baseName}“ enthalten (so wie die Backups dieses Panels). Packe den Server-Ordner so: tar -czf backup.tar.gz ${baseName}`);
    }, 0);
    const links = stream(['-tvzf'], (l) => { if (/^[lh]/.test(l)) throw httpError(422, 'Das Archiv enthält Verknüpfungen (Symlinks) und wird aus Sicherheitsgründen abgelehnt'); }, 1);
    return Promise.all([names, links]).then(() => {
      if (!count) throw httpError(422, 'Das Archiv ist leer');
      return { count };
    });
  });
}

/** Entpackt ein .tar.gz nach dir und meldet den Fortschritt (0..1, gelesene Bytes der Archivdatei). */
function extractTar(file, dir, onProgress) {
  return new Promise((resolve, reject) => {
    const child = spawn('tar', ['-xzf', '-', '-C', dir, '--no-same-owner'], { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '', done = 0, total = 1;
    fsp.stat(file).then((s) => { total = s.size || 1; });
    const src = fs.createReadStream(file);
    src.on('data', (d) => { done += d.length; if (onProgress) onProgress(Math.min(1, done / total)); });
    src.on('error', (e) => { child.kill(); reject(e); });
    child.stdin.on('error', () => {});
    src.pipe(child.stdin);
    child.stderr.on('data', (d) => { if (err.length < 2000) err += d; });
    child.on('error', (e) => reject(new Error('tar nicht ausführbar: ' + e.message)));
    child.on('close', (code) => { src.destroy(); code === 0 ? resolve() : reject(httpError(422, 'Entpacken fehlgeschlagen: ' + (err.trim().split('\n')[0] || 'Code ' + code))); });
  });
}

/** Liest nur die ersten Einträge eines Archivs (schnell, auch bei vielen GB) und gibt die obersten Ordnernamen zurück. */
function topFolders(file, limit = 20) {
  return new Promise((resolve, reject) => {
    const child = spawn('tar', ['-tzf', file], { stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = '', err = '';
    const tops = new Set();
    const finish = () => { child.kill(); resolve([...tops]); };
    child.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).replace(/^\.\//, ''); buf = buf.slice(i + 1); if (l) tops.add(l.split('/')[0]); if (tops.size >= limit) return finish(); }
      if (tops.size) finish(); // die ersten Zeilen genügen: ein richtiges Archiv beginnt gleich mit dem Ordner
    });
    child.stderr.on('data', (d) => { if (err.length < 2000) err += d; });
    child.on('error', (e) => reject(new Error('tar nicht ausführbar: ' + e.message)));
    child.on('close', (code) => { if (!tops.size) reject(httpError(422, 'Das Archiv ist leer oder defekt: ' + (err.trim().split('\n')[0] || 'Code ' + code))); else resolve([...tops]); });
  });
}

/* ---- Kopie an einen zweiten Ort ---- */
const REMOTE_RE = /^([A-Za-z0-9_.-]+)@([A-Za-z0-9_.-]+):(\/[A-Za-z0-9_./-]*)$/; // benutzer@host:/pfad (kein Leerzeichen, keine Shell-Zeichen)
/** Prüft das Kopierziel. Gibt { kind: 'local'|'ssh', ... } zurück oder null (leer = keine Kopie). */
function parseTarget(raw) {
  const v = String(raw || '').trim();
  if (!v) return null;
  if (v.length > 300 || /[\0\r\n]/.test(v)) throw httpError(400, 'Ungültiges Kopierziel');
  const m = v.match(REMOTE_RE);
  if (m) {
    if (m[3].split('/').includes('..')) throw httpError(400, 'Kopierziel: „..“ ist nicht erlaubt');
    return { kind: 'ssh', user: m[1], host: m[2], dir: m[3].replace(/\/+$/, '') || '/', spec: v };
  }
  if (!v.startsWith('/')) throw httpError(400, 'Kopierziel: entweder ein absoluter Ordner (/mnt/nas/backups) oder benutzer@host:/ordner');
  if (v.split('/').includes('..')) throw httpError(400, 'Kopierziel: „..“ ist nicht erlaubt');
  return { kind: 'local', dir: path.resolve(v), spec: v };
}
const SSH_OPTS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15']; // nie nach Passwort fragen; Server-Schlüssel muss schon bekannt sein
const sshArgs = (t) => [...SSH_OPTS, `${t.user}@${t.host}`];

async function copyToTarget(file, target) {
  const t = parseTarget(target);
  if (!t) return null;
  if (t.kind === 'local') {
    await fsp.mkdir(t.dir, { recursive: true });
    const dest = path.join(t.dir, path.basename(file));
    await fsp.copyFile(file, dest + '.part');
    await fsp.rename(dest + '.part', dest);
    return t.spec;
  }
  await run('ssh', [...sshArgs(t), 'mkdir', '-p', '--', t.dir], { timeout: 30000 });
  await run('rsync', ['-t', '--partial', '-e', ['ssh', ...SSH_OPTS].join(' '), '--', file, `${t.spec.replace(/\/+$/, '')}/`], { timeout: 6 * 3600 * 1000 });
  return t.spec;
}
/** Prüft, ob das Ziel erreichbar und beschreibbar ist (für die Schaltfläche „Testen“). */
async function testTarget(target) {
  const t = parseTarget(target);
  if (!t) throw httpError(400, 'Kein Kopierziel eingetragen');
  try {
    if (t.kind === 'local') {
      await fsp.mkdir(t.dir, { recursive: true });
      const probe = path.join(t.dir, `.panel-test-${process.pid}`);
      await fsp.writeFile(probe, 'ok');
      await fsp.unlink(probe);
    } else {
      await run('ssh', [...sshArgs(t), 'mkdir', '-p', '--', t.dir, '&&', 'test', '-w', t.dir], { timeout: 30000 });
    }
  } catch (e) {
    const msg = String(e.message).trim().split('\n').slice(-2).join(' ');
    throw httpError(400, 'Ziel nicht nutzbar: ' + msg + (t.kind === 'ssh' ? ' (Der Dienstbenutzer braucht einen SSH-Schlüssel ohne Passwort und muss den Server einmal per ssh bestätigt haben.)' : ''));
  }
  return t.spec;
}

module.exports = { extractTar, streamLines, topFolders, inspectArchive, diskInfo, dirSize, assertSpace, verifyArchive, parseTarget, copyToTarget, testTarget };
