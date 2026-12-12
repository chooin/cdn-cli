import type { Config, Storage, Target } from './types';

const legacyCredentials = {
  accessKey: 'accessKeyId',
  secretId: 'accessKeyId',
  accessKeySecret: 'secretAccessKey',
  secretKey: 'secretAccessKey',
};

function normalizeEndpoint(value: unknown, type: Target, prefix: string) {
  if (value === undefined) return;
  if (type === 'aliyun') {
    // OSS SDK 会忽略 URL 中的路径，且显式协议优先于 secure，须在此校验。
    if (
      typeof value === 'string' &&
      /^(?:https:\/\/)?(?:[a-z0-9-]+\.)+[a-z0-9-]+\.?(?::\d+)?\/?$/i.test(value)
    ) {
      const address = /^https:\/\//i.test(value) ? value : 'https://' + value;
      if (URL.canParse(address)) return new URL(address).origin;
    }
    throw new Error(
      `${prefix}.endpoint 请填写 OSS 的 HTTPS 地址或域名，不要包含路径、凭据、查询参数或片段`,
    );
  }
  // URL 解析会容许空凭据、空查询或额外的斜杠，先检查原始地址。
  if (
    typeof value !== 'string' ||
    !/^https?:\/\/[^/?#\\@\s]+(?:\/[^?#\\\s]*)?$/i.test(value) ||
    !URL.canParse(value)
  ) {
    throw new Error(
      `${prefix}.endpoint 必须是带主机的 HTTP 或 HTTPS 地址，且不能包含凭据、查询参数或片段`,
    );
  }
  return value;
}

function ossAddress(host: string, prefix: string) {
  const cname = !host.endsWith('.aliyuncs.com');
  const match =
    /^oss-([a-z0-9-]+)\.aliyuncs\.com$/.exec(host) ??
    /^([a-z0-9-]+)\.oss\.aliyuncs\.com$/.exec(host);
  if (!cname && !match && host !== 'oss.aliyuncs.com') {
    throw new Error(`${prefix}.endpoint 请填写不含桶名的 OSS 服务域名`);
  }
  // 内网后缀不参与签名。加速端点和自定义域名不携带桶的地域。
  const id = match?.[1].replace(/-internal$/, '');
  const region = id && /^[a-z]{2}-/.test(id) ? 'oss-' + id : undefined;
  return { cname, region };
}

// 只从已知服务的主机名提取签名地域，任意自建域名和路径都不参与猜测。
function s3Region(host: string): string {
  if (host.endsWith('.r2.cloudflarestorage.com')) return 'auto';
  const regionalEndpoints = [
    /^tos-s3-([a-z0-9-]+)\.i?volces\.(?:com|cn)$/,
    /^cos\.([a-z0-9-]+)\.myqcloud\.com$/,
    /^s3\.([a-z0-9-]+)\.qiniucs\.com$/,
    /^s3[.-](?:dualstack\.)?([a-z0-9-]+-\d+)\.amazonaws\.com(?:\.cn)?$/,
  ];
  for (const pattern of regionalEndpoints) {
    const match = host.match(pattern);
    if (match) return match[1];
  }
  return 'us-east-1';
}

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

  const { forcePathStyle, overwrite, requestTimeoutMs } = raw;
  const endpoint = normalizeEndpoint(raw.endpoint, type, prefix);
  const host = endpoint ? new URL(endpoint).hostname.replace(/\.$/, '') : '';
  if (type === 'aliyun') {
    for (const [key, value] of Object.entries({ forcePathStyle, overwrite })) {
      if (value !== undefined) {
        throw new Error(`${prefix}.${key} 仅适用于 s3`);
      }
    }
  }
  if (forcePathStyle !== undefined && typeof forcePathStyle !== 'boolean') {
    throw new Error(`${prefix}.forcePathStyle 必须为布尔值`);
  }
  if (overwrite !== undefined && typeof overwrite !== 'boolean') {
    throw new Error(`${prefix}.overwrite 必须为布尔值`);
  }
  if (
    requestTimeoutMs !== undefined &&
    (typeof requestTimeoutMs !== 'number' ||
      !Number.isInteger(requestTimeoutMs) ||
      requestTimeoutMs < 1 ||
      requestTimeoutMs > 2_147_483_647)
  ) {
    throw new Error(
      `${prefix}.requestTimeoutMs 必须是 1 到 2147483647 之间的整数`,
    );
  }
  if (raw.region != null && typeof raw.region !== 'string') {
    throw new Error(`${prefix}.region 必须为字符串`);
  }
  const oss =
    type === 'aliyun' && endpoint ? ossAddress(host, prefix) : undefined;
  const explicitRegion = raw.region?.trim();
  if (
    oss?.region &&
    explicitRegion &&
    explicitRegion.replace(/-internal$/, '') !== oss.region
  ) {
    throw new Error(
      `${prefix}.region 与 endpoint 的地域不一致，请删除 region 或核对地址`,
    );
  }
  if (preview) return;
  if (
    type === 's3' &&
    /(?:^|\.)account_id\.r2\.cloudflarestorage\.com$/.test(host)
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

  const configuredRegion =
    oss?.region || explicitRegion || process.env.region?.trim();
  const region = configuredRegion || (type === 's3' ? s3Region(host) : '');
  if (!region) {
    missing.push(
      oss
        ? `  ${prefix}.region（无法从 endpoint 推断，请填写桶所在地域，例如 oss-cn-shanghai）`
        : `  ${prefix}.endpoint（请填写 OSS 地址，也可使用 region 指定地域）`,
    );
  }
  if (type === 'aliyun' && /^oss-accelerate(?:-|$)/.test(region)) {
    throw new Error(
      `${prefix}.region 请填写桶的实际地域，例如 oss-cn-hangzhou，不能使用加速域名`,
    );
  }
  const credentials = {
    bucket: required('bucket', '存储桶名称'),
    region,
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
  if (type === 'aliyun') {
    return {
      type,
      ...credentials,
      ...(oss && { endpoint, cname: oss.cname }),
      ...(requestTimeoutMs !== undefined && { requestTimeoutMs }),
    };
  }

  return {
    type,
    ...credentials,
    endpoint,
    forcePathStyle,
    overwrite,
    requestTimeoutMs,
  };
}
