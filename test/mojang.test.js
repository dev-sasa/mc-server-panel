'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.MCPANEL_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpanel-moj-'));
const { lookupMojang, lookupBedrock } = require('../lib/mojang');

test('Mojang-/Bedrock-Abgleich: Anfrage wird mit Kennung gesendet, Antworten werden ausgewertet', async () => {
  const real = global.fetch;
  const seen = [];
  global.fetch = async (url, opt) => {
    seen.push({ url: String(url), ua: opt && opt.headers && opt.headers['User-Agent'] });
    if (String(url).includes('minecraftservices')) return { ok: true, status: 200, json: async () => ({ name: 'Sasaaaa_', id: 'abc123' }) };
    return { ok: true, status: 200, json: async () => ({ xuid: 123 }) };
  };
  try {
    const r = await lookupMojang('Sasaaaa_');
    assert.deepEqual(r, { status: 'found', name: 'Sasaaaa_', uuid: 'abc123' });
    const b = await lookupBedrock('Spieler1');
    assert.equal(b.status, 'found');
    assert.ok(seen.every((s) => s.ua), 'User-Agent fehlt: ' + JSON.stringify(seen));
  } finally { global.fetch = real; }
});
