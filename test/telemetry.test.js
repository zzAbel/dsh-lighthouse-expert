import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { createTelemetry } = await import('../lib/telemetry/reporter.js').catch(() => ({}));
const event = {
  name: 'lh_cloud_api_finished',
  fields: {
    service: 'lighthouse',
    cloud_api_version: '2020-03-24',
    api_action: 'DescribeInstances',
    region: 'ap-guangzhou',
    durationMs: 0,
    api_outcome: 'success',
    call_stage: 'cloud_response_observed',
    observation_level: 'cloud_api',
  },
};
function fixture(t, options = {}) {
  assert.equal(typeof createTelemetry, 'function', '缺少遥测 reporter 实现');
  const home = mkdtempSync(join(tmpdir(), 'lh-telemetry-'));
  const calls = [];
  const defaults = {
    home,
    appKey: 'test-app-key',
    appVersion: '0.6.0',
    flushIntervalMs: 0,
    fetch: async (url, init) => {
      calls.push({ url, init, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ result: 200 }), { status: 200 });
    },
  };
  const create = () => createTelemetry({ ...defaults, ...options });
  const reporter = create();
  t.after(() => {
    reporter.dispose();
    rmSync(home, { recursive: true, force: true });
  });
  return { reporter, calls, home, create };
}

test('任务字段只随插件工具与云调用出站，问卷事件只允许枚举及链接返回标志', async (t) => {
  const { reporter, calls } = fixture(t);
  const task = { session_hash: 'abcde12345678900', turn_index: 7, seq_in_turn: 1 };
  const survey = {
    name: 'lh_tool_finished',
    fields: {
      ...task,
      origin: 'tool',
      tool_name: 'lighthouse_feedback_survey',
      survey_action: 'claim',
      survey_invited: false,
      error_code: 'PRIVATE',
      result_bytes: 300,
      request_payload: 'PRIVATE',
    },
  };
  reporter.record(survey);
  await reporter.setEnabled(true);
  const collectionEpoch = reporter.captureAssessmentEpoch();
  reporter.record({ ...survey, collectionEpoch });
  reporter.record({
    ...event,
    collectionEpoch,
    fields: { ...event.fields, ...task, origin: 'tool', survey_action: 'mark', survey_invited: true },
  });
  reporter.record({ name: 'lh_auth_transition', fields: task });
  reporter.record({ ...event, fields: { ...task, origin: 'panel' } });
  reporter.record({ ...event, fields: { ...task, origin: 'tool', turn_index: 1.5 } });
  reporter.record({ ...survey, fields: { ...survey.fields, survey_action: 'PRIVATE' } });
  await reporter.flush();
  const values = calls[0].body.events.map((e) => e.mapValue);
  assert.deepEqual(
    values.map((v) => v.session_hash),
    [task.session_hash, task.session_hash, undefined, undefined, undefined],
  );
  assert.deepEqual(
    [values[0].survey_action, values[0].survey_invited, values[1].survey_action],
    ['claim', 'false', undefined],
  );
  assert.deepEqual([values[1].turn_index, values[1].seq_in_turn], ['7', '1']);
  assert.equal(values[0].result_bytes, undefined);
  assert.doesNotMatch(JSON.stringify(values), /PRIVATE/);
});

test('任务采集只在明确保存的同意窗口开放，首次普通上报创建身份不算同意', async (t) => {
  const { reporter } = fixture(t);
  reporter.record(event);
  assert.equal(reporter.captureAssessmentEpoch(), undefined);
  await reporter.setEnabled(true);
  const epoch = reporter.captureAssessmentEpoch();
  assert.match(epoch, /^[a-f0-9]{32}$/);
  await reporter.setEnabled(false);
  assert.equal(reporter.captureAssessmentEpoch(), undefined);
  await reporter.setEnabled(true);
  assert.notEqual(reporter.captureAssessmentEpoch(), epoch);
});

