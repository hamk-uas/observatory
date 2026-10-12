import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApiDocsHandler } from '../tooling/api-docs.mjs';

test('docs middleware confines requests to the docs directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'observatory-docs-'));
  try {
    await mkdir(join(root, 'public/api/data'), { recursive: true });
    await mkdir(join(root, 'outside'));
    await writeFile(join(root, 'public/api/data/index.html'), 'docs');
    await writeFile(join(root, 'outside/private.json'), 'private');
    await symlink(join(root, 'outside'), join(root, 'public/api/escape'), 'junction');
    const handler = createApiDocsHandler(join(root, 'public'));
    async function request(url) {
      const result = { statusCode: 200, headers: {}, body: undefined, next: false };
      await handler({ url }, {
        get statusCode() { return result.statusCode; },
        set statusCode(value) { result.statusCode = value; },
        setHeader(name, value) { result.headers[name] = value; },
        end(body) { result.body = body?.toString(); },
      }, () => { result.next = true; });
      return result;
    }
    assert.equal((await request('/api/data/?query=1')).body, 'docs');
    for (const path of ['/api/../../outside/private.json', '/api/%2e%2e/%2e%2e/outside/private.json', '/api/escape/private.json']) {
      assert.equal((await request(path)).statusCode, 403, path);
    }
    assert.equal((await request('/api/%zz')).statusCode, 400);
    assert.equal((await request('/api/missing.html')).next, true);
    assert.equal((await request('/data/')).next, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});