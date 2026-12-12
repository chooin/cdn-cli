import type { Config, Storage } from './types';

const legacyCredentials = {
  accessKey: 'accessKeyId',
  secretId: 'accessKeyId',
  accessKeySecret: 'secretAccessKey',
  secretKey: 'secretAccessKey',
};

function storageTypeHint(type: unknown) {
  switch (type) {
    case 'qiniu':
      return '请改用 type: s3，核对 S3 空间名（bucket）、region 和 endpoint。S3 默认允许覆盖';
    case 'tencent':
      return '请改用 type: s3，填写对应地域的 COS S3 endpoint';
    case 'debug':
      return '请选择 aliyun 或 s3，预览时使用 --dry-run';
    default:
      return '请选择存储服务 aliyun 或 s3';
  }
}

export function resolveStorage(
  name: string,
  raw: Config['environments'][string],
  preview: boolean,
): Storage | undefined {
  const prefix = `environments.${name}`;
  const { type } = raw;
  if (type !== 'aliyun' && type !== 's3') {
    const problem = type ? '无效值' : '必填';
    throw new Error(`${prefix}.type（${problem}）${storageTypeHint(type)}`);
  }
  for (const [key, replacement] of Object.entries(legacyCredentials)) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) {
      throw new Error(`${prefix}.${key} 已停用，请改用 ${replacement}`);
    }
  }

  const { endpoint, forcePathStyle, overwrite } = raw;
  if (type === 'aliyun') {
    for (const [key, value] of Object.entries({
      endpoint,
      forcePathStyle,
      overwrite,
    })) {
      if (value !== undefined) {
        throw new Error(`${prefix}.${key} 仅适用于 s3`);
      }
    }
  }
  // URL 解析会容许空凭据、空查询或额外的斜杠，先检查原始地址。
  if (
    endpoint !== undefined &&
    (typeof endpoint !== 'string' ||
      !/^https?:\/\/[^/?#\\@\s]+(?:\/[^?#\\\s]*)?$/i.test(endpoint) ||
      !URL.canParse(endpoint))
  ) {
    throw new Error(
      `${prefix}.endpoint 必须是带主机的 HTTP 或 HTTPS 地址，且不能包含凭据、查询参数或片段`,
    );
  }
  if (forcePathStyle !== undefined && typeof forcePathStyle !== 'boolean') {
    throw new Error(`${prefix}.forcePathStyle 必须为布尔值`);
  }
  if (overwrite !== undefined && typeof overwrite !== 'boolean') {
    throw new Error(`${prefix}.overwrite 必须为布尔值`);
  }
  if (preview) return;
  if (
    endpoint &&
    /(?:^|\.)account_id\.r2\.cloudflarestorage\.com\.?$/.test(
      new URL(endpoint).hostname,
    )
  ) {
    throw new Error(
      `${prefix}.endpoint 请将 ACCOUNT_ID 替换为 Cloudflare 账户 ID`,
    );
  }

  const missing: string[] = [];
  function required(key: string, description: string): string {
    const input = raw[key];
    const value =
      input == null || (typeof input === 'string' && !input.trim())
        ? process.env[key]
        : input;
    if (typeof value === 'string' && value.trim()) return value;
    missing.push(`  ${prefix}.${key}（${description}）`);
    return '';
  }

  const credentials = {
    bucket: required('bucket', '存储桶名称'),
    region: required('region', '存储桶所在地域'),
    accessKeyId: required('accessKeyId', '访问密钥 ID'),
    secretAccessKey: required('secretAccessKey', '与该 ID 配对的访问密钥'),
  };
  if (!credentials.secretAccessKey && process.env.accessKeySecret?.trim()) {
    throw new Error('环境变量 accessKeySecret 已停用，请改用 secretAccessKey');
  }
  if (missing.length) {
    throw new Error(
      `以下必填字段需要非空字符串，可在配置中填写或设置同名环境变量\n${missing.join(
        '\n',
      )}`,
    );
  }
  if (type === 'aliyun') return { type, ...credentials };

  return { type, ...credentials, endpoint, forcePathStyle, overwrite };
}