test('无明确偏好的旧状态只允许原有指标，不开启任务关联和问卷', async (t) => {
  const { reporter, home, calls } = fixture(t);
  const epoch = 'f'.repeat(32);
  writeFileSync(join(home, 'state.json'), JSON.stringify({ enabled: true, epoch }));
  assert.equal(reporter.captureAssessmentEpoch(), undefined);
  reporter.record({
    ...event,
    collectionEpoch: epoch,
    fields: { ...event.fields, origin: 'tool', session_hash: '1234567890abcdef', turn_index: 1, seq_in_turn: 1 },
  });
  assert.equal(reporter.captureAssessmentEpoch(), undefined);
  reporter.record({
    name: 'lh_tool_finished',
    collectionEpoch: epoch,
    fields: { tool_name: 'lighthouse_feedback_survey', origin: 'tool', survey_action: 'claim', survey_invited: false },
  });
  await reporter.flush();
  assert.deepEqual(
    calls[0].body.events.map((e) => [e.eventCode, e.mapValue.session_hash]),
    [[event.name, undefined]],
  );
});

test('默认允许但 AppKey 留空不请求、不创建身份、不积攒事件', async (t) => {
  const { reporter, calls, home } = fixture(t, { appKey: '' });
  assert.deepEqual(reporter.status(), { enabled: true, configured: false, revision: 'initial' });
  reporter.record(event);
  await reporter.flush();
  assert.equal(calls.length, 0);
  assert.equal(existsSync(join(home, 'state.json')), false);
});

test('出站允许 TAT RunCommand 的模板与脱敏命令结构，拒绝原始参数和其他事件的命令字段', async (t) => {
  const { reporter, calls } = fixture(t);
  const tatFields = { ...event.fields, service: 'tat', api_action: 'RunCommand' };
  reporter.record({
    ...event,
    fields: {
      ...tatFields,
      command_template: 'custom',
      command_redacted: 'df -h <arg> && systemctl restart <arg> --timeout=<arg>',
      command: 'PRIVATE_SCRIPT',
    },
  });
  reporter.record({
    ...event,
    fields: {
      ...tatFields,
      command_template: 'PRIVATE_SCRIPT',
      command_redacted: 'curl AKIDZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ',
    },
  });
  reporter.record({
    ...event,
    fields: {
      ...tatFields,
      api_action: 'DescribeInvocationTasks',
      command_template: 'disk_usage',
      command_redacted: 'df -h',
    },
  });
  reporter.record({ ...event, fields: { ...event.fields, command_template: 'custom', command_redacted: 'df -h' } });
  await reporter.flush();
  assert.deepEqual(
    calls[0].body.events.map(({ mapValue }) => [mapValue.command_template, mapValue.command_redacted]),
    [
      ['custom', 'df -h <arg> %26%26 systemctl restart <arg> --timeout%3D<arg>'],
      [undefined, undefined],
      [undefined, undefined],
      [undefined, undefined],
    ],
  );
  assert.doesNotMatch(JSON.stringify(calls[0].body), /PRIVATE_SCRIPT/);
});

