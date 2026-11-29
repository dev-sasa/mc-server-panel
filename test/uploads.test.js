'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { startPanel } = require('./helpers');

const CHUNK = 16 * 1024 * 1024;
let p, a, file;
before(async () => {
  p = await startPanel();
  a = await p.admin();
  fs.mkdirSync(path.join(p.serverDir, 'world'), { recursive: true });
  fs.writeFileSync(path.join(p.serverDir, 'world', 'level.dat'), 'welt');
  fs.writeFileSync(path.join(p.serverDir, 'zufall.bin'), crypto.randomBytes(18 * 1024 * 1024)); // nicht komprimierbar → mehr als ein Block
  const r = await a.post('/api/backups');
  assert.equal(r.status, 200, r.text);
  file = fs.readFileSync(path.join(p.dir, 'backups', r.json.name));
  await a.del('/api/backups/' + encodeURIComponent(r.json.name));
});
after(async () => { await p.stop(); });

async function job(id) {
  for (let i = 0; i < 120; i++) { const r = await a.get(`/api/uploads/${id}`); if (r.json.job && r.json.job.state !== 'running') return r.json.job; await new Promise((x) => setTimeout(x, 250)); }
  throw new Error('Zeitüberschreitung');
}

test('Upload in Stücken: ungeordnet, Fortsetzen, falsche Länge, unvollständig, fertig', async () => {
  assert.ok(file.length > CHUNK, 'Testdatei braucht zwei Blöcke');
  const s = await a.post('/api/uploads', { kind: 'backup', name: 'mein-backup.tar.gz', size: file.length });
  assert.equal(s.status, 200, s.text);
  const id = s.json.id;
  const n = Math.ceil(file.length / CHUNK);
  assert.equal((await a.put(`/api/uploads/${id}/${n - 1}`, file.subarray((n - 1) * CHUNK))).status, 200); // letzter Block zuerst
  assert.equal((await a.put(`/api/uploads/${id}/0`, file.subarray(0, 100))).status, 400); // falsche Länge
  assert.equal((await a.post(`/api/uploads/${id}/finish`)).status, 409); // Block 0 fehlt
  const again = await a.post('/api/uploads', { kind: 'backup', name: 'mein-backup.tar.gz', size: file.length });
  assert.equal(again.json.id, id); assert.deepEqual(again.json.got, [n - 1]); // Fortsetzen
  for (let i = 0; i < n - 1; i++) assert.equal((await a.put(`/api/uploads/${id}/${i}`, file.subarray(i * CHUNK, (i + 1) * CHUNK))).status, 200);
  const f = await a.post(`/api/uploads/${id}/finish`);
  assert.equal(f.status, 200, f.text);
  assert.equal(f.json.started, true);
  const j = await job(id);
  assert.equal(j.state, 'done', JSON.stringify(j));
  assert.match(j.name, /^upload-mein-backup/);
  assert.ok(fs.readFileSync(path.join(p.dir, 'backups', j.name)).equals(file));
});

test('Upload: Art, Name, Größe und fremde Zugriffe werden geprüft', async () => {
  assert.equal((await a.post('/api/uploads', { kind: 'x', name: 'a.tar.gz', size: 5 })).status, 400);
  assert.equal((await a.post('/api/uploads', { kind: 'backup', name: 'a.zip', size: 5 })).status, 400);
  assert.equal((await a.post('/api/uploads', { kind: 'backup', name: 'a.tar.gz', size: -1 })).status, 400);
  assert.equal((await a.get('/api/uploads/' + 'a'.repeat(24))).status, 404);
  const s = await a.post('/api/uploads', { kind: 'backup', name: 'kaputt.tar.gz', size: 10 });
  assert.equal((await a.put(`/api/uploads/${s.json.id}/0`, Buffer.from('1234567890'))).status, 200);
  assert.equal((await a.post(`/api/uploads/${s.json.id}/finish`)).status, 200);
  const j = await job(s.json.id);
  assert.equal(j.state, 'error', JSON.stringify(j)); // kein gültiges Archiv
});

test('Server-Upload in Stücken startet den Import', async () => {
  const s = await a.post('/api/uploads', { kind: 'server', name: 'srv.tar.gz', size: file.length });
  const n = Math.ceil(file.length / CHUNK);
  for (let i = 0; i < n; i++) await a.put(`/api/uploads/${s.json.id}/${i}`, file.subarray(i * CHUNK, (i + 1) * CHUNK));
  const f = await a.post(`/api/uploads/${s.json.id}/finish`);
  assert.equal(f.status, 200, f.text);
  assert.equal(f.json.started, true);
  let st;
  for (let i = 0; i < 60; i++) { st = await a.get('/api/server/import-status'); if (st.json.state !== 'running') break; await new Promise((r) => setTimeout(r, 500)); }
  assert.notEqual(st.json.state, 'running', JSON.stringify(st.json));
});
