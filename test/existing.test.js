'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { startPanel } = require('./helpers');

let p, a, S;
before(async () => { p = await startPanel(); a = await p.admin(); S = p.serverDir; fs.mkdirSync(S, { recursive: true }); });
after(async () => { await p.stop(); });
const w = (f, c = '') => { fs.mkdirSync(path.dirname(path.join(S, f)), { recursive: true }); fs.writeFileSync(path.join(S, f), c); };
const wipe = () => { for (const n of fs.readdirSync(S)) fs.rmSync(path.join(S, n), { recursive: true, force: true }); };

test('Erkennung: Paper-Server', async () => {
  wipe(); w('paper-1.21.4-123.jar', 'x'.repeat(500)); w('config/paper-global.yml', ''); w('server.properties', 'level-name=welt\n'); w('welt/level.dat', 'x');
  const d = (await a.get('/api/server/detect')).json;
  assert.equal(d.suggestion.jarFile, 'paper-1.21.4-123.jar');
  assert.equal(d.suggestion.type, 'paper');
  assert.equal(d.suggestion.version, '1.21.4');
  assert.equal(d.hasWorld, true);
  assert.equal(d.level, 'welt');
});

test('Erkennung: Forge und NeoForge über die Argumentdatei', async () => {
  wipe(); w('libraries/net/minecraftforge/forge/1.20.1-47.2.0/unix_args.txt', '-x'); w('server.jar', 'x');
  let d = (await a.get('/api/server/detect')).json;
  assert.deepEqual([d.suggestion.type, d.suggestion.version, d.suggestion.launchArgsFile], ['forge', '1.20.1', 'libraries/net/minecraftforge/forge/1.20.1-47.2.0/unix_args.txt']);
  wipe(); w('libraries/net/neoforged/neoforge/21.1.65/unix_args.txt', '-x');
  d = (await a.get('/api/server/detect')).json;
  assert.deepEqual([d.suggestion.type, d.suggestion.version], ['neoforge', '1.21.1']);
});

test('Erkennung: Fabric, Installer wird nicht gewählt, leerer Ordner', async () => {
  wipe(); w('.fabric/x', ''); w('fabric-server-launch.jar', 'x'); w('fabric-installer-1.0.jar', 'x'.repeat(9000)); w('server.jar', 'x');
  let d = (await a.get('/api/server/detect')).json;
  assert.deepEqual([d.suggestion.type, d.suggestion.jarFile], ['fabric', 'fabric-server-launch.jar']);
  wipe();
  d = (await a.get('/api/server/detect')).json;
  assert.equal(d.suggestion, null);
  assert.ok(d.notes.length);
});

test('Übernehmen: prüft Dateien, speichert Einstellungen', async () => {
  wipe(); w('mein-server.jar', 'x'); w('libraries/net/minecraftforge/forge/1.20.1-47.2.0/unix_args.txt', '-x');
  assert.equal((await a.post('/api/server/adopt', { jarFile: 'gibts-nicht.jar' })).status, 400);
  assert.equal((await a.post('/api/server/adopt', { jarFile: '../x.jar' })).status, 400);
  assert.equal((await a.post('/api/server/adopt', { launchArgsFile: '../config.json' })).status, 400);
  assert.equal((await a.post('/api/server/adopt', { jarFile: 'mein-server.jar', type: 'unsinn' })).status, 400);
  assert.equal((await a.post('/api/server/adopt', { jarFile: 'mein-server.jar', type: 'paper', version: '1.21.4' })).status, 200);
  assert.equal((await a.get('/api/config')).json.jarFile, 'mein-server.jar');
  const info = (await a.get('/api/mods/info')).json;
  assert.deepEqual([info.type, info.version], ['paper', '1.21.4']);
  assert.equal((await a.post('/api/server/adopt', { launchArgsFile: 'libraries/net/minecraftforge/forge/1.20.1-47.2.0/unix_args.txt', type: 'forge', version: '1.20.1' })).status, 200);
  assert.equal((await a.get('/api/config')).json.launchArgsFile, 'libraries/net/minecraftforge/forge/1.20.1-47.2.0/unix_args.txt');
  // Rechte: Moderator darf das nicht
  await a.post('/api/users', { username: 'm9', password: 'passwort123', role: 'moderator' });
  const m = await p.client().login('m9', 'passwort123');
  assert.equal((await m.get('/api/server/detect')).status, 403);
});