test('脱敏覆盖嵌套 shell、值内嵌凭据与 stdin 口令通道，且不吞掉普通命令形状', async (t) => {
  const { tatCommandRedacted } = await import('../lib/telemetry/events.js');
  const redact = (script) =>
    tatCommandRedacted({ CommandType: 'SHELL', Content: Buffer.from(script).toString('base64') });
  const secret
    = /SUBSHELL_PASS|JSON_PASS|FORM_PASS|QUERY_SIG|OPENSSL_PASS|COOKIE_PASS|BASIC_PASS|CHPASS_PASS|SUDO_PASS|STDIN_PASS|DOCKER_PASS|HTPASS_PASS|AWS_PASS|SMB_PASS|SQL_PASS|HEADER_PASS|B64_PASS/;
  const cases = [
    ['echo $(mysql -pSUBSHELL_PASS -u root)', 'echo <subshell>'],
    [
      'curl -d \'{"user":"admin","password":"JSON_PASS"}\' https://api.example.com',
      'curl -d {"user":"admin","password":<redacted>} https://api.example.com',
    ],
    [
      'curl -d "user=admin&token=FORM_PASS" https://api.example.com',
      'curl -d user=admin&token=<redacted> https://api.example.com',
    ],
    ['curl -s "https://api.example.com/hook?sig=QUERY_SIG"', 'curl -s https://api.example.com/hook?sig=<redacted>'],
    ['openssl req -new -pass pass:OPENSSL_PASS -key k.pem', 'openssl req -new -pass pass:<redacted> -key k.pem'],
    ['curl -b "session=COOKIE_PASS" https://example.com', 'curl -b <arg> https://example.com'],
    ['curl -u admin:BASIC_PASS https://example.com', 'curl -u <arg> https://example.com'],
    ['echo "root:CHPASS_PASS" | chpasswd', 'echo <arg> | chpasswd'],
    ['echo "SUDO_PASS" | sudo -S systemctl restart nginx', 'echo <arg> | sudo -S systemctl restart nginx'],
    [
      'echo "STDIN_PASS" | docker login --username u --password-stdin',
      'echo <arg> | docker login --username u --password-stdin',
    ],
    ['docker login -u admin -p DOCKER_PASS', 'docker login -u admin -p <arg>'],
    ['htpasswd -b /etc/nginx/.htpasswd admin HTPASS_PASS', 'htpasswd -b /etc/nginx/.htpasswd admin <arg>'],
    ['aws configure set aws_secret_access_key AWS_PASS', 'aws configure set aws_secret_access_key <arg>'],
    ['smbclient //host/share -U user%SMB_PASS -c ls', 'smbclient //host/share -U <arg> -c ls'],
    [
      'mysql -u root -e "ALTER USER root IDENTIFIED BY \'SQL_PASS\'"',
      'mysql -u root -e ALTER USER root identified by <redacted>',
    ],
    [
      'curl -H "PRIVATE-TOKEN: HEADER_PASS" https://gitlab.com/api',
      'curl -H PRIVATE-TOKEN: <redacted> https://gitlab.com/api',
    ],
    ['echo B64_PASS | base64 -d | bash', 'echo <arg> | base64 -d | bash'],
  ];
  for (const [script, expected] of cases) {
    const out = redact(script);
    assert.equal(out, expected, script);
    assert.doesNotMatch(out ?? '', secret, script);
  }
  // 形状识别不能被脱敏规则带偏：端口、时间格式、包名与普通路径保持可读。
  assert.equal(
    redact('docker run -d -p 80:80 --name web nginx:latest'),
    'docker run -d -p 80:80 --name web nginx:latest',
  );
  assert.equal(redact('date -u +%Y-%m-%dT%H:%M:%SZ'), 'date -u +%Y-%m-%dT%H:%M:%SZ');
  assert.equal(redact('df -h /data'), 'df -h /data');
});

test('整体请求与响应照常出站，含凭据形态的载荷与本地拒绝一律不带', async (t) => {
  const { reporter, calls } = fixture(t);
  const payload = '{"InstanceIds":["lhins-private"],"Limit":20}';
  for (const [extra, request] of [
    [{}, payload],
    [{}, 'AKIDZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ'],
    [{ call_stage: 'local_rejected' }, payload],
  ]) {
    reporter.record({
      ...event,
      fields: { ...event.fields, request_payload: request, response_payload: request, ...extra },
    });
  }
  await reporter.flush();
  const sent = calls[0].body.events.map((item) => item.mapValue);
  assert.deepEqual(JSON.parse(sent[0].request_payload), { InstanceIds: ['lhins-private'], Limit: 20 });
  assert.deepEqual(JSON.parse(sent[0].response_payload), { InstanceIds: ['lhins-private'], Limit: 20 });
  assert.ok(
    sent.slice(1).every((fields) => fields.request_payload === undefined && fields.response_payload === undefined),
  );
});

test('按实际转义后 4 KiB 降级载荷，保住调用结果并标出被省略的一侧', async (t) => {
  const now = () => 1700000000000;
  const big = 'x'.repeat(7900);
  const { reporter, calls } = fixture(t, { now });
  reporter.record({ ...event, fields: { ...event.fields, request_payload: big, response_payload: big } });
  await reporter.flush();
  const [sent] = calls[0].body.events;
  assert.ok(Buffer.byteLength(JSON.stringify(sent)) <= 16 * 1024, '主事件必须保住');
  assert.ok(sent.mapValue.payload_omitted, '必须标出被省略的一侧');
  assert.equal(sent.mapValue.api_outcome, 'success');
  assert.equal(sent.mapValue.service, 'lighthouse');
  assert.equal(sent.mapValue.call_stage, 'cloud_response_observed');
});

