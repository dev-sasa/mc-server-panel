'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { startPanel } = require('./helpers');

let p, a, fake, port;
before(async () => {
  fake = http.createServer((req, res) => {
    if (req.url === '/redirect') { res.writeHead(302, { location: '/maps/world/' }); return res.end(); }
    res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'x=1', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'none'" });
    res.end('<h1>Karte ' + req.url + '</h1>');
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  port = fake.address().port;
  p = await startPanel({ MCPANEL_MAP_PORT: String(port) });
  a = await p.admin();
});
after(async () => { await p.stop(); fake.close(); });

test('Ohne Karten-Software: Status meldet „nicht installiert“, /map/ ist 404, ohne Anmeldung 401', async () => {
  const s = await a.get('/api/map/status');
  assert.equal(s.status, 200, s.text);
  assert.equal(s.json.installed, false);
  assert.equal((await a.get('/map/')).status, 404);
  assert.equal((await p.client().get('/map/')).status, 401);
});

test('Mit BlueMap: erkannt, Texturen-Erlaubnis lässt sich setzen, Weiterleitung entfernt unsichere Header', async () => {
  fs.mkdirSync(path.join(p.serverDir, 'mods'), { recursive: true });
  fs.writeFileSync(path.join(p.serverDir, 'mods', 'bluemap-5.4-fabric.jar'), 'x');
  fs.mkdirSync(path.join(p.serverDir, 'config', 'bluemap'), { recursive: true });
  const conf = path.join(p.serverDir, 'config', 'bluemap', 'core.conf');
  fs.writeFileSync(conf, 'accept-download: false\nrender-thread-count: 1\n');
  const s = await a.get('/api/map/status');
  assert.equal(s.json.software, 'bluemap');
  assert.equal(s.json.needsAccept, true);
  assert.equal(s.json.online, false); // Server läuft nicht
  const r = await a.post('/api/map/accept', {});
  assert.equal(r.status, 200, r.text);
  assert.match(fs.readFileSync(conf, 'utf8'), /accept-download: true/);
  assert.equal((await a.get('/api/map/status')).json.needsAccept, false);

});

test('Weiterleitung: Pfad, Weiterleitungsziel und Header', async () => {
  const get = (u) => a.request('GET', u);
  const r = await get('/map/maps/world/x.json?a=1');
  assert.equal(r.status, 200, r.text);
  assert.match(r.text, /Karte \/maps\/world\/x\.json\?a=1/); // Präfix /map entfernt, Query bleibt
  const raw = await get('/map/redirect');
  assert.equal(raw.status, 302);
  assert.equal(raw.headers.get('location'), '/map/maps/world/');
  assert.equal(raw.headers.get('set-cookie'), null); // Cookies der Karte werden nicht durchgereicht
  assert.equal(raw.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(raw.headers.get('content-security-policy'), null);
  assert.equal((await a.request('POST', '/map/x', {})).status, 405);
});

test('Rechte: Status für alle Angemeldeten, Erlaubnis nur mit „Installation“', async () => {
  assert.equal((await a.post('/api/users', { username: 'vw1', password: 'passwort123', role: 'viewer' })).status, 200);
  const v = await p.client().login('vw1', 'passwort123');
  assert.equal((await v.get('/api/map/status')).status, 200);
  assert.equal((await v.post('/api/map/accept', {})).status, 403);
});
