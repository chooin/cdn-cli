module.exports = {
  concurrency: 10,
  retry: 2, // 每个文件的最大重试次数，设为 0 关闭重试
  // 必填，至少一条上传规则。
  rules: [
    {
      from: 'dist', // 必填，本地目录、文件或 glob
      to: '.', // 必填，远端目录前缀，. 表示存储桶根目录
      optional: false, // 仅当这条规则允许没有文件时才改为 true
      ignore: ['**/*.map'],
      noCache: ['**/*.html'],
      lastUpload: ['**/*.html'],
    },
  ],
  // 必填，环境名对应 deploy 后的参数。每个环境都要指定 type。
  // 用 cdn deploy <环境名> --dry-run 预览。domain 可选，仅用于显示资源地址。
  // 正式上传时，其他必填项留空或省略会读取同名环境变量。密钥建议从环境变量传入。
  environments: {
    production: {
      type: 'aliyun',
      bucket: '', // 必填，OSS 存储桶名称
      endpoint: 'https://oss-cn-hangzhou.aliyuncs.com', // 替换为桶所在地域的 OSS 服务地址，不含桶名
      // 公网、内网和双栈地址自动推断地域。加速或自定义域名需补充 region。
      // requestTimeoutMs: 300000, // 可选，OSS 默认 60000 毫秒，大文件可调长
      accessKeyId: '', // 必填，阿里云访问密钥 ID
      secretAccessKey: '', // 必填，与 accessKeyId 配对的访问密钥
    },
    testing: {
      type: 's3',
      bucket: '', // 必填，S3 存储桶名称
      // 可选，region 按端点推断，未识别时用 us-east-1
      accessKeyId: '', // 必填，访问密钥 ID
      secretAccessKey: '', // 必填，与 accessKeyId 配对的访问密钥
      // endpoint: 'http://127.0.0.1:9000', // 可选，省略时使用 AWS S3 区域地址
      // forcePathStyle: true, // 可选，自建服务需要路径式寻址时开启
      // overwrite: false, // 可选，服务支持条件写入时阻止覆盖
      // requestTimeoutMs: 300000, // 可选，每次 PUT 的超时毫秒数
    },
    aws: {
      type: 's3',
      // 桶不在 us-east-1 时，用 region 指定实际地域
      bucket: '', // 填写桶名
    },
    r2: {
      type: 's3',
      endpoint: 'https://ACCOUNT_ID.r2.cloudflarestorage.com', // 将 ACCOUNT_ID 替换为 Cloudflare 账户 ID
      bucket: '', // 填写 R2 桶名
    },
    minio: {
      type: 's3',
      // 部署地域不是 us-east-1 时，用 region 指定实际地域
      endpoint: 'http://127.0.0.1:9000', // 按部署填写地址
      forcePathStyle: true,
      bucket: '', // 填写桶名
    },
    tos: {
      type: 's3',
      endpoint: 'https://tos-s3-cn-beijing.volces.com', // 使用该地域的 S3 地址
      bucket: '', // 填写桶名
    },
  },
};
