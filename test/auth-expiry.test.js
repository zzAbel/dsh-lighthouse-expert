import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createTccli } from '../lib/cloud-core/tccli.js';
import { createTccliBackend } from '../lib/adapters/dsh/tccli-backend.js';
import { apply } from '../lib/index.js';
import { handleLighthouseApi } from '../lib/local-api.js';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lh-auth-expiry-'));
  const home = join(dir, 'lighthouse-expert', 'tccli-home');
  mkdirSync(join(home, '.tccli'), { recursive: true });
  writeFileSync(join(home, '.tccli', 'lighthouse-expert.credential'), '{}');
  const executable = join(dir, 'tccli');
  writeFileSync(
    executable,
    `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path')
const home = process.env.HOME, args = process.argv.slice(2)
if (args[0] === '--version') { console.log('3.1.208.1'); process.exit() }
if (args[0] === 'auth') {
  fs.writeFileSync(path.join(home, 'did-login'), 'yes')
  process.exit()
}
fs.appendFileSync(path.join(home, 'cloud-calls'), args[1] + '\\n')
const failure = JSON.parse(fs.readFileSync(path.join(home, 'failure.json'), 'utf8'))
if (failure.format === 'success') {
  console.log(JSON.stringify({Response:{InstanceSet:[{InstanceName:'code:TokenFailure '}],TotalCount:1}}))
  process.exit()
}
const value = failure.format === 'text' ? '[TencentCloudSDKException] code:' + failure.code + ' message:private-secret' : JSON.stringify({Response:{Error:{Code:failure.code,Message:'private-secret'}}})
process[failure.stream || 'stdout'].write(value)
process.exit(1)
`,
    { mode: 0o700 },
  );
  const managed = { locate: async () => executable };
  const create = () => createTccli({ home, managed, env: { PATH: process.env.PATH, DISPLAY: ':0' } });
  const cli = create();
  t.after(() => {
    cli.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    home,
    cli,
    create,
    fail(code, format = 'json', stream = 'stdout') {
      writeFileSync(join(home, 'failure.json'), JSON.stringify({ code, format, stream }));
    },
  };
}
const request = {
  service: 'lighthouse',
  version: '2020-03-24',
  action: 'DescribeInstances',
  region: 'ap-guangzhou',
  params: {},
  timeoutMs: 5000,
};
const config = { timeoutMs: 5000, region: 'ap-guangzhou', backgroundUpdateCheck: false };
async function finished(cli, id) {
  for (let i = 0; i < 150; i++) {
    const poll = await cli.pollAuthFlow(id);
    if (poll.status !== 'pending') return poll;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('login did not settle');
}

for (const [code, format, stream] of [
  ['TokenFailure', 'json', 'stdout'],
  ['AuthFailure.TokenFailure', 'json', 'stderr'],
  ['AuthFailure.TokenExpired', 'text', 'stdout'],
  ['InvalidSessionToken', 'text', 'stderr'],
]) test(`${code} invalidates authorization on the first failed call (${stream}/${format})`, async (t) => {
    const f = fixture(t);
    f.fail(code, format, stream);
    assert.equal(await f.cli.getAuthStatus(), 'authorized');
    await assert.rejects(f.cli.transport({ ...request, signal: new AbortController().signal }), { code });
    assert.equal(await f.cli.getAuthStatus(), 'expired');
    const restarted = f.create();
    assert.equal(await restarted.getAuthStatus(), 'expired', 'restart must not revive rejected credentials');
    await assert.rejects(restarted.transport({ ...request, signal: new AbortController().signal }), {
      code: 'TCCLI_AUTH_REQUIRED',
    });
    assert.equal(readFileSync(join(f.home, 'cloud-calls'), 'utf8').trim().split('\n').length, 1);
    const flow = await restarted.startAuthFlow();
    assert.equal((await finished(restarted, flow.flowId)).status, 'authorized');
    assert.equal(
      readFileSync(join(f.home, 'did-login'), 'utf8'),
      'yes',
      'expired credentials cannot short-circuit login',
    );
    assert.equal(await restarted.getAuthStatus(), 'authorized');
    assert.equal(await f.create().getAuthStatus(), 'authorized');
  });

for (const code of [
  'UnauthorizedOperation',
  'UnauthorizedOperation.NoPermission',
  'AuthFailure.UnauthorizedOperation',
  'RequestLimitExceeded',
  'AuthFailure.SignatureExpire',
]) {
  test(`${code} is not misreported as expired authorization`, async (t) => {
    const f = fixture(t);
    f.fail(code);
    await assert.rejects(f.cli.transport({ ...request, signal: new AbortController().signal }), { code });
    assert.equal(await f.cli.getAuthStatus(), 'authorized');
  });
}

test('successful business JSON containing code text never invalidates credentials', async (t) => {
  const f = fixture(t);
  f.fail('TokenFailure', 'success');
  const result = await f.cli.transport({ ...request, signal: new AbortController().signal });
  assert.equal(result.TotalCount, 1);
  assert.equal(await f.cli.getAuthStatus(), 'authorized');
});

test('an old successful login flow stops reporting authorized after cloud rejection', async (t) => {
  const f = fixture(t);
  const flow = await f.cli.startAuthFlow();
  assert.equal((await finished(f.cli, flow.flowId)).status, 'authorized');
  f.fail('TokenFailure');
  await assert.rejects(f.cli.transport({ ...request, signal: new AbortController().signal }));
  assert.notEqual((await f.cli.pollAuthFlow(flow.flowId)).status, 'authorized');
});

function probeFixture(t, probe) {
  const dir = mkdtempSync(join(tmpdir(), 'lh-auth-probe-'));
  const home = join(dir, 'lighthouse-expert', 'tccli-home');
  mkdirSync(join(home, '.tccli'), { recursive: true });
  writeFileSync(join(home, '.tccli', 'lighthouse-expert.credential'), '{}');
  const executable = join(dir, 'tccli');
  const probeScript
    = probe === 'expired'
      ? `process.stdout.write(JSON.stringify({Response:{Error:{Code:'AuthFailure.TokenExpired'}}}));process.exit(1)`
      : `console.log(JSON.stringify({Response:{Arn:'qcs::cam::uin/1:uin/1'}}));process.exit()`;
  const failure
    = probe === 'tls'
      ? `process.stderr.write("[TencentCloudSDKException] code:ClientNetworkError message:SSLError(SSLCertVerificationError(1, '[SSL: CERTIFICATE_VERIFY_FAILED]')))")`
      : `process.stdout.write(JSON.stringify({Response:{Error:{Code:'ClientNetworkError',Message:'private-secret'}}}))`;
  writeFileSync(
    executable,
    `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path')
const home = process.env.HOME, args = process.argv.slice(2)
if (args[0] === '--version') { console.log('3.1.208.1'); process.exit() }
if (args[0] === 'auth') { process.exit() }
fs.appendFileSync(path.join(home, 'cloud-calls'), args[0] + ' ' + args[1] + '\\n')
if (args[0] === 'sts') { ${probeScript} }
${failure}
process.exit(1)
`,
    { mode: 0o700 },
  );
  const cli = createTccli({
    home,
    managed: { locate: async () => executable },
    env: { PATH: process.env.PATH, DISPLAY: ':0' },
  });
  t.after(() => {
    cli.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  return { home, cli, calls: () => readFileSync(join(home, 'cloud-calls'), 'utf8') };
}

test('a network-flavoured failure becomes a login prompt once the credential probe is rejected', async (t) => {
  const f = probeFixture(t, 'expired');
  assert.equal(await f.cli.getAuthStatus(), 'authorized');
  await assert.rejects(f.cli.transport({ ...request, signal: new AbortController().signal }), {
    code: 'TCCLI_AUTH_REQUIRED',
  });
  assert.equal(await f.cli.getAuthStatus(), 'expired', '过期必须反映到状态，界面才会提示重新授权');
  assert.match(f.calls(), /sts GetCallerIdentity/, '必须先验证凭据再判定');
  assert.doesNotMatch(f.calls(), /private-secret/);

  const flow = await f.cli.startAuthFlow();
  assert.equal((await finished(f.cli, flow.flowId)).status, 'authorized');
  assert.equal(await f.cli.getAuthStatus(), 'authorized', '重新授权后必须清除过期标记');
});

test('a TLS interception failure is reported as a certificate problem without probing or expiring', async (t) => {
  const f = probeFixture(t, 'tls');
  await assert.rejects(f.cli.transport({ ...request, signal: new AbortController().signal }), {
    code: 'TCCLI_TLS_VERIFY_FAILED',
  });
  assert.equal(await f.cli.getAuthStatus(), 'authorized', '证书问题不得把状态改成过期');
  assert.doesNotMatch(f.calls(), /sts GetCallerIdentity/, 'TLS 通道不可用时不做凭据探测');
});

test('a genuine network fault is not misreported as expired authorization', async (t) => {
  const f = probeFixture(t, 'valid');
  await assert.rejects(f.cli.transport({ ...request, signal: new AbortController().signal }), {
    code: 'ClientNetworkError',
  });
  assert.equal(await f.cli.getAuthStatus(), 'authorized', '探测成功后不得误判为过期');
  assert.match(f.calls(), /sts GetCallerIdentity/);
});

test('instance aggregation propagates credential failure instead of returning an empty partial list', async (t) => {
  const f = fixture(t);
  f.fail('TokenFailure');
  const api = createTccliBackend(config, f.cli);
  await assert.rejects(api.listInstances('ap-guangzhou'), { code: 'TokenFailure' });
});

test('local instances route returns refreshed auth status after first failure', async (t) => {
  const f = fixture(t);
  f.fail('TokenFailure');
  const api = createTccliBackend(config, f.cli);
  const result = await new Promise((resolve) => {
    const res = {
      statusCode: 0,
      setHeader() {},
      end(raw) {
        resolve({ status: this.statusCode, body: JSON.parse(raw) });
      },
    };
    handleLighthouseApi({ method: 'GET', url: '/lighthouse?action=list' }, res, api);
  });
  assert.equal(result.body.auth, 'expired');
  assert.equal(result.body.authStatus, 'expired');
  assert.equal(result.body.isError, true);
  assert.doesNotMatch(JSON.stringify(result), /private-secret/);
});

for (const [name, args] of [
  ['lighthouse_list_instances', { region: 'ap-guangzhou' }],
  ['lighthouse_describe_instances', { Region: 'ap-guangzhou' }],
  [
    'lighthouse_infra_read_api',
    { service: 'lighthouse', version: '2020-03-24', action: 'DescribeInstances', params: {} },
  ],
]) test(`${name} projects the first rejection into login card metadata without retries`, async (t) => {
    const f = fixture(t);
    const oldHome = process.env.DSH_HOME;
    const oldPath = process.env.PATH;
    process.env.DSH_HOME = f.dir;
    process.env.PATH = `${f.dir}:${oldPath}`;
    const tools = new Map();
    const disposers = [];
    t.after(async () => {
      for (const dispose of disposers) await dispose();
      if (oldHome === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = oldHome;
      process.env.PATH = oldPath;
    });
    const ctx = {
      tools: {
        register(tool) {
          tools.set(tool.name, tool);
        },
        guard() {},
      },
      on() {},
      inject() {},
      effect(fn) {
        disposers.push(fn());
      },
    };
    apply(ctx, config);
    await new Promise((resolve) => setImmediate(resolve));
    f.fail('TokenFailure');
    const tool = tools.get(name);
    assert.ok(tool, name);
    const result = await tool.execute(args, { signal: new AbortController().signal });
    assert.equal(result.authStatus, 'expired', name);
    assert.equal(result.isError, true);
    assert.equal(tool.output.presentationMeta(args, result).authStatus, 'expired');
    const markdown = JSON.stringify(tool.output.render(args, result));
    assert.match(markdown, /登录/);
    assert.doesNotMatch(markdown, /private-secret|没有实例/);
    assert.equal((await tools.get('lighthouse_auth_status').execute({})).authStatus, 'expired');
    assert.equal(readFileSync(join(f.home, 'cloud-calls'), 'utf8').trim().split('\n').length, 1);
  });
