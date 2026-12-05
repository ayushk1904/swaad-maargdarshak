import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';

test('public server serves browser assets and blocks private project files', async (t) => {
  process.env.PORT = '0';
  const { server } = await import('../server/index.js');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  if (!server.listening) await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  for (const pathname of ['/', '/index.html', '/src/main.js', '/src/call-utils.js', '/src/recipe-client.js', '/src/styles.css', '/src/assets/swaad-maargdarshak-logo.png']) {
    const response = await fetch(`${base}${pathname}`);
    assert.equal(response.status, 200, pathname);
    assert.equal(response.headers.get('cache-control'), 'no-cache');
    await response.arrayBuffer();
  }
  for (const pathname of ['/.env', '/%2eenv', '/.data/auth-users.json', '/.git/config', '/server/index.js', '/node_modules/mongodb/package.json', '/package.json', '/README.md', '/src/../.env', '/src/%2e%2e%5c.env', '/src/.private.js']) {
    const response = await fetch(`${base}${pathname}`);
    assert.equal(response.status, 403, pathname);
    assert.deepEqual(await response.json(), { message: 'Forbidden' });
  }
  const missing = await fetch(`${base}/src/missing.js`);
  for (const privatePath of ['/kitchen_vision.py', '/requirements.txt', '/.venv/pyvenv.cfg']) {
    assert.equal((await fetch(`${base}${privatePath}`)).status, 403);
  }
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { message: 'Not found' });
});
