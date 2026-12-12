const { suite } = require('uvu');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { buffer } = require('node:stream/consumers');
const { createUploader } = require('../lib/providers');
const { resolveStorage } = require('../lib/storage');

const test = suite('providers');
const file = {
  from: path.join(__dirname, 'fixtures/site/index.html'),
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

function captureOss(t, respond) {
  const Oss = require('ali-oss');
  const { initOptions } = Oss;
  let request;
  // 只替换网络传输，让 SDK 按真实上传流程生成签名。
  const urllib = {
    async request(url, { headers, stream, timeout }) {
      request = { url, headers, timeout, body: await buffer(stream) };
      if (respond) return respond(request);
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
  assert.equal(request.timeout, 60_000);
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

test('OSS reopens the file after a response timeout and a gateway failure', async (t) => {
  const requests = [];
  captureOss(t, (request) => {
    requests.push(request);
    if (requests.length === 1) {
      throw Object.assign(new Error('Response timeout for 60000ms, PUT'), {
        name: 'ResponseTimeoutError',
        status: -1,
      });
    }
    if (requests.length === 2) {
      return { status: 503, data: Buffer.from('Service Unavailable') };
    }
    return { status: 200, res: { status: 200 } };
  });
  const { put } = await createUploader(aliyun);
  await put(file);
  assert.equal(requests.length, 3);
  const contents = readFileSync(file.from);
  for (const { url, headers, body } of requests) {
    assert.equal(url, requests[0].url);
    assert.equal(headers['Cache-Control'], 'no-cache');
    assert.match(headers.authorization, /^OSS4-HMAC-SHA256 /);
    assert.deepEqual(body, contents);
  }
});

test('OSS applies the configured timeout on all three attempts', async (t) => {
  const timeouts = [];
  captureOss(t, ({ timeout }) => {
    timeouts.push(timeout);
    throw Object.assign(new Error('Connect timeout'), {
      name: 'ConnectionTimeoutError',
      status: -2,
    });
  });
  const storage = resolveStorage(
    'production',
    { ...aliyun, requestTimeoutMs: 300_000 },
    false,
  );
  const { put } = await createUploader(storage);
  await assert.rejects(put(file), { name: 'ConnectionTimeoutError' });
  assert.deepEqual(timeouts, [300_000, 300_000, 300_000]);
});

test('OSS retries a 400 only for RequestTimeout', async (t) => {
  let attempts = 0;
  captureOss(t, () => {
    const code = ++attempts === 1 ? 'RequestTimeout' : 'InvalidArgument';
    return {
      status: 400,
      data: Buffer.from(`<Error><Code>${code}</Code></Error>`),
    };
  });
  const { put } = await createUploader(aliyun);
  await assert.rejects(put(file), { code: 'InvalidArgument' });
  assert.equal(attempts, 2);
});

test('OSS respects the retry limit and stops immediately on a 403', async (t) => {
  let attempts = 0;
  let status = -1;
  captureOss(t, () => {
    attempts++;
    if (status < 0) {
      throw Object.assign(new Error('socket hang up'), {
        name: 'ResponseError',
        status,
      });
    }
    return { status };
  });
  const { put } = await createUploader(aliyun, 1);
  await assert.rejects(put(file), /socket hang up/);
  assert.equal(attempts, 2);
  status = 403;
  await assert.rejects(put(file), { status: 403 });
  assert.equal(attempts, 3);
});

test('OSS keeps the key, metadata and request errors', async (t) => {
  const Oss = require('ali-oss');
  const { put } = await createUploader(aliyun, 0);
  let status = 200;
  let attempts = 0;
  replace(t, Oss.prototype, 'put', async (key, from, options) => {
    attempts++;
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
  assert.equal(attempts, 3);
});

test.run();