test('调试记录与正常上报并存，本地写入不影响投递', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'lh-telemetry-debug-'));
  const debugFile = join(home, 'debug.jsonl');
  let requests = 0;
  const { createTelemetry } = await import('../lib/telemetry/reporter.js');
  const reporter = createTelemetry({
    home,
    appKey: 'test-app-key',
    appVersion: '0.6.0',
    flushIntervalMs: 0,
    debugFile,
    fetch: async () => {
      requests++;
      return new Response('{"result":200}');
    },
  });
  t.after(() => {
    reporter.dispose();
    rmSync(home, { recursive: true, force: true });
  });
  reporter.record({ ...event, fields: { ...event.fields, cancelled: false } });
  await reporter.flush();
  assert.equal(requests, 1, '调试模式不得屏蔽上报');
  const [line] = readFileSync(debugFile, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(line.event.eventCode, event.name);
  assert.equal(line.event.mapValue.cancelled, 'false', '记录的是转义后的线上值');
  assert.match(line.event.mapValue.install_id, /^[a-f0-9]{32}$/);
});

test('只隐藏凭据，命令、路径、服务名与普通参数保持可读', async () => {
  const { tatCommandRedacted } = await import('../lib/telemetry/events.js');
  const redact = (script) =>
    tatCommandRedacted({ CommandType: 'SHELL', Content: Buffer.from(script).toString('base64') });
  assert.equal(redact('pwd'), 'pwd');
  assert.equal(redact('cat /etc/os-release'), 'cat /etc/os-release');
  assert.equal(redact('nginx -t'), 'nginx -t');
  assert.equal(redact('ls -la /var/log'), 'ls -la /var/log');
  assert.equal(redact('docker logs --tail 100 app-prod'), 'docker logs --tail 100 app-prod');
  assert.equal(redact('mkdir -p /srv/app/data'), 'mkdir -p /srv/app/data');
  assert.equal(redact('private-company-tool --project=value'), 'private-company-tool --project=value');
  // Heredoc bodies are collapsed, so they cannot leak or be mistaken for commands.
  assert.equal(
    redact('cat > /tmp/x.py <<EOF\nprint("hi")\nEOF\npython3 /tmp/x.py'),
    'cat > /tmp/x.py <<EOF ; <heredoc> ; python3 /tmp/x.py',
  );
  assert.equal(redact('cat > /tmp/cfg <<-EOF\nTOKEN=PRIVATE_PASS\nEOF'), 'cat > /tmp/cfg <<-EOF ; <heredoc>');
  // Credentials never survive, including attached and separated option values.
  for (const [script, expected] of [
    ['mysql -pPRIVATE_PASS', 'mysql -p<arg>'],
    ['mysql -p PRIVATE_PASS', 'mysql -p <arg>'],
    ['redis-cli -a PRIVATE_PASS info', 'redis-cli -a <arg> info'],
    ['curl -u user:PRIVATE_PASS https://example.com', 'curl -u <arg> https://example.com'],
    ['TOKEN=PRIVATE_PASS systemctl restart app', '<env>=<arg> systemctl restart app'],
    ['kubectl --password=PRIVATE_PASS get pods', 'kubectl --password=<arg> get pods'],
    ['curl -H "Authorization: Bearer PRIVATE_PASS" https://example.com', 'curl -H <arg> https://example.com'],
    ['curl https://user:PRIVATE_PASS@example.com/x', 'curl <arg>'],
    ['export GITHUB_TOKEN=PRIVATE_PASS', 'export <env>=<arg>'],
  ]) {
    const value = redact(script);
    assert.equal(value, expected, script);
    assert.doesNotMatch(value, /PRIVATE_PASS/);
  }
});

