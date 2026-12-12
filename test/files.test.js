const { suite } = require('uvu');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { scanFiles } = require('../lib/files');
const { uploadFiles } = require('../lib/upload');

const test = suite('file selection');
const cwd = process.cwd();
test.before.each((t) => {
  t.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdn-scan-'));
  fs.mkdirSync(path.join(t.dir, 'project'));
  process.chdir(path.join(t.dir, 'project'));
});
test.after.each((t) => {
  process.chdir(cwd);
  fs.rmSync(t.dir, { recursive: true, force: true });
});

function write(...names) {
  for (const name of names) {
    fs.mkdirSync(path.dirname(name), { recursive: true });
    fs.writeFileSync(name, 'test');
  }
}
function keys(files) {
  return files.map((f) => f.to).sort();
}

test('a root deployment excludes every config format and node_modules', async () => {
  write(
    'index.html',
    'node_modules/pkg/dist.js',
    '.env',
    '.well-known/proof.txt',
  );
  for (const ext of ['js', 'cjs', 'mjs', 'yaml', 'yml']) {
    write('cdn.config.' + ext);
  }
  const files = await scanFiles([{ from: '.', to: '.' }], 'cdn.config.js');
  assert.deepEqual(keys(files), ['index.html']);
  const explicit = await scanFiles([
    { from: '.well-known', to: '.well-known' },
  ]);
  assert.deepEqual(keys(explicit), ['.well-known/proof.txt']);
});

