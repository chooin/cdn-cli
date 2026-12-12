const { suite } = require('uvu');
const test = suite('cli');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const bin = path.resolve(__dirname, '../bin/cdn');
const site = path.join(__dirname, 'fixtures/site');
const rule = {
  from: 'dist',
  to: '.',
  ignore: ['**/*.abc.js'],
  noCache: ['**/*.html'],
  lastUpload: ['**/*.html'],
};

test.after.each(({ cwd }) => fs.rmSync(cwd, { recursive: true }));

function project(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cdn-cli-'));
  t.cwd = cwd;
  fs.cpSync(site, path.join(cwd, 'dist'), { recursive: true });
  const config = path.join(cwd, 'cdn.config.js');
  function configure(options = {}) {
    const value = {
      rules: [rule],
      environments: {
        demo: { type: 'aliyun', domain: 'https://example.test/' },
      },
      ...options,
    };
    fs.writeFileSync(config, 'module.exports = ' + JSON.stringify(value));
  }
  function run(...args) {
    const result = spawnSync(process.execPath, [bin, ...args], {
      cwd,
      encoding: 'utf8',
      timeout: 10000,
      env: {
        ...process.env,
        FORCE_COLOR: '0',
        domain: '',
        bucket: '',
        region: '',
        accessKeyId: '',
        accessKeySecret: '',
        secretAccessKey: '',
      },
    });
    assert.ifError(result.error);
    return result;
  }
  return { cwd, config, configure, run };
}

test('only init creates the config and never overwrites it', (t) => {
  const { config, run } = project(t);
  assert.equal(run('--help').stdout.includes('init'), true);
  assert.notEqual(run('deplloy', 'demo').status, 0);
  assert.equal(fs.existsSync(config), false);
  assert.equal(run('init').status, 0);
  assert.ok(require(config).rules.length > 0);
  for (const name of ['production', 'testing']) {
    const preview = run('deploy', name, '--dry-run');
    assert.equal(preview.status, 0, preview.stderr);
    assert.match(preview.stdout, /index\.html.*no-cache/);
  }
  fs.writeFileSync(config, 'custom');
  const again = run('init');
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /已存在/);
  assert.equal(fs.readFileSync(config, 'utf8'), 'custom');
});

test('invalid deployments fail with actionable errors on stderr', (t) => {
  const { configure, run } = project(t);
  function check(message, ...options) {
    const result = run('deploy', 'demo', ...options);
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, message);
  }
  check(/cdn\.config\.js/);
  configure({ environments: {} });
  check(/demo/);
  configure({ environments: { demo: { type: 'unknown' } } });
  check(/demo\.type.*aliyun.*s3/);
  configure({ environments: { demo: { type: 'aliyun' } } });
  check(/bucket/);
  configure({ rules: [{ from: 'dist' }] });
  check(/to/, '--dry-run');
  configure({ rules: [{ from: 'missing', to: '.' }] });
  check(/missing/, '--dry-run');
  configure({ concurrency: 0 });
  check(/concurrency/, '--dry-run');
  assert.equal(
    run('deploy', 'demo', '--dry-run', '--concurrency', '2').status,
    0,
  );
  assert.notEqual(
    run('deploy', 'demo', '--dry-run', '--concurrency', '1.5').status,
    0,
  );
  configure({ retry: -1 });
  check(/retry/, '--dry-run');
  assert.equal(run('deploy', 'demo', '--dry-run', '--retry', '0').status, 0);
  configure({ retry: '2' });
  check(/retry/, '--dry-run');
  configure();
  check(/retry/, '--dry-run', '--retry', '1.5');
  check(/retry/, '--dry-run', '--retry', '-1');
  check(/retry/, '--dry-run', '--retry', '');
  check(/retry/, '--dry-run', '--retry', '  ');
});

test('dry-run preserves subdirectories, ignore, noCache and lastUpload', (t) => {
  const { configure, run } = project(t);
  configure();
  const { status, stdout, stderr } = run('deploy', 'demo', '--dry-run');
  assert.equal(status, 0, stderr);
  const files = stdout.split('\n').filter((line) => line.includes('https://'));
  assert.equal(files.length, 3);
  assert.match(stdout, /https:\/\/example\.test\/abc\/test\.web\.js/);
  assert.match(stdout, /https:\/\/example\.test\/test\.js/);
  assert.doesNotMatch(stdout, /test\.abc\.js/);
  assert.match(
    files[files.length - 1],
    /https:\/\/example\.test\/index\.html.*no-cache/,
  );
});

