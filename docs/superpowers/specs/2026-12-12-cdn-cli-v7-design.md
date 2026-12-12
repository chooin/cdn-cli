# cdn-cli v7 发布设计

同一套发布规则适用于阿里云 OSS 和 S3 兼容服务。CLI 在上传前检查配置与目标路径。

## 接入方式

阿里云使用 `ali-oss` 的 HTTPS 和原生 OSS V4 签名。腾讯云 COS、七牛云 Kodo、AWS S3、Cloudflare R2、MinIO 等通过 `@aws-sdk/client-s3` 的 PutObject 和 AWS SigV4 接入。移除腾讯云和七牛云专用 SDK。每次正式发布只加载目标 SDK，两个批次共用一个客户端。S3 上传器在单个请求结束时关闭文件流，在发布结束时销毁客户端。

全用 S3 会改变阿里云原生签名和接入地址。保留三家原生 SDK 再加 S3 则需要维护四套上传代码。选择两种协议可保留 OSS V4，也让 S3 兼容服务共用实现。

## 命令与配置

保留 `cdn init`、`cdn deploy <环境>`、`--dry-run`、`--concurrency` 和 JS、YAML 配置。取消 `debug` 目标类型和模板环境。本地预览统一使用 `cdn deploy <环境> --dry-run`，旧配置给出迁移说明。Node.js 最低版本升至 20，更新包声明、开发版本和 CI。随 npm 包发布 `npm-shrinkwrap.json`，锁定已在 Node.js 20 验证过的运行时依赖。版本号为 7.0.0，更新文档及两份模板，不自动改写用户配置。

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
  staging:
    type: s3
    bucket: my-site-1250000000
    region: ap-shanghai
    endpoint: https://cos.ap-shanghai.myqcloud.com
```

- 正式上传需要 `bucket`、`region`、`accessKeyId`、`secretAccessKey`。显式值优先，留空读取同名环境变量。阿里云适配器将 `secretAccessKey` 映射到 SDK 的 `accessKeySecret`。
- S3 的 `endpoint` 省略时使用 AWS 的区域地址。其他服务填写其 S3 地址。`forcePathStyle` 默认关闭，自建服务可开启。可选 `domain` 只用于输出链接。
- 只解析选中环境。旧类型 `tencent`、`qiniu` 和旧密钥字段给出迁移提示，不做静默转换。错误提示只列出字段与修正方式，不输出凭证内容。
- S3 默认允许覆盖。显式 `overwrite: false` 时每个 PUT 都发送 `If-None-Match: *`。服务端拒绝就报告失败，不降级重试。该保护依赖服务端执行条件写入，无法保证忽略请求头的服务拒绝覆盖。七牛迁移须核对 S3 空间名、地域和端点，原先只新增文件的用户须先确认服务端支持再使用此选项。OSS 保留原生覆盖行为，不接受 S3 专用选项。

## 发布流程

1. 配置读取、规则校验与存储参数解析分开。预览校验规则、类型和选项格式，跳过凭证要求，不创建客户端。
2. 文件扫描沿用现有的 glob 基准路径、忽略规则、符号链接边界、必需规则和冲突检测。生成普通文件和延后上传文件两个批次，预览与正式发布使用同一份清单和顺序。全部检查通过后再创建上传器。
3. 调度器按并发上限执行。普通文件全部成功后才启动延后批次。首次失败后停止分配，等待已开始的任务结束，报告对象路径和原因并以非零状态退出。已上传文件不回滚。
4. 上传器只处理单个对象。两种协议都保留目标键，对 `noCache` 文件发送 `Cache-Control: no-cache`。S3 按扩展名设置 Content-Type，未知格式用 `application/octet-stream`，流式上传并提供准确的长度。兼容端点避免可选校验导致的分块编码。

## 验收

- 测试配置迁移、环境变量优先级、无密钥预览、跨规则冲突、并发上限、上传失败与入口文件顺序。
- 用测试密钥运行真实 SDK。OSS 在网络发送前检查 HTTPS、OSS4-HMAC-SHA256 和地域。S3 通过本地 HTTP 服务检查签名范围、键名、文件内容、MIME、缓存头、条件写入、空文件和错误响应。
- 更新 CI，在 Node.js 20、22、24 上运行构建、测试与 npm 安装包验证，覆盖 Linux 和 Windows。验证安装后的两个命令和 JS、YAML 模板。
- 本地测试不使用生产凭证，不证明各云厂商均已实测。此次不含实际发布、删除远端对象、刷新 CDN、分片上传或其他协议。

## 接口参考

参考[阿里云 OSS V4 升级说明](https://help.aliyun.com/zh/oss/developer-reference/guidelines-for-upgrading-v1-signatures-to-v4-signatures/)、[S3 PutObject](https://docs.aws.amazon.com/AmazonS3/latest/API/API_PutObject.html)、[腾讯云 COS 接入配置](https://cloud.tencent.com/document/practice/436/41284)和[七牛云 S3 服务域名](https://developer.qiniu.com/kodo/4088/s3-access-domainname)。

## 四个 S3 服务示例

JS 和 YAML 模板都提供 `aws`、`r2`、`minio`、`tos`。这些是可重命名的环境，均复用 `type: s3`。直接运行 `cdn deploy <环境名> --dry-run` 可预览文件，正式发布前填写桶名、凭证和对应地域。R2 需要把账户 ID 占位符替换为实际值，未替换时禁止上传。MinIO 使用本地路径式地址，TOS 使用地域对应的公网 S3 地址。测试用 SDK 构造完整的签名请求并在传输前截获，校验域名、对象路径和签名地域，全程不连接云端。
