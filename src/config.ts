import { readConfig } from './config-file';
import { defaultRetry } from './retry';
import { resolveStorage } from './storage';
import type { DeployOptions, Rule } from './types';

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
  const retry = options.retry ?? config.retry ?? defaultRetry;
  if (!Number.isSafeInteger(retry) || retry < 0) {
    throw new Error('retry 必须是非负整数');
  }
  const domain = raw.domain || process.env.domain || '';
  if (typeof domain !== 'string')
    throw new Error(`环境 ${name} 的 domain 必须是字符串`);
  return {
    filename,
    rules: config.rules,
    storage: resolveStorage(name, raw, options.dryRun ?? false),
    domain: domain.replace(/\/+$/, ''),
    concurrency,
    retry,
  };
}