test('dry-run previews a cloud environment without credentials or uploads', (t) => {
  const { configure, run } = project(t);
  configure({
    environments: {
      demo: {
        type: 's3',
        domain: 'https://example.test',
        endpoint: 'https://example.test:9000/storage',
      },
      untouched: { type: 'qiniu', secretKey: 'unused' },
    },
    rules: [{ from: 'dist/**/*', to: '/static/', noCache: ['**/*.html'] }],
  });
  const { status, stdout, stderr } = run('deploy', 'demo', '--dry-run');
  assert.equal(status, 0, stderr);
  assert.match(stdout, /预览/);
  assert.match(stdout, /index\.html.*no-cache/);
  assert.match(stdout, /https:\/\/example\.test\/static\/abc\/test\.web\.js/);
  assert.doesNotMatch(stdout, /成功/);
});

test('legacy providers point to S3 and debug points to dry-run', (t) => {
  const { configure, run } = project(t);
  for (const [type, hint] of [
    ['qiniu', /S3 空间名.*region.*endpoint.*默认允许覆盖/],
    ['tencent', /COS.*S3.*endpoint/],
  ]) {
    configure({ environments: { demo: { type } } });
    const result = run('deploy', 'demo', '--dry-run');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /s3/);
    assert.match(result.stderr, hint);
  }
  configure({ environments: { demo: { type: 'debug' } } });
  const result = run('deploy', 'demo', '--dry-run');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /--dry-run/);
});

test('legacy credential fields report replacements without exposing values', (t) => {
  const { configure, run } = project(t);
  for (const [old, replacement] of Object.entries({
    accessKeySecret: 'secretAccessKey',
    secretKey: 'secretAccessKey',
    accessKey: 'accessKeyId',
    secretId: 'accessKeyId',
  })) {
    configure({
      environments: { demo: { type: 'aliyun', [old]: 'keep-this-private' } },
    });
    const result = run('deploy', 'demo', '--dry-run');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, new RegExp(`\\b${old}\\b`));
    if (replacement === 'secretAccessKey') {
      assert.match(result.stderr, /secretAccessKey/);
    } else {
      assert.match(result.stderr, /accessKeyId/);
    }
    assert.doesNotMatch(result.stdout + result.stderr, /keep-this-private/);
  }
});

test('dry-run rejects malformed endpoints without exposing their contents', (t) => {
  const { configure, run } = project(t);
  for (const endpoint of [
    'ftp://example.test',
    '/relative',
    'http://',
    'http:///path',
    'https://user:keep-this-private@example.test',
    'https://@example.test',
    'https://example.test?password=keep-this-private',
    'https://example.test?',
    'https://example.test#fragment',
    '',
  ]) {
    configure({ environments: { demo: { type: 's3', endpoint } } });
    const result = run('deploy', 'demo', '--dry-run');
    assert.notEqual(result.status, 0, endpoint);
    assert.match(result.stderr, /endpoint/);
    assert.doesNotMatch(result.stdout + result.stderr, /keep-this-private/);
  }
});

test('OSS preview validates the service address without leaking its contents', (t) => {
  const { configure, run } = project(t);
  for (const options of [
    { endpoint: 'http://oss-cn-shanghai.aliyuncs.com' },
    { endpoint: 'https://my-site.oss-cn-shanghai.aliyuncs.com' },
    { endpoint: 'https://oss-cn-shanghai.aliyuncs.com/assets' },
    { endpoint: 'https://user:keep-this-private@example.org' },
    {
      endpoint: 'https://oss-cn-shanghai.aliyuncs.com?token=keep-this-private',
    },
    {
      endpoint: 'https://oss-cn-shanghai.aliyuncs.com',
      region: 'oss-cn-beijing',
    },
  ]) {
    configure({ environments: { demo: { type: 'aliyun', ...options } } });
    const result = run('deploy', 'demo', '--dry-run');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /endpoint/);
    assert.doesNotMatch(result.stdout + result.stderr, /keep-this-private/);
  }
});

