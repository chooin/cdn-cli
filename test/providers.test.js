const { suite } = require('uvu');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const path = require('node:path');
const { createUploader } = require('../lib/providers');
const { resolveStorage } = require('../lib/storage');

const test = suite('providers');
const file = {
  from: path.resolve(__dirname, '../example/data/index.html'),
  to: 'static/index.html',
  isNoCache: true,
  isLastUpload: false,
};
const aliyun = {
  type: 'aliyun',
  bucket: 'example',
  region: 'oss-cn-shanghai',
  accessKeyId: 'test',
  secretAccessKey: 'test',
};

function replace(t, prototype, method, implementation) {
  const original = prototype[method];
  prototype[method] = implementation;
  t.restore = () => {
    prototype[method] = original;
  };
}
test.after.each((t) => t.restore?.());

function captureOss(t) {
  const Oss = require('ali-oss');
  const { initOptions } = Oss;
  let request;
  // 只替换网络传输，让 SDK 按真实上传流程生成签名。
  const urllib = {
    async request(url, { headers, stream }) {
      request = { url, headers };
      stream.resume();
      await once(stream, 'end');
      return { status: 200, res: { status: 200 } };
    },
  };
  replace(t, Oss, 'initOptions', (options) =>
    initOptions({ ...options, urllib }),
  );
  return () => request;
}

test('OSS signs HTTPS uploads with V4 for the configured region', async (t) => {
  const lastRequest = captureOss(t);
  const { put } = await createUploader(aliyun);
  await put(file);
  const request = lastRequest();
  const { authorization } = request.headers;
  assert.match(authorization, /^OSS4-HMAC-SHA256 /);
  assert.match(
    authorization,
    /Credential=test\/\d{8}\/cn-shanghai\/oss\/aliyun_v4_request(?:,|$)/,
  );
  assert.match(authorization, /Signature=[a-f0-9]{64}(?:,|$)/);
  assert.equal(
    request.url,
    'https://example.oss-cn-shanghai.aliyuncs.com/static/index.html',
  );
  const internal = await createUploader({
    ...aliyun,
    region: 'oss-cn-shanghai-internal',
  });
  await internal.put(file);
  assert.equal(
    lastRequest().url,
    'https://example.oss-cn-shanghai-internal.aliyuncs.com/static/index.html',
  );
  assert.match(
    lastRequest().headers.authorization,
    /\/cn-shanghai\/oss\/aliyun_v4_request/,
  );
});

test('OSS uses the actual endpoint and signs with the bucket region', async (t) => {
  const lastRequest = captureOss(t);
  const env = process.env;
  try {
    process.env = { ...env, region: 'oss-cn-hangzhou' };
    for (const [endpoint, expectedHost, scope, region] of [
      [
        'https://oss-cn-shanghai.aliyuncs.com',
        'example.oss-cn-shanghai.aliyuncs.com',
        'cn-shanghai',
      ],
      [
        'oss-cn-beijing-internal.aliyuncs.com',
        'example.oss-cn-beijing-internal.aliyuncs.com',
        'cn-beijing',
      ],
      [
        'https://cn-shanghai.oss.aliyuncs.com/',
        'example.cn-shanghai.oss.aliyuncs.com',
        'cn-shanghai',
      ],
      [
        'https://oss-accelerate.aliyuncs.com',
        'example.oss-accelerate.aliyuncs.com',
        'cn-shanghai',
        'oss-cn-shanghai',
      ],
      ['https://uploads.example.org', 'uploads.example.org', 'cn-hangzhou'],
    ]) {
      const raw = { ...aliyun, region, endpoint };
      const storage = resolveStorage('production', raw, false);
      const { put } = await createUploader(storage);
      await put(file);
      const { url, headers } = lastRequest();
      assert.equal(url, 'https://' + expectedHost + '/static/index.html');
      assert.ok(
        headers.authorization.includes('/' + scope + '/oss/aliyun_v4_request,'),
        endpoint,
      );
    }
  } finally {
    process.env = env;
  }
});

test('OSS never falls back to a guessed region for nonregional endpoints', () => {
  const env = process.env;
  try {
    process.env = { ...env, region: '' };
    for (const endpoint of [
      'https://oss-accelerate.aliyuncs.com',
      'https://oss-accelerate-overseas.aliyuncs.com',
      'https://uploads.example.org',
      'https://oss-cn-hangzhou.aliyuncs.com.example.org',
    ]) {
      const raw = { ...aliyun, region: undefined, endpoint };
      assert.throws(
        () => resolveStorage('prod', raw, false),
        /prod\.region.*endpoint/,
      );
    }
  } finally {
    process.env = env;
  }
});

test('OSS keeps the key, metadata and request errors', async (t) => {
  const Oss = require('ali-oss');
  const { put } = await createUploader(aliyun);
  let status = 200;
  replace(t, Oss.prototype, 'put', async (key, from, options) => {
    assert.equal(key, file.to);
    assert.equal(from, file.from);
    assert.deepEqual(options, { headers: { 'Cache-Control': 'no-cache' } });
    if (!status) throw new Error('OSS offline');
    return { res: { status } };
  });
  await put(file);
  status = 503;
  await assert.rejects(put(file), /503/);
  status = undefined;
  await assert.rejects(put(file), /OSS offline/);
});

test.run();
