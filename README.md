# cdn-cli

[![npm](https://img.shields.io/npm/v/cdn-cli.svg)](https://www.npmjs.com/package/cdn-cli)
![Node.js 20+](https://img.shields.io/badge/node-%3E%3D20-43853d)

将构建产物上传到阿里云 OSS 或 S3 兼容对象存储，支持先发布 JS、CSS 等资源，再更新引用它们的 HTML。工具只上传文件，不删除远端对象，也不刷新 CDN 缓存。

v7 要求 Node.js 20 或更高版本，建议使用 Node.js 22 或 24。当前锁定的 AWS SDK 已在 Node.js 20 上验证。使用忽略 `npm-shrinkwrap.json` 的包管理器时，可能会装到要求更高 Node.js 版本的依赖。[npm 12 发布说明](https://github.com/npm/cli/releases/tag/v12.0.0)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="./docs/deploy.svg#still">
  <img src="./docs/deploy.svg" alt="运行 cdn deploy production，先上传 JS 和 CSS，最后上传 index.html">
</picture>

## 快速开始

在项目根目录生成配置。包提供 `cdn` 和 `cdn-cli` 两个命令，下面用 `npx cdn-cli` 调用。

```sh
npx cdn-cli init --format yaml
```

编辑 `cdn.config.yaml`，把 `bucket` 和 `endpoint` 换成实际桶名和服务地址。下面两个环境都能从地址推断地域，会把 `dist/` 下的文件上传到桶的根目录。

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
  staging:
    type: s3
    bucket: my-site-1250000000
    endpoint: https://cos.ap-shanghai.myqcloud.com
```

```sh
# 构建后核对文件、目标路径和上传顺序，无需密钥
npx cdn-cli deploy production --dry-run
npx cdn-cli deploy staging --dry-run

# 设置 accessKeyId 和 secretAccessKey 后正式发布
npx cdn-cli deploy production
```

`--dry-run` 在本地检查规则与所选环境的选项，预览期间无需连接对象存储。正式发布可用 `--concurrency 5` 临时调整并发数。

`init` 默认生成 `cdn.config.js`，在 ES 模块项目中生成 `cdn.config.cjs`。也支持 `--format yml` 生成 `cdn.config.yml`，或手写以 `export default` 导出配置的 `cdn.config.mjs`。当前目录只保留一份配置。 [JS 模板](./templates/cdn.config.js) · [YAML 模板](./templates/cdn.config.yaml)

## 存储环境

`environments` 按名称配置目标，名称对应 `deploy` 参数。CLI 只校验选中的环境，`type` 必填，选择 `aliyun` 或 `s3`。

正式上传需要 `bucket`、`accessKeyId` 和 `secretAccessKey`。这三个字段优先读取配置，留空或省略时读取同名环境变量。建议通过终端或 CI 密钥管理提供密钥。`endpoint` 决定上传地址，`domain` 只影响日志显示，可通过同名环境变量设置。

### 阿里云 OSS

`type: aliyun` 使用 HTTPS 和 [OSS V4 签名](https://help.aliyun.com/zh/oss/developer-reference/guidelines-for-upgrading-v1-signatures-to-v4-signatures/)。从[地域和访问域名表](https://help.aliyun.com/zh/oss/user-guide/regions-and-endpoints)复制桶所在地域的服务地址到 `endpoint`，**不要包含桶名或文件路径**。也可只填域名，CLI 会补上 `https://`。

以上海为例，下面三种地址都可以省略 `region`。CLI 使用原地址上传，签名地域均为 `cn-shanghai`。

| 网络 | `endpoint`                                      |
| ---- | ----------------------------------------------- |
| 公网 | `https://oss-cn-shanghai.aliyuncs.com`          |
| 内网 | `https://oss-cn-shanghai-internal.aliyuncs.com` |
| 双栈 | `https://cn-shanghai.oss.aliyuncs.com`          |

能从地址推断地域时，CLI 忽略环境变量 `region`。如果配置文件中另填的 `region` 与地址冲突，预览和发布都会提示修正。

[传输加速地址](https://help.aliyun.com/zh/oss/user-guide/transfer-acceleration)和[已绑定到桶的自定义域名](https://help.aliyun.com/en/oss/developer-reference/use-custom-domain-names)无法推断地域，需在配置中补充 `region` 或设置同名环境变量。自定义域名会直接用于上传，CLI 不再拼接桶名。

```yaml
environments:
  accelerated:
    type: aliyun
    bucket: my-site
    endpoint: https://oss-accelerate.aliyuncs.com
    region: oss-cn-shanghai
```

已有配置只填 `region` 时仍可继续使用，例如 `oss-cn-shanghai` 或 `oss-cn-shanghai-internal`。

### S3 地址和上传选项

`type: s3` 使用 AWS SigV4。`region` 优先读取配置，再读取同名环境变量。两者都未指定时，CLI 从标准 S3 端点推断 AWS、腾讯云 COS、七牛云和火山引擎 TOS 的地域。R2 使用 `auto`。未指定端点或无法识别时默认 `us-east-1`。其他地域的 AWS 桶或自建服务请显式填写 `region`。

- `endpoint` 省略时使用 AWS 对应地域的地址。兼容服务需填写其 S3 地址，使用 HTTP 或 HTTPS，不能包含凭证、查询参数或片段。CLI 忽略 `AWS_ENDPOINT_URL_S3`、`AWS_ENDPOINT_URL` 和 AWS 共享配置中的端点设置。指定自定义端点时也忽略宿主机的 FIPS 和双栈端点设置。
- `forcePathStyle` 默认为 `false`，服务要求路径式寻址时设为 `true`。
- `requestTimeoutMs` 控制单次 PUT 的超时，默认 300000 毫秒（5 分钟）。连接超时为 10 秒，连接空闲超时为 60 秒。遇到超时、临时网络错误或 HTTP 408、429、500、502、503、504 时，CLI 会逐步延长等待时间，最多重试两次。每次重新读取文件并保留原有写入条件。
- `overwrite` 默认允许更新同名对象。设置 `overwrite: false` 后，每次 [PUT](https://docs.aws.amazon.com/AmazonS3/latest/API/API_PutObject.html) 都带 `If-None-Match: *`。该选项依赖服务端支持条件写入，忽略该请求头的服务仍可能覆盖。

**只新增模式下如何重复发布**　支持条件写入的端点遇到已有对象会返回 412，即使内容相同也会中止。部分成功后重跑可用新的 `to` 前缀。需要持续更新 `index.html` 等固定文件名时，请先确认允许覆盖，再移除 `overwrite: false`。CLI 不会自动跳过冲突或取消写入条件。

JS 和 YAML 模板都带有 `aws`、`r2`、`minio` 和 `tos` 环境，统一使用 `type: s3`。构建后可直接预览。

```sh
npx cdn-cli deploy aws --dry-run
npx cdn-cli deploy r2 --dry-run
npx cdn-cli deploy minio --dry-run
npx cdn-cli deploy tos --dry-run
```

正式发布前填写所选环境的 `bucket`，提供该服务的 `accessKeyId` 和 `secretAccessKey`，并核对实际端点和签名地域。R2 的 `ACCOUNT_ID` 占位符须替换后才能上传。

| S3 服务             | `region` 示例 | `endpoint` 示例                               | 填写要点                                                                                                                                                       |
| ------------------- | ------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Amazon S3           | `us-east-1`   | 省略                                          | 按存储桶填写地域。 [Amazon S3 地域与端点](https://docs.aws.amazon.com/general/latest/gr/s3.html)                                                               |
| 腾讯云 COS          | `ap-shanghai` | `https://cos.ap-shanghai.myqcloud.com`        | 桶名包含 APPID，例如 `my-site-1250000000`。 [COS 接入](https://cloud.tencent.com/document/practice/436/41284)                                                  |
| 七牛云 Kodo         | `cn-east-1`   | `https://s3.cn-east-1.qiniucs.com`            | 桶名使用空间概览中的 S3 空间名。 [七牛 S3 域名](https://developer.qiniu.com/kodo/4088/s3-access-domainname)                                                    |
| Cloudflare R2       | `auto`        | `https://ACCOUNT_ID.r2.cloudflarestorage.com` | 将 `ACCOUNT_ID` 替换为实际账户 ID。 [R2 S3 API](https://developers.cloudflare.com/r2/api/s3/api/)                                                              |
| MinIO               | `us-east-1`   | `http://127.0.0.1:9000`                       | 地址仅用于本地示例。按部署填写地址和地域，路径式寻址设 `forcePathStyle: true`。 [MinIO S3 兼容性](https://docs.min.io/aistor/developers/s3-api-compatibility/) |
| 火山引擎 TOS        | `cn-beijing`  | `https://tos-s3-cn-beijing.volces.com`        | 按桶所在地域填写 S3 端点。 [TOS 地域与端点](https://docs.volcengine.com/docs/torch-object-storage/regions-and-endpoints?lang=zh)                               |
| DigitalOcean Spaces | `us-east-1`   | `https://nyc3.digitaloceanspaces.com`         | 官方 AWS SDK 示例使用此签名地域，端点按 Space 所在区域填写。 [Spaces AWS SDK](https://docs.digitalocean.com/products/spaces/reference/aws-sdks/)               |

## 上传规则

- `rules` 至少一条，每条都要填写 `from` 和 `to`。`from` 支持目录、文件或 glob，相对路径从运行命令的目录计算。`to` 是远端前缀，`.` 表示桶的根目录。例如 `from: dist` 和 `to: assets` 会把 `dist/js/app.js` 上传到 `assets/js/app.js`。
- `ignore`、`lastUpload` 和 `noCache` 都是字符串数组，支持按源目录或项目目录匹配。YAML 中以 `*` 开头的模式需要引号，例如 `'**/*.html'`。`ignore` 跳过匹配文件，`lastUpload` 等普通文件全部成功后再上传匹配文件，`noCache` 为匹配对象设置 `Cache-Control: no-cache`。
- 每条规则默认至少匹配一个文件。规则允许为空时设 `optional: true`。顶层 `concurrency` 默认是 10。
- 扫描跳过配置文件、`node_modules` 和指向源目录外的符号链接。通配符默认排除隐藏文件，如需发布 `.well-known`，可单独配置 `from: dist/.well-known` 和 `to: .well-known`。

目标路径冲突、必需规则为空或没有待上传文件时，命令在上传前退出。上传失败会停止安排新任务，等待已开始的请求结束，并以非零状态码退出。已上传的对象不会回滚。

## 升级到 v7

同时更新配置文件和 CI 中的环境变量，再用 `--dry-run` 核对目标路径。

| 旧配置                                               | v7 写法                                                                                       |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| 阿里云 OSS `type: aliyun`，`accessKeySecret`         | 保留 `type: aliyun`，密钥改为 `secretAccessKey`。推荐用 OSS 地域级 `endpoint` 替代 `region`   |
| 腾讯云 COS `type: tencent`，`secretId` / `secretKey` | 改用 `type: s3` 和 `accessKeyId` / `secretAccessKey`，填写 COS 地域、S3 端点和带 APPID 的桶名 |
| 七牛云 Kodo `type: qiniu`，`accessKey` / `secretKey` | 改用 `type: s3` 和 `accessKeyId` / `secretAccessKey`，核对 S3 空间名、地域和端点              |
| 七牛云默认只新增文件                                 | v7 默认覆盖同名对象。需要只新增时，先确认端点支持条件写入，再设 `overwrite: false`            |
| `type: debug` 或模板中的 `debug` 环境                | 删除旧预览配置，改用 `cdn deploy <实际环境> --dry-run`                                        |

### 从 5.x 升级时的 glob 路径

6.x 起按 glob 的公共源目录计算对象路径。以 `dist/js/app.js` 和旧配置 `to: static` 为例。

| `from`                        | 5.x 目标                | 6.x 起的目标       | 保持原地址的 `to` |
| ----------------------------- | ----------------------- | ------------------ | ----------------- |
| `dist` 或 `dist/**`           | `static/js/app.js`      | `static/js/app.js` | `static`          |
| `dist/**/*.js` 或 `dist/**/*` | `static/dist/js/app.js` | `static/js/app.js` | `static/dist`     |
| `./dist/js/*.js`              | `static/dist/js/app.js` | `static/app.js`    | `static/dist/js`  |

## 开发与更新依赖

源码可用 `pnpm install --frozen-lockfile` 或 npm 9–11 的 `npm ci` 安装。更新依赖时，请保留开发依赖，用 npm 9–11 更新完整的 `npm-shrinkwrap.json`，然后同步 pnpm 锁文件。

```sh
npm install --package-lock-only --engine-strict --ignore-scripts
pnpm import
pnpm install --frozen-lockfile
npm test
npm run test:package
```

提交前核对两份锁文件。安装包验证在临时项目中检查模板、OSS 签名和本地 S3 请求，不使用真实云凭证。
