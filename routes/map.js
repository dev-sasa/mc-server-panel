'use strict';
// Live-Karte: BlueMap (oder Dynmap) läuft als Mod/Plugin im Minecraft-Server und stellt die Karte auf einem eigenen lokalen Port bereit.
// Das Panel reicht sie unter /map/ nur an angemeldete Benutzer weiter – der Karten-Port muss deshalb nicht nach außen geöffnet werden.
const fs = require('fs');
const fsp = require('fs/promises');
const http = require('http');
const path = require('path');
const { app } = require('../lib/app');
const { isAuthed } = require('../lib/auth');
const { S, audit, config, ctxOf, httpError, wrap } = require('../lib/core');
const { sendCommand } = require('../lib/minecraft');

const SOFTWARE = {
  bluemap: { label: 'BlueMap', port: 8100, projectId: 'swbUV1cr' },
  dynmap: { label: 'Dynmap', port: 8123, projectId: 'fRQREgAc' },
};
const HOST = '127.0.0.1';
const portOf = (key) => Number(process.env.MCPANEL_MAP_PORT) || SOFTWARE[key].port;

// Welche Karten-Software liegt im Server? (Dateiname in mods/ oder plugins/)
async function detect() {
  for (const dir of ['mods', 'plugins']) {
    const names = await fsp.readdir(path.join(config.serverDir, dir)).catch(() => []);
    for (const key of Object.keys(SOFTWARE)) {
      const hit = names.find((n) => /\.jar$/i.test(n) && n.toLowerCase().includes(key));
      if (hit) return { key, file: hit, dir };
    }
  }
  return null;
}
// Antwortet der Karten-Webserver?
const probe = (port) => new Promise((resolve) => {
  const r = http.request({ host: HOST, port, path: '/', method: 'GET', timeout: 1500 }, (res) => { res.resume(); resolve(res.statusCode > 0 && res.statusCode < 500); });
  r.on('timeout', () => { r.destroy(); resolve(false); });
  r.on('error', () => resolve(false));
  r.end();
});
// Einstellungsdatei von BlueMap (Fabric/Forge: config/bluemap, Paper/Spigot: plugins/BlueMap)
const coreConf = () => ['config/bluemap/core.conf', 'plugins/BlueMap/core.conf'].map((p) => path.join(config.serverDir, p)).find((p) => fs.existsSync(p)) || '';

app.get('/api/map/status', wrap(async (req, res) => {
  const found = await detect();
  const out = { installed: !!found, software: found ? found.key : '', label: found ? SOFTWARE[found.key].label : '', file: found ? found.file : '', serverRunning: S.state === 'running', online: false, needsAccept: false, port: 0, projectId: SOFTWARE.bluemap.projectId };
  if (found) {
    out.port = portOf(found.key);
    out.online = out.serverRunning && (await probe(out.port));
    if (found.key === 'bluemap' && !out.online) { // BlueMap lädt die Minecraft-Texturen erst nach ausdrücklicher Erlaubnis herunter
      const f = coreConf();
      if (f) out.needsAccept = /accept-download\s*[:=]\s*false/.test(await fsp.readFile(f, 'utf8').catch(() => ''));
      out.configFound = !!f;
    }
  }
  res.json(out);
}));
// Download der Texturen erlauben (BlueMap) und neu laden
app.post('/api/map/accept', wrap(async (req, res) => {
  const f = coreConf();
  if (!f) throw httpError(404, 'BlueMap hat noch keine Einstellungen angelegt. Starte den Server einmal mit dem Plugin und versuche es dann erneut.');
  const text = await fsp.readFile(f, 'utf8');
  if (!/accept-download\s*[:=]\s*false/.test(text)) return res.json({ ok: true, changed: false });
  await fsp.writeFile(f, text.replace(/(accept-download\s*[:=]\s*)false/, '$1true'));
  audit(ctxOf(req), 'map_accept', 'BlueMap: Download der Minecraft-Texturen erlaubt');
  let reloaded = false;
  if (S.proc) { try { sendCommand('bluemap reload'); reloaded = true; } catch {} }
  res.json({ ok: true, changed: true, reloaded });
}));

/* ---- Weiterleitung /map/ -> Karten-Webserver (nur mit Anmeldung) ---- */
const DROP_RES = new Set(['set-cookie', 'x-frame-options', 'content-security-policy', 'connection', 'keep-alive', 'transfer-encoding', 'strict-transport-security']);
const PASS_REQ = ['accept', 'accept-encoding', 'accept-language', 'range', 'if-none-match', 'if-modified-since', 'cache-control'];
const page = (res, code, text) => res.status(code).type('html').send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font:15px system-ui;background:#0f1626;color:#cbd5e6;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center;padding:24px"><p>${text}</p>`);
app.use('/map', wrap(async (req, res) => {
  if (!isAuthed(req)) return res.status(401).type('text').send('Nicht angemeldet');
  if (req.path === '/' && !req.originalUrl.split('?')[0].endsWith('/')) return res.redirect('/map/'); // /map -> /map/ (relative Adressen der Karte brauchen den Schrägstrich)
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).end();
  const found = await detect();
  if (!found) return page(res, 404, 'Es ist keine Karten-Software installiert.');
  const port = portOf(found.key);
  const headers = {};
  for (const h of PASS_REQ) if (req.headers[h]) headers[h] = req.headers[h];
  headers.host = `${HOST}:${port}`;
  const up = http.request({ host: HOST, port, method: req.method, path: req.url, headers, timeout: 30000 }, (r) => {
    const out = {};
    for (const [k, v] of Object.entries(r.headers)) if (!DROP_RES.has(k)) out[k] = v;
    if (out.location && String(out.location).startsWith('/')) out.location = '/map' + out.location;
    out['x-frame-options'] = 'SAMEORIGIN';
    res.writeHead(r.statusCode, out);
    r.pipe(res);
  });
  up.on('timeout', () => up.destroy(new Error('timeout')));
  up.on('error', () => { if (!res.headersSent) page(res, 502, 'Die Karte antwortet gerade nicht. Läuft der Server, und hat die Karten-Software ihren Webserver gestartet?'); else res.destroy(); });
  req.on('close', () => up.destroy());
  up.end();
}));