/* ---- Spielerstatistik rückwirkend ---- */
test('Spielzeit, letzter Besuch, Beitritte und Ban-Verlauf aus vorhandenen Daten', async () => {
  wipe();
  const uuid = '11111111-2222-3333-4444-555555555555';
  w('server.properties', 'level-name=world\n');
  w('usercache.json', JSON.stringify([{ name: 'Steve', uuid, expiresOn: '2099-01-01' }]));
  w(`world/stats/${uuid}.json`, JSON.stringify({ stats: { 'minecraft:custom': { 'minecraft:play_time': 216000, 'minecraft:deaths': 7, 'minecraft:mob_kills': 120 } }, DataVersion: 3955 }));
  w(`world/playerdata/${uuid}.dat`, 'x');
  const old = new Date('2026-11-10T20:00:00Z'); fs.utimesSync(path.join(S, `world/playerdata/${uuid}.dat`), old, old);
  const d = path.join(S, 'logs'); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, '2026-11-01-1.log.gz'), zlib.gzipSync('[10:00:00] [Server thread/INFO]: Steve joined the game\n[10:05:00] [Server thread/INFO]: Steve left the game\n[11:00:00] [Server thread/INFO]: Banned Steve: Griefing\n'));
  fs.writeFileSync(path.join(d, 'latest.log'), '[12:00:00] [Server thread/INFO]: Steve joined the game\n[12:30:00] [Server thread/INFO]: Unbanned Steve\n');
  w('banned-players.json', JSON.stringify([{ uuid, name: 'Steve', created: '2026-11-02 09:00:00 +0000', source: 'Alex', expires: 'forever', reason: 'Cheating' }]));
  const r = (await a.get('/api/players/stats')).json;
  assert.equal(r.hasStats, true);
  const s = r.players.find((x) => x.name === 'Steve');
  assert.equal(s.playSeconds, 10800); // 216000 Ticks = 3 Stunden
  assert.equal(s.deaths, 7);
  assert.equal(s.mobKills, 120);
  assert.equal(s.joins, 2);
  assert.equal(s.banned, true);
  assert.equal(new Date(s.firstSeen).toISOString().slice(0, 10), '2026-11-01');
  assert.ok(s.lastSeen >= Date.parse('2026-11-10T20:00:00Z')); // playerdata-Datei oder Log, was neuer ist
  const h = (await a.get('/api/players/history?name=Steve')).json.events;
  assert.ok(h.some((e) => e.type === 'ban' && e.reason === 'Griefing'));
  assert.ok(h.some((e) => e.type === 'unban'));
  assert.ok(h.some((e) => e.current && e.reason === 'Cheating' && e.source === 'Alex'));
  assert.equal((await a.get('/api/players/history?name=../x')).status, 400);
});

test('Merkdatei: Besuche bleiben, auch wenn die Logs gelöscht werden', async () => {
  fs.rmSync(path.join(S, 'logs'), { recursive: true, force: true });
  await new Promise((r) => setTimeout(r, 2500)); // Merkdatei wird verzögert geschrieben
  const s = (await a.get('/api/players/stats')).json.players.find((x) => x.name === 'Steve');
  assert.equal(s.joins, 2);
  assert.equal(new Date(s.firstSeen).toISOString().slice(0, 10), '2026-11-01');
});

