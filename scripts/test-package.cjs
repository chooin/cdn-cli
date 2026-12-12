// 从临时项目安装真实 tarball，检查 npm 用户得到的命令、模板和依赖。
const assert = require('node:assert/strict');
const { execFile, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const { createServer } = require('node:http');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { text } = require('node:stream/consumers');
const { promisify } = require('node:util');

const project = path.resolve(__dirname, '..');
const dir = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), 'cdn-consumer-')),
);
const npmOptions = {
  cwd: dir,
  encoding: 'utf8',
  env: { ...process.env, HUSKY: '0', FORCE_COLOR: '0' },
  stdio: 'pipe',
};
// CLI 只继承启动命令所需的系统变量，避免读取主机云凭证、端点或代理。
const cliOptions = {
  ...npmOptions,
  timeout: 20_000,
  env: {
    PATH: process.env.PATH,
    PATHEXT: process.env.PATHEXT,
    SystemRoot: process.env.SystemRoot,
    ComSpec: process.env.ComSpec,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    HOME: dir,
    USERPROFILE: dir,
    HUSKY: '0',
    FORCE_COLOR: '0',
  },
};
const execFileAsync = promisify(execFile);

function npm(...args) {
  return execFileSync(
    process.execPath,
    [process.env.npm_execpath, ...args],
    npmOptions,
  );
}

function cliArgs(...args) {
  return [process.env.npm_execpath, 'exec', '--offline', '--', ...args];
}

function cdn(...args) {
  return execFileSync(process.execPath, cliArgs(...args), cliOptions);
}

async function verifyOss(requireInstalled) {
  const OSS = requireInstalled('ali-oss');
  const { createUploader } = requireInstalled('./lib/providers');
  const { resolveStorage } = requireInstalled('./lib/storage');
  const { initOptions } = OSS;
  let request;
  // 使用安装包内的 SDK 签名，在传输前截获请求。
  const urllib = {
    async request(url, { headers, stream }) {
      request = {
        url,
        headers,
        body: await text(stream),
      };
      return { status: 200, res: { status: 200 } };
    },
  };
  try {
    OSS.initOptions = (options) => initOptions({ ...options, urllib });
    const storage = resolveStorage(
      'production',
      {
        type: 'aliyun',
        endpoint: 'https://oss-cn-shanghai.aliyuncs.com',
        bucket: 'test-bucket',
        accessKeyId: 'test-key',
        secretAccessKey: 'test-secret',
      },
      false,
    );
    const client = await createUploader(storage);
    await client.put({
      from: path.join(dir, 'dist/app.js'),
      to: 'assets/app.js',
    });
  } finally {
    OSS.initOptions = initOptions;
  }
  assert.equal(
    request.url,
    'https://test-bucket.oss-cn-shanghai.aliyuncs.com/assets/app.js',
  );
  assert.match(
    request.headers.authorization,
    /^OSS4-HMAC-SHA256 Credential=test-key\/\d{8}\/cn-shanghai\/oss\/aliyun_v4_request/,
  );
  assert.equal(request.body, 'console.log("test");\n');
}

async function verifyS3() {
  const requests = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push({
      method: request.method,
      url: request.url,
      authorization: request.headers.authorization,
      body: Buffer.concat(chunks).toString(),
    });
    if (requests.length === 1) {
      response.writeHead(503);
      response.end('Service Unavailable');
      return;
    }
    response.end();
  });
  try {
    await once(server.listen(0, '127.0.0.1'), 'listening');
    const config = {
      retry: 0,
      rules: [{ from: 'dist/app.js', to: 'assets' }],
      environments: {
        testing: {
          type: 's3',
          bucket: 'test-bucket',
          accessKeyId: 'test-key',
          secretAccessKey: 'test-secret',
          endpoint: `http://127.0.0.1:${server.address().port}`,
          forcePathStyle: true,
        },
      },
    };
    fs.writeFileSync(
      path.join(dir, 'cdn.config.js'),
      'module.exports = ' + JSON.stringify(config),
    );
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      cliArgs('cdn', 'deploy', 'testing', '--retry', '1'),
      cliOptions,
    );
    assert.match(stdout, /上传完成，共 1 个文件/);
    assert.match(stderr, /assets\/app\.js.*503.*重试 1\/1/);
    assert.doesNotMatch(stderr, /non-retryable streaming request/);
    assert.equal(requests.length, 2);
    for (const { method, url, authorization, body } of requests) {
      assert.equal(method, 'PUT');
      assert.equal(url.split('?')[0], '/test-bucket/assets/app.js');
      assert.match(
        authorization,
        /^AWS4-HMAC-SHA256 Credential=test-key\/\d{8}\/us-east-1\/s3\/aws4_request/,
      );
      assert.equal(body, 'console.log("test");\n');
    }
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
}

