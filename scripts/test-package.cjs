// 从临时项目安装真实 tarball，检查 npm 用户得到的命令、模板和依赖。
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const project = path.resolve(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdn-consumer-'));

function npm(...args) {
  return execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, HUSKY: '0', FORCE_COLOR: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
}

try {
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    '{"name":"cdn-example","private":true}',
  );
  npm('pack', project, '--silent');
  const archive = fs.readdirSync(dir).find((name) => name.endsWith('.tgz'));
  assert.ok(archive, 'npm pack 未生成安装包');
  npm(
    'install',
    '--engine-strict',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    '--prefer-offline',
    './' + archive,
  );

  const installed = path.join(dir, 'node_modules', 'cdn-cli');
  const pkg = require(path.join(installed, 'package.json'));
  assert.equal(pkg.version, require('../package.json').version);
  const cdn = (...args) => npm('exec', '--offline', '--', ...args);
  assert.equal(cdn('cdn', '--version').trim(), pkg.version);
  fs.mkdirSync(path.join(dir, 'dist'));
  for (const name of ['app.js', 'app.js.map', 'index.html']) {
    fs.writeFileSync(path.join(dir, 'dist', name), '');
  }
  for (const format of ['js', 'yaml']) {
    cdn('cdn-cli', 'init', '--format', format);
    const config = path.join(dir, 'cdn.config.' + format);
    assert.ok(fs.existsSync(config));
    const preview = cdn('cdn', 'deploy', 'production', '--dry-run');
    assert.match(preview, /app\.js.*\n.*index\.html.*no-cache/);
    assert.doesNotMatch(preview, /app\.js\.map/);
    fs.unlinkSync(config);
  }

  const modules = npm('ls', '--all', '--parseable', 'form-data')
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);
  for (const folder of modules) {
    const { version } = require(path.join(folder, 'package.json'));
    const [major, minor, patch] = version.split('.').map(Number);
    if (major === 2)
      assert.ok(
        minor > 5 || (minor === 5 && patch >= 6),
        '旧版 form-data ' + version,
      );
    console.log('form-data', version);
  }
  console.log('npm 安装包验证通过', pkg.version, process.version);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
