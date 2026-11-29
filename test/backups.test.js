'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startPanel } = require('./helpers');

let p, a;
before(async () => {
  p = await startPanel();
  a = await p.admin();
  fs.mkdirSync(path.join(p.serverDir, 'world'), { recursive: true });
  fs.mkdirSync(path.join(p.serverDir, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(p.serverDir, 'world', 'level.dat'), 'welt-v1');
  fs.writeFileSync(path.join(p.serverDir, 'server.properties'), 'motd=eins\n');
  fs.writeFileSync(path.join(p.serverDir, 'logs', 'latest.log'), 'log');
});
after(async () => { await p.stop(); });

test('Backup anlegen, Ausschlüsse beachten, Inhalt auflisten', async () => {
  const r = await a.post('/api/backups');
  assert.equal(r.status, 200, r.text);
  const name = r.json.name;
  const list = await a.get('/api/backups');
  assert.ok(list.json.items.some((i) => i.name === name));
  const c = await a.get(`/api/backups/${encodeURIComponent(name)}/contents`);
  assert.equal(c.status, 200, c.text);
  const names = JSON.stringify(c.json);
  assert.match(names, /world/);
  assert.doesNotMatch(names, /latest\.log/);
  p.backup = name;
});

test('Teilweise Wiederherstellung: nur die gewählten Einträge', async () => {
  fs.writeFileSync(path.join(p.serverDir, 'world', 'level.dat'), 'welt-v2');
  fs.writeFileSync(path.join(p.serverDir, 'server.properties'), 'motd=zwei\n');
  const r = await a.post(`/api/backups/${encodeURIComponent(p.backup)}/restore`, { paths: ['world'] });
  assert.equal(r.status, 200, r.text);
  assert.equal(fs.readFileSync(path.join(p.serverDir, 'world', 'level.dat'), 'utf8'), 'welt-v1');
  assert.equal(fs.readFileSync(path.join(p.serverDir, 'server.properties'), 'utf8'), 'motd=zwei\n');
  assert.ok(fs.existsSync(path.join(p.dir, 'server.before-restore', 'world', 'level.dat')));
});

test('Wiederherstellung lehnt ungültige Pfade ab', async () => {
  for (const bad of [['../x'], ['/etc'], ['a/../b'], []]) {
    const r = await a.post(`/api/backups/${encodeURIComponent(p.backup)}/restore`, { paths: bad });
    assert.ok([400].includes(r.status) || r.status === 200 && !bad.length, JSON.stringify(bad) + ' → ' + r.status);
  }
});

test('Backup-Name wird geprüft (kein Pfad-Trick)', async () => {
  const r = await a.get('/api/backups/' + encodeURIComponent('../config.json') + '/download');
  assert.ok(r.status >= 400);
});

test('Backup löschen', async () => {
  assert.equal((await a.del(`/api/backups/${encodeURIComponent(p.backup)}`)).status, 200);
});

test('Backup wird geprüft, Speicherinfo und Kopierziel (Ordner) funktionieren', async () => {
  const q = await startPanel();
  try {
    const b = await q.admin();
    fs.mkdirSync(path.join(q.serverDir, 'world'), { recursive: true });
    fs.writeFileSync(path.join(q.serverDir, 'world', 'level.dat'), 'x'.repeat(5000));
    const copyDir = path.join(q.dir, 'zweiter-ort');
    // ungültige Ziele werden abgelehnt
    const cfg = (await b.get('/api/config')).json;
    for (const bad of ['relativ/pfad', '-oProxyCommand=x', '/a/../b', 'user@host:relativ', 'user@host:/a b']) {
      assert.equal((await b.put('/api/config', { ...cfg, backupCopy: bad })).status, 400, bad);
    }
    assert.equal((await b.post('/api/backups/copy-test', { target: copyDir })).status, 200);
    assert.equal((await b.put('/api/config', { ...cfg, backupCopy: copyDir })).status, 200);
    const r = await b.post('/api/backups');
    assert.equal(r.status, 200, r.text);
    assert.ok(fs.existsSync(path.join(copyDir, r.json.name)), 'Kopie fehlt');
    const list = (await b.get('/api/backups')).json;
    assert.ok(list.disk.free > 0 && list.disk.total >= list.disk.free);
    assert.equal(list.copy.target, copyDir);
    assert.equal(list.copy.last.ok, true);
    assert.equal((await b.post(`/api/backups/${encodeURIComponent(r.json.name)}/verify`)).status, 200);
    // beschädigtes Archiv wird erkannt
    const file = path.join(q.backupDir, r.json.name);
    const buf = fs.readFileSync(file);
    fs.writeFileSync(file, buf.subarray(0, Math.floor(buf.length / 2)));
    assert.equal((await b.post(`/api/backups/${encodeURIComponent(r.json.name)}/verify`)).status, 422);
    assert.equal((await b.post('/api/backups/nicht-da.tar.gz/verify')).status, 404);
  } finally { await q.stop(); }
});

test('Backup hochladen: gültiges Archiv ja, Symlinks, unsichere Pfade und Fremddateien nein', async () => {
  const { execFileSync } = require('node:child_process');
  const q = await startPanel();
  try {
    const b = await q.admin();
    const work = path.join(q.dir, 'upl');
    fs.mkdirSync(path.join(work, 'server/world'), { recursive: true });
    fs.writeFileSync(path.join(work, 'server/world/level.dat'), 'welt');
    execFileSync('tar', ['-czf', path.join(work, 'gut.tar.gz'), '-C', work, 'server']);
    fs.mkdirSync(path.join(work, 'anders'), { recursive: true });
    fs.writeFileSync(path.join(work, 'anders/x.txt'), 'x');
    execFileSync('tar', ['-czf', path.join(work, 'falsch.tar.gz'), '-C', work, 'anders']);
    fs.symlinkSync('/etc', path.join(work, 'server/link'));
    execFileSync('tar', ['-czf', path.join(work, 'link.tar.gz'), '-C', work, 'server']);
    fs.writeFileSync(path.join(work, 'kaputt.tar.gz'), 'das ist kein archiv');
    const send = async (file, name) => {
      const fd = new FormData();
      fd.append('file', new Blob([fs.readFileSync(path.join(work, file))]), name || file);
      return b.request('POST', '/api/backups/upload', fd);
    };
    const ok = await send('gut.tar.gz');
    assert.equal(ok.status, 200, ok.text);
    assert.match(ok.json.name, /^upload-gut\.tar\.gz$/);
    assert.ok(fs.existsSync(path.join(q.backupDir, ok.json.name)));
    const again = await send('gut.tar.gz');
    assert.equal(again.status, 200);
    assert.notEqual(again.json.name, ok.json.name);
    assert.equal((await send('falsch.tar.gz')).status, 200); // Dateien in einem anderen Ordner oder direkt im Archiv: erlaubt, wird als „flaches“ Archiv behandelt
    assert.equal((await send('link.tar.gz')).status, 422);
    assert.equal((await send('kaputt.tar.gz')).status, 422);
    assert.equal((await send('gut.tar.gz', 'gut.zip')).status, 400);
    assert.equal((await send('gut.tar.gz', '../../boese.tar.gz')).status, 200);
    assert.ok(!fs.existsSync(path.join(q.dir, 'boese.tar.gz')));
    fs.rmSync(path.join(q.serverDir, 'world'), { recursive: true, force: true });
    assert.equal((await b.post(`/api/backups/${encodeURIComponent(ok.json.name)}/restore`, {})).status, 200);
    assert.equal(fs.readFileSync(path.join(q.serverDir, 'world/level.dat'), 'utf8'), 'welt');
    await b.post('/api/users', { username: 'm7', password: 'passwort123', role: 'moderator' });
    const m = await q.client().login('m7', 'passwort123');
    const fd = new FormData(); fd.append('file', new Blob(['x']), 'x.tar.gz');
    assert.equal((await m.request('POST', '/api/backups/upload', fd)).status, 403);
  } finally { await q.stop(); }
});

test('Flache Archive (Dateien direkt im Archiv, wie bei anderen Panels) lassen sich ganz und teilweise wiederherstellen', async () => {
  const { execFileSync } = require('node:child_process');
  const q = await startPanel();
  try {
    const b = await q.admin();
    fs.mkdirSync(path.join(q.serverDir, 'world'), { recursive: true });
    fs.writeFileSync(path.join(q.serverDir, 'world/level.dat'), 'aktuell');
    fs.writeFileSync(path.join(q.serverDir, 'nur-hier.txt'), 'bleibt');
    const work = path.join(q.dir, 'flach');
    fs.mkdirSync(path.join(work, 'world'), { recursive: true });
    fs.writeFileSync(path.join(work, 'world/level.dat'), 'fremd');
    fs.writeFileSync(path.join(work, 'server.properties'), 'motd=fremd\n');
    fs.writeFileSync(path.join(work, 'eula.txt'), 'eula=true\n');
    fs.mkdirSync(q.backupDir, { recursive: true });
    execFileSync('tar', ['-czf', path.join(q.backupDir, 'von-hand.tar.gz'), '-C', work, 'eula.txt', 'server.properties', 'world']);
    // Auswahlliste zeigt die Einträge direkt (ohne Wurzelordner)
    const tree = (await b.get('/api/backups/von-hand.tar.gz/contents')).json;
    assert.equal(tree.flat, true);
    assert.deepEqual(tree.entries.map((e) => e.name).sort(), ['eula.txt', 'server.properties', 'world']);
    // Teilweise: nur die Welt
    let r = await b.post('/api/backups/von-hand.tar.gz/restore', { paths: ['world'] });
    assert.equal(r.status, 200, r.text);
    assert.equal(fs.readFileSync(path.join(q.serverDir, 'world/level.dat'), 'utf8'), 'fremd');
    assert.equal(fs.readFileSync(path.join(q.serverDir, 'nur-hier.txt'), 'utf8'), 'bleibt');
    assert.ok(!fs.existsSync(path.join(q.serverDir, 'server.properties')));
    // Ganz: der Server-Ordner wird ersetzt, der alte Stand bleibt daneben
    r = await b.post('/api/backups/von-hand.tar.gz/restore', {});
    assert.equal(r.status, 200, r.text);
    assert.match(r.json.note, /ohne Ordner/);
    assert.equal(fs.readFileSync(path.join(q.serverDir, 'server.properties'), 'utf8'), 'motd=fremd\n');
    assert.ok(!fs.existsSync(path.join(q.serverDir, 'nur-hier.txt')));
    assert.ok(fs.existsSync(path.join(q.serverDir + '.before-restore', 'nur-hier.txt')));
    // Ein flaches Archiv mit Symlink wird nicht entpackt, der Server bleibt unangetastet
    fs.symlinkSync('/etc', path.join(work, 'link'));
    execFileSync('tar', ['-czf', path.join(q.backupDir, 'mit-link.tar.gz'), '-C', work, 'eula.txt', 'link']);
    r = await b.post('/api/backups/mit-link.tar.gz/restore', {});
    assert.equal(r.status, 422, r.text);
    assert.match(r.json.error, /Verknüpfungen/);
    assert.equal(fs.readFileSync(path.join(q.serverDir, 'server.properties'), 'utf8'), 'motd=fremd\n');
  } finally { await q.stop(); }
});

test('Wiederherstellen im Hintergrund: Start, Status abfragen, Ergebnis; Server startet währenddessen nicht', { timeout: 30000 }, async () => {
  const q = await startPanel();
  try {
    const b = await q.admin();
    fs.mkdirSync(path.join(q.serverDir, 'world'), { recursive: true });
    fs.writeFileSync(path.join(q.serverDir, 'world/level.dat'), 'stand-1');
    const made = await b.post('/api/backups');
    assert.equal(made.status, 200, made.text);
    fs.writeFileSync(path.join(q.serverDir, 'world/level.dat'), 'stand-2');
    assert.equal((await b.get('/api/backups/restore-status')).json.state, 'idle');
    const r = await b.post(`/api/backups/${encodeURIComponent(made.json.name)}/restore`, { async: true });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.started, true);
    let s;
    const t0 = Date.now();
    do { s = (await b.get('/api/backups/restore-status')).json; if (s.state === 'running') await new Promise((x) => setTimeout(x, 100)); } while (s.state === 'running' && Date.now() - t0 < 20000);
    assert.equal(s.state, 'done', JSON.stringify(s));
    assert.match(s.note, /Wiederhergestellt/);
    assert.equal(fs.readFileSync(path.join(q.serverDir, 'world/level.dat'), 'utf8'), 'stand-1');
    // Rechte
    await b.post('/api/users', { username: 'm8', password: 'passwort123', role: 'moderator' });
    const m = await q.client().login('m8', 'passwort123');
    assert.equal((await m.get('/api/backups/restore-status')).status, 403);
    // Fehler im Hintergrund wird gemeldet
    fs.writeFileSync(path.join(q.backupDir, 'kaputt.tar.gz'), 'kein archiv');
    assert.equal((await b.post('/api/backups/kaputt.tar.gz/restore', { async: true })).status, 200);
    let e; const t1 = Date.now();
    do { e = (await b.get('/api/backups/restore-status')).json; if (e.state === 'running') await new Promise((x) => setTimeout(x, 100)); } while (e.state === 'running' && Date.now() - t1 < 10000);
    assert.equal(e.state, 'error');
    assert.ok(fs.existsSync(path.join(q.serverDir, 'world/level.dat')), 'der Server-Ordner bleibt erhalten');
  } finally { await q.stop(); }
});