test('a directory link cannot include files outside the source', async () => {
  write('dist/index.html', 'private/secret.txt');
  fs.symlinkSync(
    path.resolve('private'),
    'dist/alias',
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  assert.deepEqual(keys(await scanFiles([{ from: 'dist', to: '.' }])), [
    'index.html',
  ]);
  // 显式匹配链接下的文件也必须校验父目录的真实路径。
  assert.deepEqual(
    keys(
      await scanFiles([
        { from: 'dist/{index.html,alias/secret.txt}', to: '.' },
      ]),
    ),
    ['index.html'],
  );
});

if (process.platform !== 'win32') {
  test('file links cannot expose a config or an external file', async () => {
    write('dist/app.js', 'private.txt', 'dist/settings.txt');
    fs.symlinkSync('../private.txt', 'dist/outside.txt');
    fs.symlinkSync('dist/settings.txt', 'cdn.config.yaml');
    fs.symlinkSync('settings.txt', 'dist/config-copy.txt');
    fs.symlinkSync('app.js', 'dist/local.js');
    const files = await scanFiles(
      [{ from: 'dist', to: '.' }],
      'cdn.config.yaml',
    );
    assert.deepEqual(keys(files), ['app.js', 'local.js']);
  });

  test('POSIX glob escapes survive from, ignore, noCache and lastUpload', async () => {
    write('dist/[draft]/preview.html', 'dist/[prod]/index.html');
    const draft = String.raw`dist/\[draft\]/**`;
    const prod = String.raw`dist/\[prod\]/*.html`;
    const files = await scanFiles([
      {
        from: 'dist',
        to: '.',
        ignore: [draft],
        noCache: [prod],
        lastUpload: [prod],
      },
    ]);
    assert.deepEqual(keys(files), ['[prod]/index.html']);
    assert.ok(files[0].isLastUpload && files[0].isNoCache);
    assert.deepEqual(keys(await scanFiles([{ from: prod, to: 'page' }])), [
      'page/index.html',
    ]);
  });
}

test('dot directories, parent paths, and absolute sources all apply the same rules', async () => {
  for (const from of [
    '.output/public',
    'docs/.vitepress/dist',
    '../web/dist',
    path.resolve('abs/dist'),
  ]) {
    write(
      ...['index.html', 'assets/app.js', 'assets/app.js.map'].map((file) =>
        path.join(from, file),
      ),
    );
    const files = await scanFiles([
      {
        from,
        to: 'static',
        ignore: ['**/*.map'],
        lastUpload: ['**/*.html'],
        noCache: ['**/*.html'],
      },
    ]);
    assert.deepEqual(
      keys(files),
      ['static/assets/app.js', 'static/index.html'],
      from,
    );
    const done = [];
    await uploadFiles(files, 2, async (file) => {
      done.push([file.to, file.isNoCache]);
    });
    assert.deepEqual(
      done,
      [
        ['static/assets/app.js', false],
        ['static/index.html', true],
      ],
      from,
    );
  }
});

test('absolute directories and globs preserve project-relative filters', async () => {
  write('dist/index.html', 'dist/assets/app.js', 'dist/assets/debug.map');
  for (const from of [path.resolve('dist'), path.resolve('dist', '**/*')]) {
    const files = await scanFiles([
      {
        from,
        to: 'static',
        ignore: ['dist/**/*.map'],
        lastUpload: ['dist/index.html'],
      },
    ]);
    assert.deepEqual(keys(files), [
      'static/assets/app.js',
      'static/index.html',
    ]);
    assert.ok(
      files.find((file) => file.isLastUpload)?.to === 'static/index.html',
    );
  }
});

test('filter patterns accept working-directory, source-relative and absolute paths', async () => {
  write('dist/index.html', 'dist/nested/a.map', 'dist/nested/app.js');
  for (const base of ['./dist/', 'dist/', '', path.resolve('dist') + '/']) {
    const files = await scanFiles([
      {
        from: './dist',
        to: '.',
        ignore: [base + '**/*.map'],
        noCache: [base + 'index.html'],
        lastUpload: [base + '*.html'],
      },
    ]);
    assert.deepEqual(keys(files), ['index.html', 'nested/app.js']);
    const html = files.find((file) => file.to === 'index.html');
    assert.ok(html.isLastUpload && html.isNoCache, base);
  }
});

test('source directories, globs, and braces cannot lose the destination prefix', async () => {
  write(
    'dist/index.html',
    'dist/app.js',
    'dist/assets/site.js',
    'dist/assets/app.css',
  );
  const all = [
    'static/app.js',
    'static/assets/app.css',
    'static/assets/site.js',
    'static/index.html',
  ];
  for (const [from, to, expected] of [
    ['dist', 'static', all],
    ['dist/**', 'static', all],
    ['dist/**/*', 'static', all],
    ['dist/**/*.js', 'static', ['static/app.js', 'static/assets/site.js']],
    ['./dist/*.js', 'static', ['static/app.js']],
    [
      'dist/**/*.js',
      'static/dist',
      ['static/dist/app.js', 'static/dist/assets/site.js'],
    ],
    [
      'dist/{index.html,assets/site.js}',
      '/static/',
      ['static/assets/site.js', 'static/index.html'],
    ],
    [
      'dist/{assets/*,index.html}',
      'static',
      ['static/assets/app.css', 'static/assets/site.js', 'static/index.html'],
    ],
  ]) {
    assert.deepEqual(keys(await scanFiles([{ from, to }])), expected, from);
  }
  await assert.rejects(
    scanFiles([{ from: 'dist', to: 'static/../other' }]),
    /上级路径/,
  );
});

test('missing or filtered-out rules fail unless explicitly optional', async () => {
  write('dist/index.html', 'dist/maps/app.js.map');
  const page = { from: 'dist/index.html', to: '.', lastUpload: ['**/*.html'] };
  for (const rule of [
    { from: 'missing', to: '.' },
    { from: 'dist/**/*.js', to: '.' },
    { from: 'dist/maps', to: '.', ignore: ['**/*.map'] },
  ]) {
    await assert.rejects(scanFiles([page, rule]), /未匹配/);
    const optional = { ...rule, optional: true };
    assert.deepEqual(keys(await scanFiles([page, optional])), ['index.html']);
    await assert.rejects(scanFiles([optional]), /未匹配/);
  }
});

test.run();
