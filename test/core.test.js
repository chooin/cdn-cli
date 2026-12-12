const { suite } = require('uvu');
const test = suite('core');
const assert = require('node:assert/strict');
const { setImmediate } = require('node:timers/promises');
const { scanFiles } = require('../lib/files');
const { uploadFiles } = require('../lib/upload');

const site = 'test/fixtures/site';

test('single files, nested globs and directory filters use normalized keys', async () => {
  const nested = `${site}/abc`;
  const files = await scanFiles([
    { from: 'README.md', to: '.' },
    {
      from: `${site}/**/*.js`,
      to: '\\static\\js',
      ignore: [nested],
    },
    { from: nested, to: '/nested/', noCache: [nested] },
  ]);
  assert.deepEqual(files.map((file) => file.to).sort(), [
    'README.md',
    'nested/test.abc.js',
    'nested/test.web.js',
    'static/js/test.abc.js',
    'static/js/test.js',
  ]);
  for (const file of files) {
    assert.equal(file.isNoCache, file.to.startsWith('nested/'));
  }
});

test('overlapping rules merge flags for the same file and reject conflicting sources', async () => {
  const files = await scanFiles([
    { from: site, to: '.', noCache: ['**/*.html'] },
    { from: `${site}/index.html`, to: '/', lastUpload: ['**/*.html'] },
  ]);
  assert.equal(files.length, 5);
  const index = files.find((file) => file.to === 'index.html');
  assert.ok(index.isLastUpload && index.isNoCache);

  await assert.rejects(
    scanFiles([
      { from: `${site}/test.abc.js`, to: '.' },
      { from: `${site}/abc/test.abc.js`, to: '/' },
    ]),
    /冲突.*test\.abc\.js/,
  );
});

test('1000 files stay within concurrency and lastUpload waits for the entire first batch', async () => {
  const files = Array.from({ length: 1000 }, (_, i) => ({
    to: String(i),
    isLastUpload: false,
  }));
  files.unshift({ to: 'index.html', isLastUpload: true });
  let active = 0;
  let peak = 0;
  const done = new Set();
  await uploadFiles(files, 10, async (file) => {
    if (file.isLastUpload) assert.equal(done.size, 1000);
    peak = Math.max(peak, ++active);
    await setImmediate();
    active--;
    assert.ok(!done.has(file.to));
    done.add(file.to);
  });
  assert.equal(peak, 10);
  assert.equal(done.size, files.length);
});

test('a failed upload stops scheduling, drains in-flight work and skips lastUpload', async () => {
  const files = ['broken', 'in-flight', 'queued', 'index.html'].map((to) => ({
    to,
    isLastUpload: to === 'index.html',
  }));
  const events = [];
  await assert.rejects(
    uploadFiles(files, 2, async (file) => {
      events.push(file.to);
      if (file.to === 'broken') throw new Error('rejected');
      await setImmediate();
      events.push('finished');
    }),
    /broken.*rejected/,
  );
  assert.deepEqual(events, ['broken', 'in-flight', 'finished']);
});

test('preserves the cause and reports a useful reason without a message', async () => {
  for (const [cause, hint] of [
    [
      Object.assign(new AggregateError([]), { code: 'ECONNREFUSED' }),
      /ECONNREFUSED/,
    ],
    [{ name: 'AccessDenied', message: ' ' }, /AccessDenied/],
    [new AggregateError([new Error('socket closed')]), /socket closed/],
  ]) {
    await assert.rejects(
      uploadFiles([{ to: 'app.js' }], 1, async () => {
        throw cause;
      }),
      (error) => {
        assert.equal(error.cause, cause);
        assert.match(error.message, /app\.js/);
        assert.match(error.message, hint);
        return true;
      },
    );
  }
});

test.run();