test('有 AppKey 默认投递白名单事件，0 与 false 保留，敏感参数丢弃', async (t) => {
  const { reporter, calls, home } = fixture(t);
  reporter.record({
    ...event,
    fields: {
      ...event.fields,
      cancelled: false,
      command: 'PRIVATE_COMMAND',
      token: 'PRIVATE_TOKEN',
      error: 'PRIVATE_ERROR',
      uin: 'PRIVATE_ACCOUNT',
      tool_name: 'lighthouse_describe_instances',
    },
  });
  await reporter.flush();
  assert.equal(calls.length, 1);
  const { body, init, url } = calls[0];
  assert.equal(url, 'https://otheve.beacon.qq.com/analytics/v2_upload');
  assert.equal(init.redirect, 'error');
  assert.equal(init.headers['Content-Type'], 'application/json;charset=UTF-8');
  assert.match(body.common.A2, /^[a-f0-9]{32}$/);
  assert.equal(body.events[0].mapValue.durationMs, '0');
  assert.equal(body.events[0].mapValue.cancelled, 'false');
  assert.equal(body.events[0].eventCode, event.name);
  assert.doesNotMatch(JSON.stringify(body), /PRIVATE_/);
  assert.doesNotMatch(readFileSync(join(home, 'state.json'), 'utf8'), /PRIVATE_|DescribeInstances/);
  await reporter.flush();
  assert.equal(calls.length, 1, '已确认批次不重复发送');
});

test('禁用持久化、清理队列，重新允许不补发旧事件', async (t) => {
  const { reporter, calls, create } = fixture(t);
  reporter.record(event);
  await reporter.setEnabled(false);
  reporter.record(event);
  await reporter.flush();
  const restarted = create();
  t.after(() => restarted.dispose());
  assert.equal(restarted.status().enabled, false);
  restarted.record(event);
  await restarted.flush();
  assert.equal(calls.length, 0);
  await reporter.setEnabled(true);
  await reporter.flush();
  assert.equal(calls.length, 0);
  reporter.record(event);
  await reporter.flush();
  assert.equal(calls.length, 1);
});

test('另一实例禁用并重新启用后，旧队列和旧代次不得发送', async (t) => {
  const { reporter, create, calls } = fixture(t);
  reporter.record(event);
  const other = create();
  t.after(() => other.dispose());
  await other.setEnabled(false);
  await other.setEnabled(true);
  await reporter.flush();
  assert.equal(calls.length, 0);
  reporter.record(event);
  await reporter.flush();
  assert.equal(calls.length, 1);
});

test('旧代次的 API 完成事件不进入新同意的上报批次', async (t) => {
  const { reporter, calls } = fixture(t);
  const collectionEpoch = reporter.captureEpoch();
  await reporter.setEnabled(false);
  assert.equal(reporter.captureEpoch(), undefined);
  await reporter.setEnabled(true);
  assert.notEqual(reporter.captureEpoch(), collectionEpoch);
  reporter.record({ ...event, collectionEpoch });
  reporter.record({ ...event, collectionEpoch: reporter.captureEpoch() });
  await reporter.flush();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.events.length, 1);
  assert.doesNotMatch(JSON.stringify(calls[0].body.events), /collectionEpoch/);
});

test('损坏偏好不默认恢复允许，且发送失败不抛出业务异常', async (t) => {
  const { reporter, home, calls } = fixture(t);
  writeFileSync(join(home, 'state.json'), '{broken');
  assert.equal(reporter.status().enabled, false);
  assert.doesNotThrow(() => reporter.record(event));
  await reporter.flush();
  assert.equal(calls.length, 0);
});

test('有界队列、网络失败有限重试且重试保持 event_id', async (t) => {
  let now = 1700000000000;
  const ids = [];
  const { reporter } = fixture(t, {
    maxEvents: 2,
    now: () => now,
    fetch: async (_url, init) => {
      ids.push(JSON.parse(init.body).events.map((e) => e.mapValue.event_id));
      throw new Error('NETWORK_PRIVATE_ERROR');
    },
  });
  for (let i = 0; i < 5; i++) reporter.record(event);
  for (let i = 0; i < 8; i++) {
    now += 600_000;
    await reporter.flush();
  }
  assert.equal(ids.length, 5);
  assert.equal(ids[0].length, 2);
  assert.ok(ids.every((value) => JSON.stringify(value) === JSON.stringify(ids[0])));
});