test('dry-run checks option types and rejects S3 options for OSS', (t) => {
  const { configure, run } = project(t);
  for (const [type, options] of [
    ['s3', { forcePathStyle: 'true', overwrite: 'false', requestTimeoutMs: 0 }],
    [
      'aliyun',
      {
        forcePathStyle: false,
        overwrite: true,
        requestTimeoutMs: -1,
      },
    ],
  ]) {
    for (const [field, value] of Object.entries(options)) {
      configure({ environments: { demo: { type, [field]: value } } });
      const result = run('deploy', 'demo', '--dry-run');
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, new RegExp(field));
    }
  }
});

test('explicit paths containing glob characters match literal files', (t) => {
  const { cwd, configure, run } = project(t);
  fs.mkdirSync(path.join(cwd, 'dist/[blog]'));
  fs.writeFileSync(path.join(cwd, 'dist/[blog]/[id].html'), '');
  configure({
    rules: [
      { from: 'dist/[blog]/[id].html', to: 'single' },
      { from: 'dist/[blog]', to: 'nested', noCache: ['dist/[blog]'] },
      { from: 'dist', to: 'other', ignore: ['dist/[blog]'] },
    ],
  });
  const { status, stdout, stderr } = run('deploy', 'demo', '--dry-run');
  assert.equal(status, 0, stderr);
  assert.ok(stdout.includes('/single/[id].html'));
  assert.match(stdout, /\/nested\/\[id\]\.html.*no-cache/);
  assert.ok(!stdout.includes('/other/[blog]'));
});

test('repeated deploys keep config intact, respect environment overrides and load SDKs lazily', async (t) => {
  const { configure, config, cwd } = project(t);
  configure({
    environments: {
      test: { type: 's3' },
      incomplete: { type: 'aliyun' },
      production: {
        type: 'aliyun',
        region: 'oss-cn-hangzhou',
        bucket: '',
        accessKeyId: 'test-id',
        secretAccessKey: 'test-secret',
      },
    },
  });
  const oldCwd = process.cwd();
  const env = process.env;
  process.env = {
    ...env,
    bucket: 'demo-bucket',
    region: 'oss-cn-beijing',
    accessKeyId: 'env-id',
    accessKeySecret: 'legacy-env-key',
    secretAccessKey: '',
  };
  const log = console.log;
  let restore;
  process.chdir(cwd);
  try {
    const { deploy } = require('../lib');
    const { loadConfig } = require('../lib/config');
    const original = JSON.stringify(require(config));
    console.log = () => {};
    const defaults = await loadConfig('production');
    assert.equal(defaults.concurrency, 10);
    assert.equal(defaults.retry, 2);
    assert.deepEqual(defaults.storage, {
      type: 'aliyun',
      bucket: 'demo-bucket',
      region: 'oss-cn-hangzhou',
      accessKeyId: 'test-id',
      secretAccessKey: 'test-secret',
    });
    assert.equal(
      (await loadConfig('test', { dryRun: true, concurrency: 4 })).concurrency,
      4,
    );
    await deploy('test', { dryRun: true });
    await deploy('production', { dryRun: true });
    const loaded = (sdk) => Boolean(require.cache[require.resolve(sdk)]);
    assert.ok(!loaded('ali-oss') && !loaded('@aws-sdk/client-s3'));
    await assert.rejects(deploy('incomplete'), (error) => {
      assert.match(error.message, /accessKeySecret.*secretAccessKey/);
      assert.doesNotMatch(error.message, /legacy-env-key/);
      return true;
    });

    const Oss = require('ali-oss');
    const clients = new Set();
    const keys = [];
    const originalPut = Oss.prototype.put;
    restore = () => {
      Oss.prototype.put = originalPut;
    };
    Oss.prototype.put = async function (key) {
      clients.add(this);
      keys.push(key);
      return { res: { status: 200 } };
    };
    await deploy('production', { concurrency: 1 });
    assert.equal(clients.size, 1);
    assert.equal(keys.length, 3);
    assert.equal(keys[keys.length - 1], 'index.html');
    assert.ok(!loaded('@aws-sdk/client-s3'));
    Oss.prototype.put = async () => {
      throw new Error('test-error');
    };
    await assert.rejects(deploy('production'), /test-error/);
    assert.equal(JSON.stringify(require(config)), original);
  } finally {
    restore?.();
    console.log = log;
    process.chdir(oldCwd);
    process.env = env;
  }
});