/* ---- Erster Upload: kompletten Server hochladen ---- */
test('Server hochladen: .tar.gz und .zip, mit und ohne Wurzelordner, Symlinks und falsche Dateien werden abgelehnt', { timeout: 60000 }, async () => {
  const { execFileSync } = require('node:child_process');
  const zlib = require('node:zlib'); void zlib;
  const q = await startPanel();
  try {
    const a2 = await q.admin();
    const S2 = q.serverDir;
    const work = path.join(q.dir, 'imp');
    fs.mkdirSync(path.join(work, 'meinserver/world'), { recursive: true });
    fs.writeFileSync(path.join(work, 'meinserver/paper-1.21.4-9.jar'), 'jar');
    fs.writeFileSync(path.join(work, 'meinserver/world/level.dat'), 'welt');
    fs.mkdirSync(path.join(work, 'meinserver/config'), { recursive: true });
    fs.writeFileSync(path.join(work, 'meinserver/config/paper-global.yml'), '');
    execFileSync('tar', ['-czf', path.join(work, 'mit-ordner.tar.gz'), '-C', work, 'meinserver']); // alles in einem Ordner
    execFileSync('tar', ['-czf', path.join(work, 'flach.tar.gz'), '-C', path.join(work, 'meinserver'), '.']); // direkt im Archiv
    fs.symlinkSync('/etc', path.join(work, 'meinserver/link'));
    execFileSync('tar', ['-czf', path.join(work, 'link.tar.gz'), '-C', work, 'meinserver']);
    fs.writeFileSync(path.join(work, 'kaputt.tar.gz'), 'kein archiv');
    const send = async (file, name) => {
      const fd = new FormData();
      fd.append('file', new Blob([fs.readFileSync(path.join(work, file))]), name || file);
      return a2.request('POST', '/api/server/import', fd);
    };
    const wait = async () => {
      let s; const t0 = Date.now();
      do { s = (await a2.get('/api/server/import-status')).json; if (s.state === 'running') await new Promise((x) => setTimeout(x, 100)); } while (s.state === 'running' && Date.now() - t0 < 30000);
      return s;
    };
    assert.equal((await a2.get('/api/server/import-status')).json.state, 'idle');
    assert.equal((await send('mit-ordner.tar.gz', 'x.rar')).status, 400);
    // 1) alles in einem Ordner: der Ordner wird der Server-Ordner
    fs.writeFileSync(path.join(S2, 'alt.txt'), 'bisheriger server');
    assert.equal((await send('mit-ordner.tar.gz')).status, 200);
    let s = await wait();
    assert.equal(s.state, 'done', JSON.stringify(s));
    assert.equal(fs.readFileSync(path.join(S2, 'world/level.dat'), 'utf8'), 'welt');
    assert.ok(fs.existsSync(path.join(S2, 'paper-1.21.4-9.jar')));
    assert.equal(s.result.suggestion.type, 'paper');
    assert.equal(s.result.suggestion.version, '1.21.4');
    assert.ok(fs.existsSync(path.join(q.dir, 'server.before-import/alt.txt')), 'der alte Ordner bleibt erhalten');
    // 2) flach, als zip
    fs.rmSync(path.join(work, 'meinserver/link'));
    if (fs.existsSync('/usr/bin/zip') || fs.existsSync('/usr/local/bin/zip')) {
      execFileSync('zip', ['-qr', path.join(work, 'flach.zip'), '.'], { cwd: path.join(work, 'meinserver') });
      assert.equal((await send('flach.zip')).status, 200);
      s = await wait();
      assert.equal(s.state, 'done', JSON.stringify(s));
      assert.equal(fs.readFileSync(path.join(S2, 'world/level.dat'), 'utf8'), 'welt');
    }
    // 3) flaches tar.gz
    assert.equal((await send('flach.tar.gz')).status, 200);
    s = await wait();
    assert.equal(s.state, 'done', JSON.stringify(s));
    assert.ok(fs.existsSync(path.join(S2, 'config/paper-global.yml')));
    // 4) Symlink und kaputte Datei: abgelehnt, Server-Ordner bleibt
    assert.equal((await send('link.tar.gz')).status, 200);
    s = await wait();
    assert.equal(s.state, 'error');
    assert.match(s.error, /Verknüpfungen/);
    assert.ok(fs.existsSync(path.join(S2, 'world/level.dat')));
    assert.equal((await send('kaputt.tar.gz')).status, 200);
    s = await wait();
    assert.equal(s.state, 'error');
    assert.ok(fs.existsSync(path.join(S2, 'world/level.dat')));
    // Rechte: Betrachter und Moderator ohne „Installation“ dürfen das nicht
    await a2.post('/api/users', { username: 'm5', password: 'passwort123', role: 'moderator' });
    const m = await q.client().login('m5', 'passwort123');
    const fd = new FormData(); fd.append('file', new Blob(['x']), 'x.zip');
    assert.equal((await m.request('POST', '/api/server/import', fd)).status, 403);
    assert.ok(!fs.readdirSync(q.dir).some((n) => n.startsWith('.import-') && fs.statSync(path.join(q.dir, n)).isDirectory() && n !== '.import-tmp'), 'keine Reste');
  } finally { await q.stop(); }
});

test('server.properties speichern (Port ändern) funktioniert und wird wieder gelesen', async () => {
  w('server.properties', 'server-port=25848\nmotd=a\n');
  const r = await a.request('PUT', '/api/properties', { props: { 'server-port': '25565' } });
  assert.equal(r.status, 200, r.text);
  const g = await a.get('/api/properties');
  assert.equal(g.json.props['server-port'], '25565');
});