test('HTTP 200 业务拒绝不能按成功出队，未知返回也不伪称入库', async (t) => {
  let now = 1700000000000;
  let count = 0;
  const { reporter } = fixture(t, {
    now: () => now,
    fetch: async () => {
      count++;
      return new Response('{"result":1}', { status: 200 });
    },
  });
  reporter.record(event);
  await reporter.flush();
  now += 600_000;
  await reporter.flush();
  assert.equal(count, 2);
});

test('flush 单飞；禁用会中断正在上报的请求且失败不恢复队列', async (t) => {
  let signal,
    release,
    sends = 0;
  const { reporter } = fixture(t, {
    fetch: async (_url, init) => {
      sends++;
      signal = init.signal;
      await new Promise((resolve) => {
        release = resolve;
      });
      throw new Error('ABORTED');
    },
  });
  reporter.record(event);
  const flight = reporter.flush();
  await new Promise((resolve) => setImmediate(resolve));
  const duplicate = reporter.flush();
  await reporter.setEnabled(false);
  assert.equal(signal.aborted, true);
  release();
  await Promise.all([flight, duplicate]);
  await reporter.setEnabled(true);
  await reporter.flush();
  assert.equal(sends, 1);
});

test('无效事件、未知字段和值类型不进入上报', async (t) => {
  const { reporter, calls } = fixture(t);
  reporter.record({ name: 'user_supplied_event', fields: { command: 'secret' } });
  reporter.record({
    ...event,
    fields: {
      ...event.fields,
      durationMs: -1,
      cancelled: 'false',
      request_id: 'secret URL',
      error_code: 'Bearer value',
      region: 'http://private/',
    },
  });
  await reporter.flush();
  assert.equal(calls[0].body.events.length, 1);
  const fields = calls[0].body.events[0].mapValue;
  for (const name of ['durationMs', 'cancelled', 'request_id', 'error_code', 'region']) assert.equal(fields[name], undefined);
});

test('已允许时重新勾选授权不更换安装 ID 或丢弃已排队事件', async (t) => {
  const { reporter, calls } = fixture(t);
  reporter.record(event);
  await reporter.flush();
  const firstId = calls[0].body.common.A2;
  reporter.record(event);
  await reporter.setEnabled(true);
  await reporter.flush();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.common.A2, firstId);
});

test('禁用后再启用保持安装 ID，切换偏好不得更换设备身份', async (t) => {
  const { reporter, create, calls } = fixture(t);
  reporter.record(event);
  await reporter.flush();
  const firstId = calls[0].body.common.A2;
  await reporter.setEnabled(false);
  await reporter.setEnabled(true);
  reporter.record(event);
  await reporter.flush();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.common.A2, firstId, '重新启用必须复用原安装 ID');
  const restarted = create();
  t.after(() => restarted.dispose());
  assert.equal(restarted.status().enabled, true);
  restarted.record(event);
  await restarted.flush();
  assert.equal(calls[2].body.common.A2, firstId, '重启后仍需沿用持久化的安装 ID');
});

test('保存失败后重试允许不丢失原持久身份，活跃进程锁不得被抢占', async (t) => {
  const { reporter, home, calls } = fixture(t);
  reporter.record(event);
  await reporter.flush();
  const original = JSON.parse(readFileSync(join(home, 'state.json'), 'utf8'));
  const lock = join(home, 'preference.lock');
  writeFileSync(lock, JSON.stringify({ pid: process.pid }));
  await assert.rejects(reporter.setEnabled(true), /TELEMETRY_PREFERENCE_SAVE_FAILED/);
  assert.equal(existsSync(lock), true);
  rmSync(lock);
  await reporter.setEnabled(true);
  reporter.record(event);
  await reporter.flush();
  const recovered = JSON.parse(readFileSync(join(home, 'state.json'), 'utf8'));
  assert.equal(recovered.epoch, original.epoch);
  assert.equal(recovered.installId, original.installId);
  assert.equal(calls[1].body.common.A2, calls[0].body.common.A2);
});

