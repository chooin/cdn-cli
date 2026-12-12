# cdn-cli

[![npm](https://img.shields.io/npm/v/cdn-cli.svg)](https://www.npmjs.com/package/cdn-cli)
![Node.js 16+](https://img.shields.io/badge/node-%3E%3D16-43853d)

把构建产物上传到阿里云 OSS、腾讯云 COS 或七牛云 Kodo。可以先发布 JS 和 CSS，再更新引用它们的 HTML。工具只上传文件，不删除远端资源，也不刷新 CDN 缓存。

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="./docs/deploy.svg#still">
  <img src="./docs/deploy.svg" alt="运行 cdn deploy production，先上传 JS 和 CSS，最后上传 index.html">
</picture>

## 快速开始

在项目根目录生成[带注释的 YAML 模板](./templates/cdn.config.yaml)。

```sh
npx cdn-cli init --format yaml
```

编辑 `cdn.config.yaml`。下面以阿里云 OSS 为例，把 `dist/` 下的文件上传到存储桶根目录。OSS 上传默认使用 HTTPS 和 V4 签名。请替换桶名和地域，密钥通过环境变量传入。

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
    region: oss-cn-hangzhou
```

```sh
# 构建后先核对路径和顺序，无需密钥
npx cdn-cli deploy production --dry-run

# 在终端或 CI 中设置 accessKeyId 和 accessKeySecret 后再发布
npx cdn-cli deploy production
```

`init --format yml` 生成 `cdn.config.yml`。不传 `--format` 时仍生成 [JS 模板](./templates/cdn.config.js)，普通项目用 `.js`，ES 模块项目用 `.cjs`。也支持用 `cdn.config.mjs` 搭配 `export default`。当前目录只保留一份配置。

## 必填字段

| 字段                         | 填写说明                                                                                    |
| ---------------------------- | ------------------------------------------------------------------------------------------- |
| `rules`                      | 上传规则数组，至少一条。每条都要填写 `from` 和 `to`。                                       |
| `rules[].from`               | 本地目录、文件或 glob。相对路径从运行命令的目录开始计算。                                   |
| `rules[].to`                 | 远端目录前缀。`.` 表示根目录，填 `assets` 会将 `dist/js/app.js` 上传到 `assets/js/app.js`。 |
| `environments`               | 按环境名组织的配置。名称自定，例如 `production` 对应 `deploy production`。                  |
| `environments.<环境名>.type` | 存储服务，选 `aliyun`、`tencent` 或 `qiniu`。`debug` 只做本地预览。                         |

### 正式上传时必填

只需配置目标环境。下表字段可写在该环境的 `type` 旁边，**留空或省略时读取同名环境变量**。例如 `accessKeyId` 对应 `process.env.accessKeyId`。建议把密钥放在 CI 的密钥管理中。

| 服务        | `bucket` 上传目标                                                                                    | `region` 所在地域    | 访问凭证                                              |
| ----------- | ---------------------------------------------------------------------------------------------------- | -------------------- | ----------------------------------------------------- |
| 阿里云 OSS  | 存储桶名                                                                                             | 如 `oss-cn-hangzhou` | `accessKeyId` 为密钥 ID，`accessKeySecret` 为配对密钥 |
| 腾讯云 COS  | [含 APPID 的完整桶名](https://cloud.tencent.com/document/product/436/56390)，如 `my-site-1250000000` | 如 `ap-shanghai`     | `secretId` 为 API 密钥 ID，`secretKey` 为配对密钥     |
| 七牛云 Kodo | 存储空间名                                                                                           | 无需填写             | `accessKey` 标识账户，`secretKey` 用于签发上传凭证    |

七牛云默认只新增文件。同名文件返回 614 时，如果需要重复发布 `index.html`，可在该环境的 `type: qiniu` 旁设置 **`overwrite: true`**。这会允许覆盖该环境本次发布的所有同名对象。每个文件开始上传时才签发[限定目标路径的凭证](https://developer.qiniu.com/kodo/manual/put-policy)。

## 可选字段

YAML 中以 `*` 开头的匹配模式需要加引号，例如 `'**/*.html'`。

- 每条规则的 `ignore`、`lastUpload` 和 `noCache` 都是字符串数组，留空等同于 `[]`。可按源目录或工作目录写路径，例如 `index.html` 和 `./dist/index.html` 都能匹配 `dist/index.html`。
- `ignore` 跳过匹配项，`lastUpload` 等所有普通文件上传成功后再上传匹配项。每条规则默认至少要选中一个文件，只有允许缺失的规则才设置 `optional: true`。
- `noCache` 为 OSS 和 COS 对象设置 [`Cache-Control: no-cache`](https://developer.mozilla.org/zh-CN/docs/Web/HTTP/Reference/Headers/Cache-Control)，复用缓存前需重新验证。七牛云不设置此响应头。
- 顶层 `concurrency` 为并发文件数，默认 10，可用 `--concurrency 5` 临时覆盖。环境中的 `domain` 只影响日志显示的地址。

配置文件、`node_modules` 和指向源目录外的符号链接会被跳过。通配符默认不包含隐藏文件，如需发布 `.well-known`，可单独配置 `from: dist/.well-known` 和 `to: .well-known`。

目标路径冲突、必需规则为空或所有规则都为空时，会在上传前终止。上传失败时命令以非零状态码退出，已上传的文件不会回滚。

## 从 5.x 升级

6.x 按 glob 的公共源目录计算远端路径，修正了嵌套通配符和花括号可能导致的路径偏移。以 `dist/js/app.js` 为例，原来 `to: static` 的配置可按下表迁移。升级后请先用 `--dry-run` 核对目标地址。

| `from`                        | 5.x 目标                | 6.x 目标           | 保持原地址的 `to` |
| ----------------------------- | ----------------------- | ------------------ | ----------------- |
| `dist` 或 `dist/**`           | `static/js/app.js`      | `static/js/app.js` | `static`          |
| `dist/**/*.js` 或 `dist/**/*` | `static/dist/js/app.js` | `static/js/app.js` | `static/dist`     |
| `./dist/js/*.js`              | `static/dist/js/app.js` | `static/app.js`    | `static/dist/js`  |
