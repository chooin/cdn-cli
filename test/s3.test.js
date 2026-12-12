const assert = require('node:assert/strict');
const { once } = require('node:events');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { suite } = require('uvu');
const { createUploader } = require('../lib/providers');

const test = suite('S3 uploader');
const contents = Buffer.from('<h1>静态资源</h1>');

test.before(async (t) => {
  t.root = await mkdtemp(join(tmpdir(), 'cdn-cli-s3-'));
  t.file = {
    from: join(t.root, 'index.html'),
    to: 'static/hello world+.html',
    isLastUpload: false,
    isNoCache: false,
  };
  await writeFile(t.file.from, contents);
});

test.before.each(async (t) => {
  t.requests = [];
  t.rejectPut = false;
  t.server = createServer((request, response) => {
    const { headers, method, socket, url } = request;
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      t.requests.push({
        headers,
        method,
        socket,
        url,
        body: Buffer.concat(chunks),
      });
      if (t.rejectPut) {
        response.writeHead(412, { 'Content-Type': 'application/xml' });
        response.end(
          '<Error><Code>PreconditionFailed</Code><Message>Object exists</Message></Error>',
        );
        return;
      }
      response.end();
    });
  });
  t.server.listen(0, '127.0.0.1');
  await once(t.server, 'listening');
});

test.after.each(async (t) => {
  t.uploader?.close?.();
  t.uploader = undefined;
  await new Promise((resolve) => {
    t.server.close(resolve);
    t.server.closeAllConnections();
  });
});

test.after((t) => rm(t.root, { recursive: true, force: true }));

async function createTestUploader(t, options = {}) {
  t.uploader = await createUploader({
    type: 's3',
    bucket: 'example',
    region: 'us-east-1',
    accessKeyId: 'test-key',
    secretAccessKey: 'test-secret',
    endpoint: `http://127.0.0.1:${t.server.address().port}`,
    forcePathStyle: true,
    ...options,
  });
  return t.uploader;
}

test('sends a signed conditional PUT with the path-style key and file metadata', async (t) => {
  const uploader = await createTestUploader(t, { overwrite: false });
  await uploader.put({ ...t.file, isNoCache: true });
  assert.equal(t.requests.length, 1);
  const { method, url, headers, body } = t.requests[0];
  assert.equal(method, 'PUT');
  assert.equal(url.split('?')[0], '/example/static/hello%20world%2B.html');
  assert.match(headers.authorization, /^AWS4-HMAC-SHA256 /);
  assert.match(
    headers.authorization,
    /Credential=test-key\/\d{8}\/us-east-1\/s3\/aws4_request/,
  );
  assert.equal(headers['if-none-match'], '*');
  assert.equal(headers['content-type'], 'text/html');
  assert.equal(headers['content-length'], String(contents.length));
  assert.equal(headers['cache-control'], 'no-cache');
  assert.equal(headers['x-amz-sdk-checksum-algorithm'], undefined);
  assert.deepEqual(body, contents);
});

test('allows overwrite by default', async (t) => {
  const uploader = await createTestUploader(t);
  await uploader.put(t.file);
  assert.equal(t.requests[0].headers['if-none-match'], undefined);
  assert.equal(t.requests[0].headers['cache-control'], undefined);
});

test('uploads an empty file with the fallback content type', async (t) => {
  const from = join(t.root, 'empty');
  await writeFile(from, '');
  const uploader = await createTestUploader(t);
  await uploader.put({ ...t.file, from });
  const { headers, body } = t.requests[0];
  assert.equal(headers['content-length'], '0');
  assert.equal(headers['content-type'], 'application/octet-stream');
  assert.equal(body.length, 0);
});

test('surfaces a 412 without retrying the upload', async (t) => {
  t.rejectPut = true;
  const uploader = await createTestUploader(t, { overwrite: false });
  await assert.rejects(uploader.put(t.file), (error) => {
    assert.equal(error.name, 'PreconditionFailed');
    assert.equal(error.message, 'Object exists');
    assert.equal(error.$metadata.httpStatusCode, 412);
    return true;
  });
  assert.equal(t.requests.length, 1);
});

test('rejects a file stream error without crashing the process', async (t) => {
  const uploader = await createTestUploader(t);
  await assert.rejects(uploader.put({ ...t.file, from: t.root }), {
    code: 'EISDIR',
  });
  assert.equal(t.requests.length, 0);
});

test('closes the keep-alive connection when the uploader is closed', async (t) => {
  const uploader = await createTestUploader(t);
  await uploader.put(t.file);
  const { socket } = t.requests[0];
  assert.equal(socket.destroyed, false);
  const closed = once(socket, 'close', { signal: AbortSignal.timeout(3_000) });
  uploader.close();
  await closed;
});

test.run();