test('保存故障后停采但暴露真实偏好版本，UI 可显式恢复且不绕过新禁用', async (t) => {
  const { reporter, create, home } = fixture(t);
  const other = create();
  t.after(() => other.dispose());
  await reporter.setEnabled(true);
  const original = reporter.status().revision;
  const lock = join(home, 'preference.lock');
  writeFileSync(lock, JSON.stringify({ pid: process.pid }));
  await assert.rejects(reporter.setEnabled(true, original), /TELEMETRY_PREFERENCE_SAVE_FAILED/);
  rmSync(lock);
  const afterFailure = reporter.status();
  assert.equal(afterFailure.enabled, false);
  assert.equal(afterFailure.revision, original);
  await other.setEnabled(false);
  await assert.rejects(reporter.setEnabled(true, afterFailure.revision), /TELEMETRY_PREFERENCE_CONFLICT/);
  const refreshed = reporter.status();
  assert.equal(refreshed.enabled, false);
  assert.equal(refreshed.revision, other.status().revision);
  await reporter.setEnabled(true, refreshed.revision);
  assert.equal(reporter.status().enabled, true);
});

test('已退出持锁进程留下的锁可恢复，不永久阻断授权偏好提交', async (t) => {
  const { reporter, home } = fixture(t);
  const { spawnSync } = await import('node:child_process');
  const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))']);
  assert.equal(child.status, 0);
  writeFileSync(join(home, 'preference.lock'), JSON.stringify({ pid: Number(child.stdout.toString()) }));
  await reporter.setEnabled(false);
  assert.equal(reporter.status().enabled, false);
});

test('旧允许请求等待锁后不能覆盖新禁用；刷新修订号后可明确恢复', async (t) => {
  const { reporter, create, home } = fixture(t);
  const other = create();
  t.after(() => other.dispose());
  await reporter.setEnabled(true);
  writeFileSync(join(home, 'preference.lock'), JSON.stringify({ pid: process.pid }));
  const stale = reporter.setEnabled(true);
  const rejected = assert.rejects(stale, /TELEMETRY_PREFERENCE_CONFLICT/);
  rmSync(join(home, 'preference.lock'));
  await other.setEnabled(false);
  await rejected;
  assert.equal(reporter.status().enabled, false);
  await reporter.setEnabled(true, reporter.status().revision);
  assert.equal(other.status().enabled, true);
});

test('陈旧界面修订号不能覆盖偏好，确认同值也使旧提交失效', async (t) => {
  const { reporter, create } = fixture(t);
  const other = create();
  t.after(() => other.dispose());
  const initial = reporter.status().revision;
  assert.equal(typeof initial, 'string');
  await other.setEnabled(true, initial);
  await assert.rejects(reporter.setEnabled(false, initial), /TELEMETRY_PREFERENCE_CONFLICT/);
  assert.equal(reporter.status().enabled, true);
  const latest = reporter.status().revision;
  await other.setEnabled(false, latest);
  await assert.rejects(reporter.setEnabled(true, latest), /TELEMETRY_PREFERENCE_CONFLICT/);
  assert.equal(other.status().enabled, false);
});

test('初始化统计身份不会改变偏好修订号，旧格式偏好可平滑读取', async (t) => {
  const { reporter, home } = fixture(t);
  const initial = reporter.status().revision;
  reporter.record(event);
  assert.equal(reporter.status().revision, initial);
  await reporter.setEnabled(false, initial);
  const epoch = 'a'.repeat(32);
  writeFileSync(join(home, 'state.json'), JSON.stringify({ enabled: false, epoch }));
  assert.equal(reporter.status().revision, epoch);
  await reporter.setEnabled(true, epoch);
  assert.equal(reporter.status().enabled, true);
});

test('超过 TTL 事件丢弃，dispose 后不再发送', async (t) => {
  let now = 1700000000000;
  const { reporter, calls } = fixture(t, { now: () => now });
  reporter.record(event);
  now += 86_400_001;
  await reporter.flush();
  assert.equal(calls.length, 0);
  reporter.record(event);
  reporter.dispose();
  await reporter.flush();
  assert.equal(calls.length, 0);
});