async function main() {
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

  const modules = path.join(dir, 'node_modules');
  const installed = path.join(modules, 'cdn-cli');
  const manifest = path.join(installed, 'package.json');
  const pkg = require(manifest);
  assert.equal(pkg.version, require('../package.json').version);
  const lock = require(path.join(installed, 'npm-shrinkwrap.json'));
  assert.equal(lock.version, pkg.version, 'shrinkwrap 的发布版本有误');
  assert.equal(lock.packages[''].version, pkg.version);
  assert.deepEqual(lock.packages[''].dependencies, pkg.dependencies);
  assert.deepEqual(lock.packages[''].devDependencies, pkg.devDependencies);
  const requireInstalled = createRequire(manifest);
  for (const name of ['ali-oss', '@aws-sdk/client-s3']) {
    assert.ok(Object.hasOwn(pkg.dependencies, name), `缺少运行依赖 ${name}`);
    assert.ok(lock.packages[`node_modules/${name}`], `shrinkwrap 缺少 ${name}`);
    assert.ok(
      requireInstalled.resolve(name).startsWith(modules + path.sep),
      `安装包无法解析 ${name}`,
    );
    requireInstalled(name);
  }
  for (const name of ['cos-nodejs-sdk-v5', 'qiniu']) {
    assert.ok(
      !Object.hasOwn(pkg.dependencies, name),
      `安装包仍依赖旧 SDK ${name}`,
    );
    assert.ok(
      Object.keys(lock.packages).every(
        (key) => !key.endsWith(`node_modules/${name}`),
      ),
      `shrinkwrap 仍包含旧 SDK ${name}`,
    );
  }

  for (const name of ['cdn', 'cdn-cli']) {
    const shim = process.platform === 'win32' ? name + '.cmd' : name;
    assert.ok(
      fs.existsSync(path.join(modules, '.bin', shim)),
      `安装包未生成命令 ${name}`,
    );
  }
  assert.equal(cdn('cdn', '--version').trim(), pkg.version);
  fs.mkdirSync(path.join(dir, 'dist'));
  fs.writeFileSync(path.join(dir, 'dist/app.js'), 'console.log("test");\n');
  for (const name of ['app.js.map', 'index.html']) {
    fs.writeFileSync(path.join(dir, 'dist', name), '');
  }
  for (const format of ['js', 'yaml']) {
    cdn('cdn-cli', 'init', '--format', format);
    const config = path.join(dir, 'cdn.config.' + format);
    assert.ok(fs.existsSync(config));
    const preview = cdn('cdn', 'deploy', 'production', '--dry-run');
    assert.match(preview, /app\.js.*\n.*index\.html.*no-cache/);
    assert.doesNotMatch(preview, /app\.js\.map/);
    assert.match(preview, /预览完成/);
    for (const name of ['testing', 'aws', 'r2', 'minio', 'tos']) {
      assert.match(cdn('cdn', 'deploy', name, '--dry-run'), /预览完成/);
    }
    assert.throws(
      () => cdn('cdn', 'deploy', 'debug', '--dry-run'),
      (error) =>
        error.status === 1 && /未配置 environments\.debug/.test(error.stderr),
    );
    fs.unlinkSync(config);
  }

  await verifyOss(requireInstalled);
  await verifyS3();
  console.log('npm 安装包验证通过', pkg.version, process.version);
}

main()
  .finally(() => fs.rmSync(dir, { recursive: true, force: true }))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
