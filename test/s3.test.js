const assert = require('node:assert/strict');
const { once } = require('node:events');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { suite } = require('uvu');
const { createUploader } = require('../lib/providers');
const { uploadFiles } = require('../lib/upload');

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
  t.statuses = [];
  t.respond = undefined;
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
      if (t.respond) return t.respond(response);
      const status = t.statuses.shift();
      if (status === 'timeout') {
        response.writeHead(400, { 'Content-Type': 'application/xml' });
        response.end('<Error><Code>RequestTimeout</Code></Error>');
        return;
      }
      if (status === 412) {
        response.writeHead(412, { 'Content-Type': 'application/xml' });
        response.end(
          '<Error><Code>PreconditionFailed</Code><Message>Object exists</Message></Error>',
        );
        return;
      }
      if (status === 'gateway') {
        response.writeHead(503, { 'Content-Type': 'text/plain' });
        response.end('Service Unavailable');
        return;
      }
      if (status === 'stall') {
        const timer = setTimeout(() => response.end(), 2000);
        response.once('close', () => clearTimeout(timer));
        return;
      }
      if (status) {
        response.writeHead(status, { 'Content-Type': 'application/xml' });
        response.end(
          '<Error><Code>FixtureError</Code><Message>Fixture failure</Message></Error>',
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

async function createTestUploader(t, options = {}, retry) {
  t.uploader = await createUploader(
    {
      type: 's3',
      bucket: 'example',
      region: 'us-east-1',
      accessKeyId: 'test-key',
      secretAccessKey: 'test-secret',
      endpoint: `http://127.0.0.1:${t.server.address().port}`,
      forcePathStyle: true,
      ...options,
    },
    retry,
  );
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

test('sends large files to endpoints that do not support 100 Continue', async (t) => {
  t.server.on('checkContinue', (request, response) => {
    response.writeHead(417);
    response.end();
  });
  const from = join(t.root, 'large.bin');
  const data = Buffer.alloc(3 * 1024 * 1024, 42);
  await writeFile(from, data);
  const uploader = await createTestUploader(t);
  await uploader.put({ ...t.file, from, to: 'large.bin' });
  assert.deepEqual(t.requests[0].body, data);
});

test('the SDK does not queue uploads behind a second 50-socket limit', async (t) => {
  const files = Array.from({ length: 51 }, (_, i) => ({
    ...t.file,
    to: String(i),
  }));
  const waiting = new Set();
  let peak = 0;
  const release = () => {
    for (const response of waiting) response.end();
    waiting.clear();
  };
  t.respond = (response) => {
    waiting.add(response);
    peak = Math.max(peak, waiting.size);
    if (waiting.size === files.length) release();
  };
  const timer = setTimeout(() => {
    t.respond = undefined;
    release();
  }, 3000);
  try {
    const uploader = await createTestUploader(t);
    await uploadFiles(files, files.length, uploader.put);
    assert.equal(peak, files.length);
  } finally {
    clearTimeout(timer);
    release();
  }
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
  t.statuses = [412];
  const uploader = await createTestUploader(t, { overwrite: false });
  await assert.rejects(uploader.put(t.file), (error) => {
    assert.equal(error.name, 'PreconditionFailed');
    assert.match(error.message, /已存在.*overwrite/);
    assert.equal(error.$metadata.httpStatusCode, 412);
    return true;
  });
  assert.equal(t.requests.length, 1);
});

test('retries a gateway 503 with a non-XML body, but stops on a conflict', async (t) => {
  t.statuses = ['gateway', 412];
  const uploader = await createTestUploader(t, { overwrite: false });
  await assert.rejects(uploader.put(t.file), /已存在.*overwrite/);
  assert.equal(t.requests.length, 2);
  assert.ok(
    t.requests.every(({ headers }) => headers['if-none-match'] === '*'),
  );
});

test('reopens the stream after 503 and 429 without relaxing conditional writes', async (t) => {
  t.statuses = [503, 429];
  const uploader = await createTestUploader(t, { overwrite: false });
  await uploader.put({ ...t.file, isNoCache: true });
  assert.equal(t.requests.length, 3);
  for (const { headers, body } of t.requests) {
    assert.deepEqual(body, contents);
    assert.equal(headers['if-none-match'], '*');
    assert.equal(headers['cache-control'], 'no-cache');
  }
});

test('retries a 400 only for RequestTimeout', async (t) => {
  t.statuses = ['timeout', 400];
  const uploader = await createTestUploader(t);
  await assert.rejects(uploader.put(t.file), /Fixture failure/);
  assert.equal(t.requests.length, 2);
});

test('disables S3 retries when retry is zero', async (t) => {
  t.statuses = [503];
  const uploader = await createTestUploader(t, {}, 0);
  await assert.rejects(uploader.put(t.file), /Fixture failure/);
  assert.equal(t.requests.length, 1);
});

test('stops after three transient failures and never retries a 403', async (t) => {
  t.statuses = [503, 503, 503, 403];
  const uploader = await createTestUploader(t);
  await assert.rejects(uploader.put(t.file), /Fixture failure/);
  assert.equal(t.requests.length, 3);
  await assert.rejects(uploader.put(t.file), /Fixture failure/);
  assert.equal(t.requests.length, 4);
});

test('aborts a stalled request and retries with a fresh body', async (t) => {
  t.statuses = ['stall'];
  const uploader = await createTestUploader(t, { requestTimeoutMs: 250 });
  await uploader.put(t.file);
  assert.equal(t.requests.length, 2);
  assert.deepEqual(t.requests[1].body, contents);
  assert.ok(t.requests[0].socket.destroyed);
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
