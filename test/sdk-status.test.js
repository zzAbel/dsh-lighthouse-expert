import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleLighthouseApi } from '../lib/local-api.js';
test('update status reads cached metadata only and cannot initiate an install', async () => {
  let reads = 0;
  const cached = { current: '0.6.0-rc.7', status: 'update-available', candidate: '0.7.0', checkedAt: 1 };
  const readCached = async () => {
    reads++;
    return cached;
  };
  for (const method of ['GET', 'POST']) {
    const res = {
      code: 0,
      setHeader() {},
      set statusCode(value) {
        this.code = value;
      },
    };
    const body = await new Promise((resolve) => {
      res.end = (raw) => resolve(JSON.parse(raw));
      handleLighthouseApi(
        { method, url: '/lighthouse?action=update-status' },
        res,
        {},
        undefined,
        undefined,
        readCached,
      );
    });
    assert.equal(res.code, method === 'GET' ? 200 : 404);
    if (method === 'GET') assert.deepEqual(body, { update: cached });
  }
  assert.equal(reads, 1);
});

test('status exposes effective readonly without secrets', async () => {
  const response = await new Promise((resolve) => {
    handleLighthouseApi(
      { method: 'GET', url: '/lighthouse?action=status' },
      {
        setHeader() {},
        end(body) {
          resolve(JSON.parse(body));
        },
      },
      { getAuthStatus: async () => 'authorized' },
      undefined,
      { backend: 'sdk', readonly: false },
    );
  });
  assert.equal(response.connection.readonly, false);
  assert.deepEqual(Object.keys(response.connection).sort(), ['backend', 'readonly']);
});

test('list keeps coverage note and failed regions so a failed query is not read as an empty account', async () => {
  const api = {
    getAuthStatus: async () => 'authorized',
    listInstances: async () => ({
      markdown: '',
      instances: [],
      regionsQueried: [],
      failedRegions: ['ap-beijing'],
      note: 'Regions failed or incomplete: ap-beijing',
    }),
  };
  const response = await new Promise((resolve) => {
    handleLighthouseApi(
      { method: 'GET', url: '/lighthouse?action=list' },
      {
        setHeader() {},
        end(body) {
          resolve(JSON.parse(body));
        },
      },
      api,
      undefined,
      { backend: 'tccli', readonly: false },
    );
  });
  assert.deepEqual(response.failedRegions, ['ap-beijing']);
  assert.match(response.note, /ap-beijing/);
});
