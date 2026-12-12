const assert = require('node:assert/strict');
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { devNull, tmpdir } = require('node:os');
const { join } = require('node:path');
const { Readable } = require('node:stream');
const { suite } = require('uvu');
const { parse } = require('yaml');
const { createUploader } = require('../lib/providers');
const { resolveStorage } = require('../lib/storage');
const { environments } = require('../templates/cdn.config.js');

const test = suite('S3 targets');
const bucket = 'example-bucket';
const credentials = {
  bucket,
  accessKeyId: 'test-key',
  secretAccessKey: 'test-secret',
};
const targets = [
  ['aws', 'example-bucket.s3.us-east-1.amazonaws.com', '/app.js', 'us-east-1'],
  [
    'r2',
    'example-bucket.test-account.r2.cloudflarestorage.com',
    '/app.js',
    'auto',
  ],
  ['minio', '127.0.0.1', '/example-bucket/app.js', 'us-east-1'],
  [
    'tos',
    'example-bucket.tos-s3-cn-beijing.volces.com',
    '/app.js',
    'cn-beijing',
  ],
];

test('provides the same S3 targets in both init templates', () => {
  const yaml = parse(
    readFileSync(join(__dirname, '../templates/cdn.config.yaml'), 'utf8'),
  );
  assert.deepEqual(environments, yaml.environments);
  assert.equal(environments.production.region, undefined);
  assert.equal(
    environments.production.endpoint,
    'https://oss-cn-hangzhou.aliyuncs.com',
  );
  for (const [name] of targets) {
    assert.ok(environments[name], `模板缺少 environments.${name}`);
    assert.equal(environments[name].type, 's3');
    assert.equal(environments[name].region, undefined);
  }
});

test('infers signing regions from known S3 hosts only, with explicit overrides', () => {
  const env = process.env;
  const region = (endpoint, value) =>
    resolveStorage(
      'site',
      {
        ...credentials,
        type: 's3',
        endpoint,
        region: value,
      },
      false,
    ).region;
  try {
    process.env = { ...env, region: '' };
    for (const [endpoint, expected] of [
      [undefined, 'us-east-1'],
      ['http://localhost:9000', 'us-east-1'],
      ['https://account.eu.r2.cloudflarestorage.com', 'auto'],
      ['https://tos-s3-cn-shanghai.ivolces.com', 'cn-shanghai'],
      ['https://tos-s3-cn-beijing.volces.cn', 'cn-beijing'],
      ['https://cos.ap-guangzhou.myqcloud.com', 'ap-guangzhou'],
      ['https://S3.cn-east-1.qiniucs.com:443/base', 'cn-east-1'],
      ['https://s3.ap-southeast-1.amazonaws.com', 'ap-southeast-1'],
      ['https://s3.cn-north-1.amazonaws.com.cn', 'cn-north-1'],
      ['https://cos.fake.myqcloud.com.example.org', 'us-east-1'],
      ['https://example.org/s3.cn-east-1.qiniucs.com', 'us-east-1'],
    ])
      assert.equal(region(endpoint), expected, endpoint);
    assert.throws(() => region(undefined, 10), /region/);
    assert.throws(
      () => resolveStorage('site', { ...credentials, type: 'aliyun' }, false),
      /region/,
    );
    assert.throws(
      () =>
        resolveStorage(
          'site',
          { ...credentials, type: 'aliyun', region: 'oss-accelerate' },
          false,
        ),
      /region.*地域/,
    );
    process.env.region = 'eu-central-1';
    assert.equal(region(environments.tos.endpoint, ' '), 'eu-central-1');
    assert.equal(
      region(environments.tos.endpoint, 'cn-guangzhou'),
      'cn-guangzhou',
    );
  } finally {
    process.env = env;
  }
});

test('rejects the R2 account placeholder only when publishing', () => {
  const raw = {
    type: 's3',
    region: 'auto',
    endpoint: 'https://ACCOUNT_ID.r2.cloudflarestorage.com',
  };
  assert.equal(resolveStorage('r2', raw, true), undefined);
  assert.throws(
    () => resolveStorage('r2', { ...raw, ...credentials }, false),
    (error) => {
      assert.match(error.message, /environments\.r2\.endpoint.*ACCOUNT_ID/);
      assert.doesNotMatch(error.message, /test-key|test-secret/);
      return true;
    },
  );
});

test('signs requests with the host, path and region for each target', async () => {
  const { S3Client } = require('@aws-sdk/client-s3');
  const descriptor = Object.getOwnPropertyDescriptor(
    S3Client.prototype,
    'send',
  );
  const send = S3Client.prototype.send;
  const environment = process.env;
  const dir = mkdtempSync(join(tmpdir(), 'cdn-aws-'));
  const requests = [];
  try {
    // Isolate host AWS settings and add endpoint overrides to exercise routing.
    process.env = Object.fromEntries(
      Object.entries(environment).filter(([name]) => !/^AWS_/i.test(name)),
    );
    delete process.env.region;
    process.env.AWS_CONFIG_FILE = join(dir, 'config');
    writeFileSync(
      process.env.AWS_CONFIG_FILE,
      '[default]\nendpoint_url = http://127.0.0.4:9012\n',
    );
    process.env.AWS_SHARED_CREDENTIALS_FILE = devNull;
    process.env.AWS_EC2_METADATA_DISABLED = 'true';
    S3Client.prototype.send = function (...args) {
      this.config.requestHandler.handle = async (request) => {
        requests.push(request);
        return {
          response: { statusCode: 200, headers: {}, body: Readable.from([]) },
        };
      };
      return send.apply(this, args);
    };

    async function checkTarget([name, expectedHost, expectedPath, region]) {
      assert.ok(environments[name], `模板缺少 environments.${name}`);
      const raw = { ...environments[name], ...credentials };
      if (name === 'r2') {
        raw.endpoint = raw.endpoint.replace('ACCOUNT_ID', 'test-account');
      }
      const uploader = await createUploader(resolveStorage(name, raw, false));
      try {
        await uploader.put({
          from: join(__dirname, '../example/data/test.js'),
          to: 'app.js',
          isNoCache: false,
          isLastUpload: false,
        });
      } finally {
        uploader.close();
      }
      assert.equal(requests.length, 1);
      const request = requests.pop();
      assert.equal(request.hostname, expectedHost);
      assert.equal(request.path, expectedPath);
      assert.ok(
        request.headers.authorization.includes(
          '/' + region + '/s3/aws4_request',
        ),
      );
    }

    const [aws, ...custom] = targets;
    await checkTarget(aws);
    process.env.AWS_ENDPOINT_URL_S3 = 'http://127.0.0.2:9010';
    process.env.AWS_ENDPOINT_URL = 'http://127.0.0.3:9011';
    await checkTarget(aws);
    process.env.AWS_USE_FIPS_ENDPOINT = 'true';
    process.env.AWS_USE_DUALSTACK_ENDPOINT = 'true';
    for (const target of custom) await checkTarget(target);
  } finally {
    process.env = environment;
    rmSync(dir, { recursive: true, force: true });
    if (descriptor)
      Object.defineProperty(S3Client.prototype, 'send', descriptor);
    else delete S3Client.prototype.send;
  }
});

test.run();