test('init uses .cjs in a module project and preserves it', (t) => {
  const { cwd, run } = project(t);
  fs.writeFileSync(path.join(cwd, 'package.json'), '{"type":"module"}');
  assert.equal(run('init').status, 0);
  assert.ok(fs.existsSync(path.join(cwd, 'cdn.config.cjs')));
  assert.notEqual(run('init').status, 0);
  const result = run('deploy', 'production', '--dry-run');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /index\.html/);
});

test('ES module default exports work and ambiguous config fails before upload', (t) => {
  const { cwd, run, configure } = project(t);
  fs.writeFileSync(
    path.join(cwd, 'cdn.config.mjs'),
    "export default {rules:[{from:'dist',to:'static'}],environments:{prod:{type:'aliyun'}}}",
  );
  const result = run('deploy', 'prod', '--dry-run');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /static\/index\.html/);
  configure();
  const ambiguous = run('deploy', 'prod', '--dry-run');
  assert.notEqual(ambiguous.status, 0);
  assert.match(ambiguous.stderr, /多个配置文件/);
});

for (const ext of ['yaml', 'yml']) {
  test(`init --format ${ext} creates a usable template and protects it from overwrites`, (t) => {
    const { cwd, configure, run } = project(t);
    const filename = 'cdn.config.' + ext;
    const file = path.join(cwd, filename);
    const init = run('init', '--format', ext);
    assert.equal(init.status, 0, init.stderr);
    const template = fs.readFileSync(file, 'utf8');
    assert.match(template, /必填/);
    for (const name of ['production', 'testing']) {
      const preview = run('deploy', name, '--dry-run');
      assert.equal(preview.status, 0, preview.stderr);
      assert.match(preview.stdout, /index\.html.*no-cache/);
    }
    assert.notEqual(run('init').status, 0);
    assert.equal(fs.readFileSync(file, 'utf8'), template);
    configure();
    const conflict = run('deploy', 'demo', '--dry-run');
    assert.notEqual(conflict.status, 0);
    assert.ok(conflict.stderr.includes(filename));
    assert.match(conflict.stderr, /cdn\.config\.js/);
  });
}

test('YAML and JS use the same rule matching, order and target paths', (t) => {
  const { cwd, config, configure, run } = project(t);
  configure();
  const js = run('deploy', 'demo', '--dry-run');
  assert.equal(js.status, 0, js.stderr);
  fs.unlinkSync(config);
  fs.writeFileSync(
    path.join(cwd, 'cdn.config.yaml'),
    `
rules:
  - from: dist
    to: '.'
    ignore: ['**/*.abc.js']
    noCache: ['**/*.html']
    lastUpload: ['**/*.html']
environments:
  demo:
    type: aliyun
    domain: https://example.test/
`,
  );
  const yaml = run('deploy', 'demo', '--dry-run');
  assert.equal(yaml.status, 0, yaml.stderr);
  assert.deepEqual(
    yaml.stdout.split('\n').sort(),
    js.stdout.split('\n').sort(),
  );
  assert.match(yaml.stdout, /index\.html.*no-cache.*\n预览完成/);
});

test('YAML diagnostics explain missing fields for the selected provider', (t) => {
  const { run } = project(t);
  assert.equal(run('init', '-f', 'yaml').status, 0);
  for (const name of ['production', 'testing']) {
    const fields = ['bucket', 'accessKeyId', 'secretAccessKey'];
    const result = run('deploy', name);
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(
      result.stderr,
      /environments\.(production|testing)\.region/,
    );
    assert.match(result.stderr, /同名环境变量/);
    for (const key of fields) {
      assert.ok(
        result.stderr.includes(`environments.${name}.${key}（`),
        result.stderr,
      );
    }
  }
});

test('YAML supports environment fallbacks and explicit values take priority', async (t) => {
  const { cwd } = project(t);
  fs.writeFileSync(
    path.join(cwd, 'cdn.config.yml'),
    `
concurrency: 3
retry: 0
rules: [{from: dist, to: assets}]
environments:
  demo:
    type: s3
    region: ap-shanghai
    bucket:
    accessKeyId: ' '
    secretAccessKey: config-key
    endpoint: http://127.0.0.1:9000
    forcePathStyle: true
    overwrite: false
    requestTimeoutMs: 1500
`,
  );
  const previous = process.cwd();
  const env = process.env;
  try {
    process.chdir(cwd);
    process.env = {
      ...env,
      bucket: 'site-123',
      accessKeyId: 'id',
      secretAccessKey: 'env-key',
    };
    const { loadConfig } = require('../lib/config');
    const config = await loadConfig('demo');
    assert.equal(config.concurrency, 3);
    assert.equal(config.retry, 0);
    assert.deepEqual(config.storage, {
      type: 's3',
      region: 'ap-shanghai',
      bucket: 'site-123',
      accessKeyId: 'id',
      secretAccessKey: 'config-key',
      endpoint: 'http://127.0.0.1:9000',
      forcePathStyle: true,
      overwrite: false,
      requestTimeoutMs: 1500,
    });
  } finally {
    process.env = env;
    process.chdir(previous);
  }
});

