import { readConfig } from './config-file';
import type { Config, DeployOptions, Rule, Storage } from './types';

function resolveStorage(
  name: string,
  raw: Config['environments'][string],
  preview: boolean,
): Storage | undefined {
  const { type } = raw;
  if (!['aliyun', 'qiniu', 'tencent', 'debug'].includes(type)) {
    const problem = type ? `无效值 ${type}` : '必填';
    throw new Error(
      `environments.${name}.type（${problem}）请选择存储服务 aliyun、qiniu、tencent 或本地预览 debug`,
    );
  }
  if (
    type === 'qiniu' &&
    raw.overwrite !== undefined &&
    typeof raw.overwrite !== 'boolean'
  ) {
    throw new Error(`environments.${name}.overwrite 必须为布尔值`);
  }
  if (preview || type === 'debug') return;

  const missing: string[] = [];
  function required(key: string, description: string): string {
    const input = raw[key];
    const value = input == null || input === '' ? process.env[key] : input;
    if (typeof value === 'string' && value.trim()) return value;
    missing.push(`  environments.${name}.${key}（${description}）`);
    return '';
  }

  let storage: Storage;
  switch (type) {
    case 'aliyun':
      storage = {
        type,
        bucket: required('bucket', 'OSS 存储桶名称'),
        region: required('region', '存储桶所在地域，例如 oss-cn-hangzhou'),
        accessKeyId: required('accessKeyId', '阿里云访问密钥 ID'),
        accessKeySecret: required('accessKeySecret', '与该 ID 配对的访问密钥'),
      };
      break;
    case 'qiniu':
      storage = {
        type,
        overwrite: raw.overwrite ?? false,
        bucket: required('bucket', '七牛云存储空间名称'),
        accessKey: required('accessKey', '七牛云 AccessKey，标识账户'),
        secretKey: required('secretKey', '七牛云 SecretKey，用于签发上传凭证'),
      };
      break;
    case 'tencent':
      storage = {
        type,
        bucket: required(
          'bucket',
          '含 APPID 的完整桶名，例如 my-site-1250000000',
        ),
        region: required('region', '存储桶所在地域，例如 ap-shanghai'),
        secretId: required('secretId', '腾讯云 API 密钥 ID'),
        secretKey: required('secretKey', '与该 ID 配对的 API 密钥'),
      };
      break;
  }
  if (missing.length) {
    throw new Error(
      `以下必填字段需要非空字符串，可在配置中填写或设置同名环境变量\n${missing.join(
        '\n',
      )}`,
    );
  }
  return storage;
}

function validateRule(rule: Rule, index: number) {
  for (const key of ['from', 'to'] as const) {
    if (typeof rule?.[key] !== 'string' || !rule[key].trim()) {
      const meaning =
        key === 'from' ? '本地目录、文件或 glob' : '远端目录前缀，根目录填 .';
      throw new Error(`rules[${index}].${key} 为必填字段，请填写${meaning}`);
    }
  }
  if (rule.optional !== undefined && typeof rule.optional !== 'boolean') {
    throw new Error(`rules[${index}].optional 必须为布尔值`);
  }
  for (const key of ['ignore', 'lastUpload', 'noCache'] as const) {
    const patterns = rule[key];
    if (patterns == null) continue;
    if (
      !Array.isArray(patterns) ||
      patterns.some((p) => typeof p !== 'string' || !p.trim())
    ) {
      throw new Error(`rules[${index}].${key} 必须是非空字符串组成的数组`);
    }
  }
}

export async function loadConfig(name: string, options: DeployOptions = {}) {
  const { filename, config } = await readConfig();
  if (!Array.isArray(config?.rules) || !config.rules.length) {
    throw new Error(
      `${filename} 中 rules 必填，至少需要一条包含 from 和 to 的上传规则`,
    );
  }
  config.rules.forEach(validateRule);
  if (
    !config.environments ||
    typeof config.environments !== 'object' ||
    Array.isArray(config.environments)
  ) {
    throw new Error(`${filename} 中 environments 必填，请按环境名配置存储服务`);
  }
  const raw = config.environments[name];
  if (
    !raw ||
    !Object.prototype.hasOwnProperty.call(config.environments, name)
  ) {
    throw new Error(
      `${filename} 中未配置 environments.${name}，请检查 deploy 使用的环境名`,
    );
  }

  const concurrency = options.concurrency ?? config.concurrency ?? 10;
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
    throw new Error('concurrency 必须是正整数');
  }
  const domain = raw.domain || process.env.domain || '';
  if (typeof domain !== 'string')
    throw new Error(`环境 ${name} 的 domain 必须是字符串`);
  return {
    filename,
    rules: config.rules,
    target: raw.type,
    storage: resolveStorage(name, raw, options.dryRun ?? false),
    domain: domain.replace(/\/+$/, ''),
    concurrency,
  };
}
