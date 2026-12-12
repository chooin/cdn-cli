const { suite } = require('uvu');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const path = require('node:path');
const { createUploader } = require('../lib/providers');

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
  accessKeySecret: 'test',
};

function replace(t, prototype, method, implementation) {
  const original = prototype[method];
  prototype[method] = implementation;
  t.restore = () => {
    prototype[method] = original;
  };
}
test.after.each((t) => t.restore?.());

test('OSS signs HTTPS uploads with V4 for the configured region', async (t) => {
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
  const put = await createUploader(aliyun);
  await put(file);
  assert.match(
    request.headers.authorization,
    /^OSS4-HMAC-SHA256 Credential=test\/\d{8}\/cn-shanghai\/oss\/aliyun_v4_request,Signature=[a-f0-9]{64}$/,
  );
  assert.equal(
    request.url,
    'https://example.oss-cn-shanghai.aliyuncs.com/static/index.html',
  );
});

test('OSS keeps the key, metadata and request errors', async (t) => {
  const Oss = require('ali-oss');
  const put = await createUploader(aliyun);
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

test('Qiniu keeps complete keys and isolates per-file MIME metadata', async (t) => {
  const { form_up } = require('qiniu');
  const put = await createUploader({
    type: 'qiniu',
    bucket: 'example',
    accessKey: 'test',
    secretKey: 'test',
  });
  const received = [];
  replace(
    t,
    form_up.FormUploader.prototype,
    'putFile',
    (token, key, from, extra, cb) => {
      received.push({ key, from, extra });
      if (received.length === 3) return cb(new Error('Qiniu offline'));
      if (received.length === 4)
        return cb(null, { error: 'exists' }, { statusCode: 614 });
      cb(null, {}, { statusCode: 200 });
    },
  );
  await Promise.all([
    put({ ...file, to: 'index.html' }),
    put({
      ...file,
      from: path.join(path.dirname(file.from), 'test.js'),
      to: 'static/test.js',
    }),
  ]);
  assert.deepEqual(
    received.map(({ key }) => key),
    ['index.html', 'static/test.js'],
  );
  assert.ok(received.every(({ extra }) => extra instanceof form_up.PutExtra));
  assert.notEqual(received[0].extra, received[1].extra);
  await assert.rejects(put(file), /Qiniu offline/);
  await assert.rejects(put(file), /exists/);
});

test('Qiniu signs each key when its upload starts and requires opt-in for overwrite', async (t) => {
  const { form_up } = require('qiniu');
  const options = {
    type: 'qiniu',
    bucket: 'example',
    accessKey: 'test',
    secretKey: 'test',
  };
  const policies = [];
  replace(
    t,
    form_up.FormUploader.prototype,
    'putFile',
    (token, key, from, extra, cb) => {
      const policy = JSON.parse(
        Buffer.from(token.split(':').pop(), 'base64').toString(),
      );
      policies.push(policy);
      cb(null, {}, { statusCode: 200 });
    },
  );
  const add = await createUploader(options);
  const replaceExisting = await createUploader({ ...options, overwrite: true });
  const now = Date.now;
  try {
    await add({ ...file, to: 'assets/a.js' });
    const later = now() + 3 * 3600 * 1000;
    Date.now = () => later;
    await replaceExisting(file);
    await replaceExisting({ ...file, to: 'assets/b.js' });
    assert.deepEqual(
      policies.map((policy) => policy.scope),
      [
        'example:assets/a.js',
        'example:static/index.html',
        'example:assets/b.js',
      ],
    );
    assert.equal(policies[0].insertOnly, 1);
    assert.notEqual(policies[1].insertOnly, 1);
    assert.ok(policies[1].deadline > later / 1000);
  } finally {
    Date.now = now;
  }
});

test('COS closes the stream and preserves the original error without data', async (t) => {
  const Cos = require('cos-nodejs-sdk-v5');
  const put = await createUploader({
    type: 'tencent',
    bucket: 'example',
    region: 'ap-shanghai',
    secretId: 'test',
    secretKey: 'test',
  });
  let status = 200;
  let stream;
  replace(t, Cos.prototype, 'putObject', (params, cb) => {
    assert.equal(params.Key, file.to);
    assert.equal(params.CacheControl, 'no-cache');
    assert.ok(params.ContentLength > 0);
    stream = params.Body;
    if (!status) return setImmediate(() => cb(new Error('COS offline')));
    stream.on('end', () => cb(null, { statusCode: status }));
    stream.resume();
  });
  await put(file);
  status = undefined;
  await assert.rejects(put(file), /COS offline/);
  assert.ok(stream.destroyed);
  status = 403;
  await assert.rejects(put(file), /403/);
});

test.run();
