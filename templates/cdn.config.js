module.exports = {
  concurrency: 10,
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
  // 正式上传时，其他必填项留空或省略会读取同名环境变量。密钥建议从环境变量传入。
  environments: {
    production: {
      type: 'aliyun',
      bucket: '', // 必填，OSS 存储桶名称
      region: '', // 必填，桶所在地域，例如 oss-cn-hangzhou
      accessKeyId: '', // 必填，阿里云访问密钥 ID
      accessKeySecret: '', // 必填，与 accessKeyId 配对的访问密钥
    },
    testing: {
      type: 'qiniu',
      overwrite: false, // 同名文件默认只新增。需要更新 index.html 时设为 true
      bucket: '', // 必填，七牛云存储空间名称
      accessKey: '', // 必填，标识账户的 AccessKey
      secretKey: '', // 必填，用于签发上传凭证的 SecretKey
    },
    development: {
      type: 'tencent',
      bucket: '', // 必填，含 APPID 的完整桶名，例如 my-site-1250000000
      region: '', // 必填，桶所在地域，例如 ap-shanghai
      secretId: '', // 必填，腾讯云 API 密钥 ID
      secretKey: '', // 必填，与 secretId 配对的 API 密钥
    },
    debug: { type: 'debug', domain: 'https://example.com' },
  },
};
