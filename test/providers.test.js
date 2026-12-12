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
  const { put } = await createUploader(aliyun);
  await put(file);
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
    request.url,
    'https://example.oss-cn-shanghai-internal.aliyuncs.com/static/index.html',
  );
  assert.match(
    request.headers.authorization,
    /\/cn-shanghai\/oss\/aliyun_v4_request/,
  );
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
