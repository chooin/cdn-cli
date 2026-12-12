# cdn-cli

[![npm](https://img.shields.io/npm/v/cdn-cli.svg)](https://www.npmjs.com/package/cdn-cli)
![Node.js 20 或 22 及以上](https://img.shields.io/badge/node-20%20%7C%7C%20%3E%3D22-43853d)

把前端构建产物上传到阿里云 OSS、Amazon S3 或 S3 兼容存储。默认模板先上传 JS、CSS 和图片，全部成功后再发布 HTML，避免新页面引用尚未上传的资源。

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="./docs/deploy.svg#still">
  <img src="./docs/deploy.svg" alt="运行 cdn deploy production，先上传 JS 和 CSS，最后上传 index.html">
</picture>

## 快速开始

建议使用 Node.js 22 或 24。以下示例适用于 cdn-cli 7.x。若 [npm 上的版本](https://www.npmjs.com/package/cdn-cli) 低于 7，请先[从源码安装](#从源码安装)。

### 1. 预览上传清单

先构建应用，再在应用根目录生成 [YAML 配置](./templates/cdn.config.yaml) 并预览。如果构建产物在其他目录，预览前把 `from: dist` 改为实际目录。

```sh
npx cdn-cli init --format yaml
npx cdn-cli deploy production --dry-run
```

预览只在本地运行，无需密钥。假设 `dist/` 下有 `app.js`、`app.js.map` 和 `index.html`，模板会跳过源映射文件，最后上传 HTML 并设置 `Cache-Control: no-cache`。

```text
[预览] dist/app.js → /app.js
[预览] dist/index.html → /index.html [no-cache]
预览完成，共 2 个文件
```

### 2. 配置存储桶

编辑 `cdn.config.yaml`，将 `bucket` 和 `endpoint` 换成实际桶名和服务地址。下面用阿里云 OSS 做生产环境，用腾讯云 COS 做测试环境。只保留需要的环境即可。

```yaml
rules:
  - from: dist
    to: '.'
    ignore: ['**/*.map']
    lastUpload: ['**/*.html']
    noCache: ['**/*.html']

environments:
  production:
    type: aliyun
    bucket: my-site
    endpoint: https://oss-cn-hangzhou.aliyuncs.com
  testing:
    type: s3
    bucket: my-site-1250000000
    endpoint: https://cos.ap-shanghai.myqcloud.com
```

### 3. 发布

在终端或 CI 中设置环境变量 `accessKeyId` 和 `secretAccessKey`，注意大小写。不要把密钥提交到仓库。

```sh
npx cdn-cli deploy production
```

`deploy` 后的名称对应 `environments` 中的一个环境。切换目标时，用 `npx cdn-cli deploy testing --dry-run` 先核对路径。预览不会验证存储桶是否存在或密钥是否有写入权限。

**默认允许覆盖同名对象。** cdn-cli 不会删除桶中的其他文件，也不会刷新 CDN 缓存。

### 上传重试（7.1.0 起）

OSS 和 S3 遇到超时（包括 HTTP 400 `RequestTimeout`）、临时网络错误或 HTTP 408、429、500、502、503、504 时，默认只对失败的文件重试 **2 次**（含首次共 3 次）。每次重试都会重新读取文件，保留缓存设置和写入条件。HTTP 403、412 等错误不会重试。

在配置文件顶层设置 `retry: 3`，或用 `npx cdn-cli deploy production --retry 3` 覆盖本次发布的重试次数。设为 `0` 可关闭重试。

遇到不可重试的错误或重试耗尽时，CLI 停止安排新任务，等待进行中的上传结束后以非零状态退出。已上传的文件不会回滚。

## 上传规则

`rules` 至少包含一条规则。每条规则用 `from` 选择本地文件，用 `to` 指定桶内的路径前缀。相对路径从运行命令的目录计算，`to: '.'` 表示桶的根目录。

以 `dist/js/app.js` 为例，目录或 glob 中的固定目录前缀会被 `to` 替换。

| `from`         | `to`     | 桶内路径           |
| -------------- | -------- | ------------------ |
| `dist`         | `.`      | `js/app.js`        |
| `dist/**/*.js` | `static` | `static/js/app.js` |
| `dist/js/*.js` | `static` | `static/app.js`    |

| 可选字段     | 示例            | 作用                           |
| ------------ | --------------- | ------------------------------ |
| `ignore`     | `['**/*.map']`  | 跳过匹配的文件                 |
| `lastUpload` | `['**/*.html']` | 等其余文件全部上传成功后再上传 |
| `noCache`    | `['**/*.html']` | 设置 `Cache-Control: no-cache` |
| `optional`   | `true`          | 允许本条规则没有匹配文件       |

匹配模式按源目录或当前工作目录解析。YAML 中以 `*` 开头的模式要加引号。顶层 `concurrency` 默认是 10，单次发布可用 `--concurrency 5` 覆盖。

- 扫描会跳过配置文件、`node_modules` 和指向源目录外的符号链接。通配符默认跳过隐藏文件。要发布 `.well-known`，可单独配置 `from: dist/.well-known` 和 `to: .well-known`。
- 不同文件指向同一个目标、必需规则未匹配文件，或所有规则都为空时，CLI 会在上传前报错退出。

## 存储环境

正式上传需要 `bucket`、`accessKeyId` 和 `secretAccessKey`。CLI 只校验选中的环境。这三个字段留空或省略时，CLI 会读取同名环境变量。`endpoint` 决定上传地址，`domain` 只影响日志中显示的资源地址，也可通过同名环境变量设置。

### 阿里云 OSS

设置 `type: aliyun`，从[地域和访问域名表](https://help.aliyun.com/zh/oss/user-guide/regions-and-endpoints)复制桶所在地域的服务地址到 `endpoint`，**不要带桶名或文件路径**。CLI 使用 HTTPS 和 [OSS V4 签名](https://help.aliyun.com/zh/oss/developer-reference/guidelines-for-upgrading-v1-signatures-to-v4-signatures/)，只填域名时会自动补上 `https://`。

以下地址都能推断出签名地域 `cn-shanghai`，无需填写 `region`。

| 网络 | `endpoint`                                      |
| ---- | ----------------------------------------------- |
| 公网 | `https://oss-cn-shanghai.aliyuncs.com`          |
| 内网 | `https://oss-cn-shanghai-internal.aliyuncs.com` |
| 双栈 | `https://cn-shanghai.oss.aliyuncs.com`          |

- 能从地址推断地域时，CLI 忽略环境变量 `region`。如果配置文件中的 `region` 与地址冲突，删除该字段或修正地址。
- 使用[传输加速](https://help.aliyun.com/zh/oss/user-guide/transfer-acceleration)或[已绑定到桶的自定义域名](https://help.aliyun.com/en/oss/developer-reference/use-custom-domain-names)时，通过配置或环境变量指定桶的实际地域，例如 `region: oss-cn-shanghai`。自定义域名不会再拼接桶名。
- 也可以省略 `endpoint`，只填 `region`，例如 `oss-cn-shanghai` 或 `oss-cn-shanghai-internal`。
- OSS 默认连接和响应超时各为 60 秒。响应计时包含上传文件的时间。如果大文件每次都在 60 秒后超时，可在对应环境中设置 `requestTimeoutMs: 300000`，将两个时限都调为 5 分钟。

### Amazon S3 和兼容服务

设置 `type: s3`，使用 AWS SigV4 签名。Amazon S3 可省略 `endpoint`，其他服务请填写对应的 S3 地址。

| 服务                                                                                                | `endpoint` 示例                               | 填写要点                                        |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------- | ----------------------------------------------- |
| [Amazon S3](https://docs.aws.amazon.com/general/latest/gr/s3.html)                                  | 省略                                          | 按桶所在地域填写 `region`                       |
| [腾讯云 COS](https://cloud.tencent.com/document/practice/436/41284)                                 | `https://cos.ap-shanghai.myqcloud.com`        | 桶名包含 APPID                                  |
| [七牛云 Kodo](https://developer.qiniu.com/kodo/4088/s3-access-domainname)                           | `https://s3.cn-east-1.qiniucs.com`            | 使用空间概览中的 S3 空间名                      |
| [Cloudflare R2](https://developers.cloudflare.com/r2/api/s3/api/)                                   | `https://ACCOUNT_ID.r2.cloudflarestorage.com` | 替换 `ACCOUNT_ID`，地域自动设为 `auto`          |
| [MinIO](https://docs.min.io/aistor/developers/s3-api-compatibility/)                                | `http://127.0.0.1:9000`                       | 本地示例，路径式寻址设 `forcePathStyle: true`   |
| [火山引擎 TOS](https://docs.volcengine.com/docs/torch-object-storage/regions-and-endpoints?lang=zh) | `https://tos-s3-cn-beijing.volces.com`        | 选择桶所在地域的 S3 端点                        |
| [DigitalOcean Spaces](https://docs.digitalocean.com/products/spaces/reference/aws-sdks/)            | `https://nyc3.digitaloceanspaces.com`         | 按 Space 所在区域选端点，签名地域用 `us-east-1` |

签名地域 `region` 依次取自配置文件、同名环境变量和端点推断结果。CLI 能识别 AWS、COS、Kodo、R2 和 TOS 的标准地域端点。无法推断时使用 `us-east-1`。

要防止覆盖，在 S3 环境中设置 `overwrite: false`。每次 [PUT](https://docs.aws.amazon.com/AmazonS3/latest/API/API_PutObject.html) 都会带上 `If-None-Match: *`。**服务端必须支持条件写入**，否则仍可能覆盖。

如果收到 **HTTP 412**，说明目标对象已存在。即使内容相同，本次上传也会中止。如果首次写入已成功但响应超时，自动重试也可能收到 412，请先核对桶内文件。重新发布时可换用新的 `to` 前缀。若要持续更新 `index.html`，需允许覆盖。

<details>
<summary>S3 寻址与超时</summary>

- `endpoint` 支持 HTTP 和 HTTPS，不能包含凭证、查询参数或片段。CLI 忽略 `AWS_ENDPOINT_URL_S3`、`AWS_ENDPOINT_URL` 和 AWS 共享配置中的端点设置。自定义端点还会忽略宿主机的 FIPS 和双栈设置。
- `forcePathStyle` 默认为 `false`，服务要求路径式寻址时设为 `true`。
- `requestTimeoutMs` 控制单次 PUT 的超时，默认 300000 毫秒（5 分钟）。连接超时为 10 秒，连接空闲超时为 60 秒。

</details>

## 配置文件

当前目录只保留一份配置。`npx cdn-cli init` 默认生成 [cdn.config.js](./templates/cdn.config.js)，在 ES 模块项目中生成 `cdn.config.cjs`。也可以用 `--format yaml` 或 `--format yml` 生成 [YAML 配置](./templates/cdn.config.yaml)，或手写以 `export default` 导出配置的 `cdn.config.mjs`。

两个模板都提供 `production`、`testing`、`aws`、`r2`、`minio` 和 `tos` 环境。安装后可使用 `cdn` 或 `cdn-cli`，两者功能相同。

## 从源码安装

在单独的目录中打包。使用 npm 9–11 时，`npm ci` 会按仓库的 `npm-shrinkwrap.json` 安装依赖，`npm pack` 会自动编译。

```sh
git clone --depth 1 https://github.com/chooin/cdn-cli.git
cd cdn-cli
npm ci --ignore-scripts
npm pack
```

将生成的 `.tgz` 文件复制到应用根目录，在该目录按实际文件名安装。

```sh
npm install --save-dev ./cdn-cli-7.1.0.tgz
npx cdn-cli --version
```

<details>
<summary>开发与更新依赖</summary>

开发时也可用 `pnpm install --frozen-lockfile`。更新依赖时保留开发依赖，使用 npm 9–11 更新完整的 `npm-shrinkwrap.json`，再同步 pnpm 锁文件。忽略 shrinkwrap 的包管理器可能安装要求更高 Node.js 版本的依赖，详见 [npm 12 发布说明](https://github.com/npm/cli/releases/tag/v12.0.0)。

```sh
npm install --package-lock-only --engine-strict --ignore-scripts
pnpm import
pnpm install --frozen-lockfile
npm test
npm run test:package
```

安装包测试在临时项目中验证命令、模板、OSS 签名和本地 S3 请求，无需真实云凭证。

</details>
