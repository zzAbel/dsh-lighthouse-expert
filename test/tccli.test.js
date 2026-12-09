import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { authorizationResult, createTccli, isHeadless, officialAuthorizeUrl } from '../lib/cloud-core/tccli.js';
import { managedTccli } from '../lib/cloud-core/tccli-install.js';
import { installPrivatePython, PYTHON_BUILDS, pythonBuildKey } from '../lib/cloud-core/tccli-python.js';
import { handleLighthouseApi, isRemoteRequest } from '../lib/local-api.js';

/** A temp dir that allows executing scripts (some CI hosts mount /tmp noexec). */
function execDir(prefix) {
  for (const base of [tmpdir(), new URL('.', import.meta.url).pathname]) {
    const dir = mkdtempSync(join(base, prefix));
    const probe = join(dir, 'probe');
    writeFileSync(probe, '#!/bin/sh\nexit 0\n');
    chmodSync(probe, 0o700);
    if (spawnSync(probe).status === 0) return dir;
    rmSync(dir, { recursive: true, force: true });
  }
  throw new Error('no executable temp directory');
}
function script(dir, name, body) {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o700);
  return path;
}
/** Fake TCCLI: version, login/logout write/remove the profile, API calls echo argv and the request body. */
function fakeTccli(dir, version = '3.1.208.1') {
  return script(
    dir,
    'tccli',
    `
case "$1" in
  --version) echo "${version}" ;;
  auth)
    if [ "$2" = login ]; then
      case "$*" in *"--browser no"*)
        echo 'Open https://evil.example/open/authorize?x=1 first'
        printf 'https://cloud.tencent.com/open/authorize?scope=login'; sleep 0.03; printf '&app_id=1&state=abc\\n'
        IFS= read -r code
        [ "$code" = "VALIDCODE1234567890" ] || exit 1 ;;
      esac
      mkdir -p "$HOME/.tccli" && echo '{}' > "$HOME/.tccli/lighthouse-expert.credential"; exit 0
    fi
    if [ "$2" = logout ]; then rm -f "$HOME/.tccli/lighthouse-expert.credential"; exit 0; fi ;;
  *)
    for a; do last="$a"; done
    body=$(cat "\${last#file://}")
    printf '%s\\n' "$*" > "$HOME/last-argv"
    case "$2" in
      ExpiredAction) echo '{"Response":{"Error":{"Code":"AuthFailure.TokenExpired","Message":"x"}}}' ;;
      MissingAction) echo 'invalid choice: MissingAction' >&2; exit 2 ;;
      *) printf '{"Response":{"RequestId":"req","Echo":%s}}\\n' "$body" ;;
    esac ;;
esac`,
  );
}
const pollUntil = async (cli, id, done) => {
  for (let i = 0; i < 200; i++) {
    const state = await cli.pollAuthFlow(id);
    if (done(state)) return state;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('flow did not finish');
};

test('TCCLI login, cloud calls and logout use the plugin-private profile only', async () => {
  const dir = execDir('tccli-flow-');
  try {
    const home = join(dir, 'home');
    const exe = fakeTccli(dir);
    const managed = {
      locate: async () => exe,
      install: async () => {
        throw new Error('must not install');
      },
    };
    const cli = createTccli({
      home,
      env: { PATH: process.env.PATH, DISPLAY: ':0', TENCENTCLOUD_SECRET_ID: 'leak', TCCLI_PROFILE: 'other' },
      managed,
    });
    assert.equal(await cli.getAuthStatus(), 'unauthorized');
    await assert.rejects(
      cli.transport({
        service: 'lighthouse',
        version: '2020-03-24',
        action: 'DescribeRegions',
        region: 'ap-guangzhou',
        params: {},
        signal: new AbortController().signal,
        timeoutMs: 5000,
      }),
      { code: 'TCCLI_AUTH_REQUIRED' },
    );
    const { flowId, authorizeUrl } = await cli.startAuthFlow();
    assert.equal(authorizeUrl, null);
    assert.equal((await pollUntil(cli, flowId, (s) => s.status !== 'pending')).status, 'authorized');
    assert.equal(await cli.getAuthStatus(), 'authorized');

    const data = await cli.transport({
      service: 'lighthouse',
      version: '2020-03-24',
      action: 'DescribeRegions',
      region: 'ap-guangzhou',
      params: { Limit: 1 },
      signal: new AbortController().signal,
      timeoutMs: 5000,
    });
    assert.deepEqual(data, { RequestId: 'req', Echo: { Limit: 1 } });
    const argv = readFileSync(join(home, 'last-argv'), 'utf8');
    assert.match(
      argv,
      /^lighthouse DescribeRegions --profile lighthouse-expert --version 2020-03-24 --region ap-guangzhou --output json --timeout 5 --cli-input-json file:\/\//,
    );
    assert.deepEqual(
      readdirSync(home).filter((n) => n.startsWith('request-')),
      [],
      'request files are removed',
    );

    await assert.rejects(
      cli.transport({
        service: 'lighthouse',
        version: '2020-03-24',
        action: 'MissingAction',
        region: '',
        params: {},
        signal: new AbortController().signal,
        timeoutMs: 5000,
      }),
      { code: 'TCCLI_ACTION_UNAVAILABLE' },
    );
    await assert.rejects(
      cli.transport({
        service: 'Lighthouse;rm',
        version: '2020-03-24',
        action: 'DescribeRegions',
        region: '',
        params: {},
        signal: new AbortController().signal,
        timeoutMs: 5000,
      }),
      { code: 'TCCLI_INVALID_ROUTE' },
    );
    await assert.rejects(
      cli.transport({
        service: 'lighthouse',
        version: '2020-03-24',
        action: 'ExpiredAction',
        region: '',
        params: {},
        signal: new AbortController().signal,
        timeoutMs: 5000,
      }),
      { code: 'AuthFailure.TokenExpired' },
    );
    assert.equal(await cli.getAuthStatus(), 'expired');

    await cli.revokeAuth();
    assert.equal(existsSync(join(home, '.tccli', 'lighthouse-expert.credential')), false);
    assert.equal(await cli.getAuthStatus(), 'unauthorized');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('missing or outdated TCCLI triggers the managed install and install errors are explained per stage', async () => {
  const dir = execDir('tccli-install-');
  try {
    const old = fakeTccli(dir, '3.1.100.1');
    assert.equal(
      await createTccli({
        home: join(dir, 'a'),
        executable: old,
        managed: { locate: async () => undefined, install: async () => old },
      }).getAuthStatus(),
      'cli_outdated',
    );
    assert.equal(
      await createTccli({
        home: join(dir, 'b'),
        executable: join(dir, 'missing'),
        managed: { locate: async () => undefined, install: async () => old },
      }).getAuthStatus(),
      'cli_missing',
    );

    const hostPython = [{ command: 'python3', path: '/usr/bin/python3.12', version: '3.12.3', status: 'no-venv' }];
    for (const [code, pattern, detail] of [
      [
        'TCCLI_INSTALL_PYTHON_DOWNLOAD',
        /\/usr\/bin\/python3\.12 3\.12\.3 缺少 venv 模块.*github\.com、registry\.npmmirror\.com.*python3-venv/,
        ['github.com', 'registry.npmmirror.com'],
      ],
      ['TCCLI_INSTALL_INDEX_UNREACHABLE', /pypi\.org.*代理/, ['pypi.org']],
      ['TCCLI_INSTALL_PACKAGES', /mirrors\.cloud\.tencent\.com/, ['mirrors.cloud.tencent.com']],
      ['TCCLI_INSTALL_CURL_MISSING', /curl/],
      ['TCCLI_INSTALL_PYTHON_INTEGRITY', /完整性校验失败/],
      ['TCCLI_INSTALL_VENV', /插件专用 Python 环境/],
      ['TCCLI_INSTALL_FAILED', /校验失败/],
    ]) {
      let phaseSeen;
      const cli = createTccli({
        home: join(dir, code),
        executable: join(dir, 'missing'),
        managed: {
          locate: async () => undefined,
          install: async () => {
            throw Object.assign(new Error(code), { code, detail, hostPython });
          },
        },
      });
      const { flowId } = await cli.startAuthFlow();
      const state = await pollUntil(cli, flowId, (s) => {
        phaseSeen ??= s.phase;
        return s.status !== 'pending';
      });
      assert.equal(state.status, 'error');
      assert.match(state.message, pattern);
      assert.doesNotMatch(state.message, /Python 3\.10–3\.12 及可用的 venv\/pip/);
    }

    // Successful install then login, without the user doing anything else.
    const fresh = fakeTccli(mkdtempSync(join(dir, 'new-')));
    let installed = 0;
    const steps = [];
    const cli = createTccli({
      home: join(dir, 'ok'),
      executable: join(dir, 'missing'),
      env: { PATH: process.env.PATH, DISPLAY: ':0' },
      managed: {
        locate: async () => undefined,
        install: async (_signal, verify, options) => {
          installed++;
          options.onProgress({ step: 'packages', source: 'pypi.org' });
          await new Promise((r) => setTimeout(r, 50));
          assert.equal(await verify(fresh, new AbortController().signal), true);
          return fresh;
        },
      },
    });
    const { flowId } = await cli.startAuthFlow();
    assert.equal(
      (
        await pollUntil(cli, flowId, (s) => {
          if (s.progress) steps.push(s.progress.step);
          return s.status !== 'pending';
        })
      ).status,
      'authorized',
    );
    assert.equal(installed, 1);
    assert.ok(steps.includes('packages'), 'install progress is exposed while pending');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('authorization guidance points to the in-conversation card and never asks for secrets', () => {
  for (const status of ['unauthorized', 'expired', 'cli_missing', 'cli_outdated', 'cli_unavailable']) {
    const result = authorizationResult(status);
    assert.equal(result.isError, true);
    assert.ok(result.message.length > 0);
    assert.doesNotMatch(result.message, /AK|SK|SecretKey|密钥|令牌/);
  }
  assert.match(authorizationResult('cli_missing').message, /安装并授权/);
});

test('managed runtime only trusts a well-formed activation marker', async () => {
  const dir = execDir('tccli-locate-');
  try {
    const root = join(dir, 'runtime-3.1.208.1');
    const runtime = managedTccli(dir, {});
    assert.equal(await runtime.locate(), undefined);
    mkdirSync(join(root, 'venv-Abc123', 'bin'), { recursive: true });
    writeFileSync(join(root, 'active'), '../../etc');
    assert.equal(await runtime.locate(), undefined);
    writeFileSync(join(root, 'active'), 'venv-Abc123\n');
    assert.equal(await runtime.locate(), undefined, 'missing executable');
    writeFileSync(join(root, 'venv-Abc123', 'bin', 'tccli'), '');
    assert.equal(await runtime.locate(), join(root, 'venv-Abc123', 'bin', 'tccli'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('private Python fallback is pinned, verified before unpacking, and failures leave no partial runtime', async () => {
  assert.equal(Object.keys(PYTHON_BUILDS).length, 6);
  for (const [, sha] of Object.values(PYTHON_BUILDS)) assert.match(sha, /^[a-f0-9]{64}$/);
  assert.ok(Object.hasOwn(PYTHON_BUILDS, pythonBuildKey('linux', 'x64')));
  assert.ok(Object.hasOwn(PYTHON_BUILDS, pythonBuildKey('darwin', 'arm64')));

  const dir = execDir('tccli-python-');
  try {
    const signal = new AbortController().signal;
    const ok = { ok: true, exit: 0, stdout: '', missing: false };
    await assert.rejects(
      installPrivatePython(dir, async () => ok, signal, { key: 'win32-x64' }),
      { code: 'TCCLI_INSTALL_PYTHON_PLATFORM' },
    );
    await assert.rejects(
      installPrivatePython(dir, async () => ({ ...ok, ok: false, exit: 7 }), signal, { key: 'linux-x64-gnu' }),
      { code: 'TCCLI_INSTALL_PYTHON_DOWNLOAD' },
    );

    // Every source serves a tampered file: each one is tried, none is unpacked.
    const calls = [];
    const tampered = async (file, args) => {
      const output = args[args.indexOf('--output') + 1];
      calls.push(`${file}:${output === '/dev/null' ? 'probe' : 'download'}`);
      if (file === 'curl' && output !== '/dev/null') writeFileSync(output, 'not python');
      return { ...ok, stdout: args.at(-1) };
    };
    await assert.rejects(
      installPrivatePython(dir, tampered, signal, {
        key: 'linux-x64-gnu',
        sources: ['https://a.example/d', 'https://b.example/d'],
      }),
      (e) => e.code === 'TCCLI_INSTALL_PYTHON_INTEGRITY' && e.detail.length === 2,
    );
    assert.deepEqual(
      calls.filter((c) => c.endsWith('download')),
      ['curl:download', 'curl:download'],
    );
    assert.ok(!calls.some((c) => c.startsWith('tar')), 'tar must not run on an unverified archive');

    // No usable host Python and no network: classified as a download failure, host findings attached, nothing partial left.
    const bin = mkdtempSync(join(dir, 'bin-'));
    script(bin, 'curl', 'exit 7');
    const home = join(dir, 'home');
    await assert.rejects(
      managedTccli(home, { PATH: bin, HOME: home }, { pythonDirs: [] }).install(signal, async () => true),
      (e) => e.code === 'TCCLI_INSTALL_PYTHON_DOWNLOAD' && Array.isArray(e.hostPython) && e.hostPython.length === 0,
    );
    assert.deepEqual(readdirSync(join(home, 'runtime-3.1.208.1')), ['cache']);
    assert.deepEqual(readdirSync(join(home, 'runtime-3.1.208.1', 'cache')), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('host Python without ensurepip gets a hash-pinned pip and packages fall back to the next measured index', async () => {
  const dir = execDir('tccli-bootstrap-');
  try {
    const bin = mkdtempSync(join(dir, 'bin-'));
    const log = join(dir, 'log');
    writeFileSync(log, '');
    // curl: probes succeed (good.example is slower so bad.example ranks first); downloads from bad.example fail.
    script(
      bin,
      'curl',
      `
out=""; prev=""; url=""
for a; do [ "$prev" = "--output" ] && out="$a"; prev="$a"; url="$a"; done
echo "curl $out $url" >> "$FAKE_LOG"
case "$url" in *good.example*) [ "$out" = /dev/null ] && sleep 0.3 ;; esac
[ "$out" = /dev/null ] && exit 0
case "$url" in *bad.example*) exit 22 ;; esac
printf 'fake-pip-wheel' > "$out"; printf '%s' "$url"`,
    );
    // python: reports 3.12 with venv but no ensurepip (Debian/Ubuntu default), emulates venv/pip.
    const python = script(
      bin,
      'host-python',
      `
echo "py $*" >> "$FAKE_LOG"
case "$*" in
  *"-c "*) printf '{"v":[3,12,3],"exe":"%s","venv":true,"ensurepip":false}\\n' "$0" ;;
  *"-m venv"*) for a; do d="$a"; done; mkdir -p "$d/bin"; cp "$0" "$d/bin/python"; printf '#!/bin/sh\\nexit 0\\n' > "$d/bin/tccli"; chmod +x "$d/bin/tccli" ;;
  *"install --isolated --no-index"*) touch "$(dirname "$0")/pip-ok" ;;
  *"-m pip --version"*) [ -f "$(dirname "$0")/pip-ok" ] ;;
  *"--index-url https://bad.example/simple"*) exit 1 ;;
esac`,
    );
    const wheel = {
      path: 'packages/aa/pip-26.3-py3-none-any.whl',
      sha256: createHash('sha256').update('fake-pip-wheel').digest('hex'),
    };
    const home = join(dir, 'home');
    const runtime = managedTccli(
      home,
      { PATH: `${bin}:/usr/bin:/bin`, HOME: home, FAKE_LOG: log },
      { indexes: ['https://bad.example/simple', 'https://good.example/simple'], pythonDirs: [], pipWheel: wheel },
    );
    const steps = [];
    const path = await runtime.install(new AbortController().signal, async () => true, {
      pythonPath: python,
      onProgress: (p) => steps.push(`${p.step}:${p.source ?? ''}`),
    });
    assert.equal(path, await runtime.locate());
    const text = readFileSync(log, 'utf8');
    assert.match(text, /-m venv --without-pip/);
    assert.match(text, /pip-26\.3-py3-none-any\.whl\/pip install --isolated --no-index --no-deps/);
    assert.match(text, /curl \S+pip\.whl https:\/\/bad\.example\/packages\/aa\/pip-26\.3/);
    assert.match(text, /curl \S+pip\.whl https:\/\/good\.example\/packages\/aa\/pip-26\.3/);
    assert.ok(
      text.indexOf('--index-url https://bad.example/simple') < text.indexOf('--index-url https://good.example/simple'),
    );
    assert.deepEqual(
      steps.filter((s) => s.startsWith('packages')),
      ['packages:bad.example', 'packages:good.example'],
    );
    assert.ok(!existsSync(join(home, 'runtime-3.1.208.1', 'cache')), 'download cache is dropped once active');
    assert.ok(!readdirSync(join(home, 'runtime-3.1.208.1')).some((n) => n.startsWith('tmp-')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cancel detaches a preparing OAuth flow before a slow environment probe finishes; next login owns a fresh flow', async () => {
  const dir = execDir('tccli-cancel-race-');
  let release;
  const blocked = new Promise((resolve) => {
    release = resolve;
  });
  const exe = fakeTccli(dir);
  const cli = createTccli({
    home: join(dir, 'home'),
    env: { PATH: process.env.PATH },
    managed: { locate: () => blocked },
  });
  try {
    const first = await cli.startAuthFlow({ remote: true });
    let deadline;
    try {
      await Promise.race([
        cli.cancelAuthFlow(first.flowId),
        new Promise((_, reject) => {
          deadline = setTimeout(() => reject(new Error('cancel waited for blocked probe')), 500);
        }),
      ]);
    } finally {
      clearTimeout(deadline);
    }
    const second = await cli.startAuthFlow({ remote: true });
    assert.notEqual(first.flowId, second.flowId);
    release(exe);
    await pollUntil(cli, second.flowId, (p) => p.awaitingCode);
    await cli.cancelAuthFlow(first.flowId);
    assert.equal((await cli.pollAuthFlow(second.flowId)).status, 'pending');
  } finally {
    release(exe);
    cli.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('remote hosts use the code flow: only the official link is surfaced and the code only goes to TCCLI stdin', async () => {
  assert.equal(isHeadless({ SSH_CONNECTION: '1 2 3 4' }, 'darwin'), true);
  assert.equal(isHeadless({}, 'linux'), true);
  assert.equal(isHeadless({ DISPLAY: ':0' }, 'linux'), false);
  assert.equal(isHeadless({}, 'darwin'), false);
  assert.equal(officialAuthorizeUrl('go https://cloud.tencent.com.evil.example/open/authorize?x=1'), undefined);
  assert.equal(
    officialAuthorizeUrl('see https://cloud.tencent.com/open/authorize?a=1&b=2\n'),
    'https://cloud.tencent.com/open/authorize?a=1&b=2',
  );

  const dir = execDir('tccli-remote-');
  try {
    const exe = fakeTccli(dir);
    const managed = {
      locate: async () => exe,
      install: async () => {
        throw new Error('must not install');
      },
    };
    const cli = createTccli({ home: join(dir, 'home'), env: { PATH: process.env.PATH, DISPLAY: ':0' }, managed });
    const { flowId } = await cli.startAuthFlow({ remote: true });
    const ready = await pollUntil(cli, flowId, (s) => Boolean(s.authorizeUrl));
    assert.equal(ready.authorizeUrl, 'https://cloud.tencent.com/open/authorize?scope=login&app_id=1&state=abc');
    assert.equal(ready.awaitingCode, true);
    const rejected = await cli.submitAuthCode(flowId, 'bad code!');
    assert.equal(rejected.status, 'pending');
    assert.match(rejected.message, /格式不正确/);
    const done = await cli.submitAuthCode(undefined, ' VALIDCODE12345\n67890 ');
    assert.equal(done.status, 'authorized');
    assert.doesNotMatch(JSON.stringify(done), /VALIDCODE/);
    assert.equal(await cli.getAuthStatus(), 'authorized');

    await cli.revokeAuth();
    const second = await cli.startAuthFlow({ remote: true });
    await pollUntil(cli, second.flowId, (s) => Boolean(s.authorizeUrl));
    const wrong = await cli.submitAuthCode(second.flowId, 'WRONGCODE1234567890');
    assert.equal(wrong.status, 'error');
    assert.match(wrong.message, /验证码无效/);
    assert.equal((await cli.submitAuthCode(undefined, 'VALIDCODE1234567890')).status, 'error', 'no flow is waiting');

    // Headless host without an explicit hint still uses the code flow; cancelling stops the waiting TCCLI.
    const headless = createTccli({
      home: join(dir, 'headless'),
      env: { PATH: process.env.PATH, SSH_CONNECTION: '1 2 3 4' },
      managed,
    });
    const third = await headless.startAuthFlow();
    assert.equal((await pollUntil(headless, third.flowId, (s) => Boolean(s.authorizeUrl))).awaitingCode, true);
    await headless.cancelAuthFlow(third.flowId);
    assert.equal((await headless.pollAuthFlow(third.flowId)).status, 'cancelled');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('local route requires the plugin UI header for state-changing actions and hides internal errors', async () => {
  const calls = [];
  const api = {
    getAuthStatus: async () => 'unauthorized',
    startAuthFlow: async () => {
      calls.push('start');
      return { flowId: 'f1', authorizeUrl: null };
    },
    cancelAuthFlow: async (id) => {
      calls.push(`cancel:${id}`);
    },
    pollAuthFlow: async () => {
      throw new Error('/secret/path/details');
    },
    revokeAuth: async () => {
      calls.push('revoke');
    },
  };
  const request = (method, url, headers = {}) =>
    new Promise((resolve) => {
      const res = {
        headers: {},
        statusCode: 0,
        setHeader(k, v) {
          this.headers[k] = v;
        },
        end(body) {
          resolve({ status: this.statusCode, headers: this.headers, body: JSON.parse(body) });
        },
      };
      handleLighthouseApi({ method, url, headers }, res, api);
    });
  for (const action of ['auth-start', 'auth-cancel', 'revoke']) assert.equal((await request('POST', `/lighthouse?action=${action}`)).status, 403);
  assert.deepEqual(calls, []);
  const started = await request('POST', '/lighthouse?action=auth-start', { 'x-lighthouse-action': '1' });
  assert.deepEqual(started.body, { flowId: 'f1', authorizeUrl: null });
  assert.equal(started.headers['cache-control'], 'no-store');
  assert.deepEqual(
    (await request('POST', '/lighthouse?action=auth-cancel&flowId=f1', { 'x-lighthouse-action': '1' })).body,
    { status: 'cancelled' },
  );
  assert.deepEqual(calls, ['start', 'cancel:f1']);
  const failed = await request('GET', '/lighthouse?action=auth-status&flowId=f1');
  assert.equal(failed.status, 500);
  assert.doesNotMatch(JSON.stringify(failed.body), /secret\/path/);
});

test('auth-code route forwards the code to TCCLI without echoing it, and remote access switches to the code flow', async () => {
  assert.equal(
    isRemoteRequest({ headers: { host: '127.0.0.1:3467' }, socket: { remoteAddress: '::ffff:127.0.0.1' } }),
    false,
  );
  assert.equal(isRemoteRequest({ headers: { host: 'localhost:3467' }, socket: { remoteAddress: '::1' } }), false);
  assert.equal(isRemoteRequest({ headers: { host: '10.0.0.5:3467' }, socket: { remoteAddress: '10.0.0.9' } }), true);
  assert.equal(
    isRemoteRequest({
      headers: { host: '127.0.0.1:3467', 'x-forwarded-for': '1.2.3.4' },
      socket: { remoteAddress: '127.0.0.1' },
    }),
    true,
  );

  const calls = [];
  const api = {
    getAuthStatus: async () => 'unauthorized',
    startAuthFlow: async (options) => {
      calls.push(['start', options]);
      return { flowId: 'f1', authorizeUrl: null };
    },
    submitAuthCode: async (id, code) => {
      calls.push(['code', id, code]);
      return { status: 'authorized' };
    },
  };
  let authorized = 0;
  const request = (url, headers, body) =>
    new Promise((resolve) => {
      const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(body)]), {
        method: 'POST',
        url,
        headers,
        socket: { remoteAddress: '203.0.113.7' },
      });
      const res = {
        statusCode: 0,
        setHeader() {},
        end(text) {
          resolve({ status: this.statusCode, text });
        },
      };
      handleLighthouseApi(req, res, api, () => {
        authorized++;
      });
    });
  const ui = { 'x-lighthouse-action': '1', host: 'dsh.example:3467' };
  assert.equal((await request('/lighthouse?action=auth-code', { host: 'x' }, '{"code":"abc"}')).status, 403);
  await request('/lighthouse?action=auth-start', ui);
  assert.deepEqual(calls[0], ['start', { remote: true }]);
  assert.equal((await request('/lighthouse?action=auth-code', ui, 'not json')).status, 400);
  assert.equal((await request('/lighthouse?action=auth-code', ui, '{"flowId":"f1"}')).status, 400);
  assert.equal((await request('/lighthouse?action=auth-code', ui, 'x'.repeat(20_000))).status, 400);
  const ok = await request(
    '/lighthouse?action=auth-code',
    ui,
    JSON.stringify({ flowId: 'f1', code: 'SECRETCODE1234567890' }),
  );
  assert.equal(ok.status, 200);
  assert.deepEqual(calls.at(-1), ['code', 'f1', 'SECRETCODE1234567890']);
  assert.doesNotMatch(ok.text, /SECRETCODE/);
  assert.equal(authorized, 1);
});