test('bad YAML reports its location without echoing credentials', (t) => {
  const { cwd, run } = project(t);
  const file = path.join(cwd, 'cdn.config.yaml');
  for (const [value, message] of [
    ['secretKey: keep-this-private\nsecretKey: secret', /第 2 行第 1 列.*重复/],
    ['secretKey: [keep-this-private', /第 1 行第/],
    ['rules: []\n---\nsecretKey: keep-this-private', /只允许一个 YAML 文档/],
    ['rules: [{ignore: [**/*.map]}]', /加引号/],
    ['environments: {}', /rules.*必填/],
    ['rules: [{from: dist}]', /rules\[0\]\.to.*远端目录/],
    ['rules: [{from: dist, to: assets}]', /environments.*必填/],
    [
      'rules: [{from: dist, to: assets}]\nenvironments: {demo: {}}',
      /demo\.type.*必填/,
    ],
  ]) {
    fs.writeFileSync(file, value);
    const result = run('deploy', 'demo', '--dry-run');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
    assert.doesNotMatch(result.stdout + result.stderr, /keep-this-private/);
  }
});

test('null JS filters and empty YAML filters are treated as omitted', (t) => {
  const { cwd, configure, config, run } = project(t);
  configure({
    rules: [
      { from: 'dist', to: '.', ignore: null, noCache: null, lastUpload: null },
    ],
  });
  const js = run('deploy', 'demo', '--dry-run');
  assert.equal(js.status, 0, js.stderr);
  assert.match(js.stdout, /共 5 个文件/);
  fs.unlinkSync(config);
  fs.writeFileSync(
    path.join(cwd, 'cdn.config.yml'),
    `
rules:
  - from: dist
    to: .
    ignore:
    noCache:
    lastUpload:
environments:
  demo: {type: aliyun}
`,
  );
  const yaml = run('deploy', 'demo', '--dry-run');
  assert.equal(yaml.status, 0, yaml.stderr);
  assert.match(yaml.stdout, /共 5 个文件/);
});

test('JS config syntax errors report file and line without the offending source', (t) => {
  const { cwd, run } = project(t);
  for (const ext of ['js', 'cjs', 'mjs']) {
    const file = 'cdn.config.' + ext;
    fs.writeFileSync(
      path.join(cwd, file),
      "// config\nconst secret = 'private-value' };\n",
    );
    const result = run('deploy', 'demo');
    assert.notEqual(result.status, 0);
    assert.ok(result.stderr.includes(file), result.stderr);
    assert.match(result.stderr, /第 2 行/);
    assert.doesNotMatch(result.stdout + result.stderr, /private-value/);
    fs.unlinkSync(path.join(cwd, file));
  }
});

test('a missing build must not publish HTML and optional flags must be booleans', (t) => {
  const { configure, run } = project(t);
  const html = { from: 'dist/index.html', to: '.', lastUpload: ['**/*.html'] };
  const assets = { from: 'missing/assets', to: 'static' };
  configure({ rules: [html, assets] });
  const missing = run('deploy', 'demo', '--dry-run');
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /missing\/assets/);
  assert.equal(missing.stdout, '');
  configure({ rules: [html, { ...assets, optional: 'true' }] });
  assert.match(run('deploy', 'demo', '--dry-run').stderr, /optional/);
  configure({ rules: [html, { ...assets, optional: true }] });
  assert.equal(run('deploy', 'demo', '--dry-run').status, 0);
});

test('a lastUpload pattern without a match is visible in the preview', (t) => {
  const { configure, run } = project(t);
  configure({ rules: [{ ...rule, lastUpload: ['missing.html'] }] });
  const result = run('deploy', 'demo', '--dry-run');
  assert.equal(result.status, 0);
  assert.match(result.stderr, /lastUpload.*没有匹配/);
});

test.run();
