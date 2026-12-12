import { setTimeout as delay } from 'node:timers/promises';

export const defaultRetry = 2;

const transientCodes = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'EPIPE',
  'ETIMEDOUT',
  'EAI_AGAIN',
]);

export type RequestError = NodeJS.ErrnoException & {
  status?: number;
  $metadata?: { httpStatusCode?: number };
};

function retryReason(cause: unknown) {
  if (!(cause instanceof Error)) return;
  const { name, code, status, $metadata } = cause as RequestError;
  const httpStatus = $metadata?.httpStatusCode ?? status;
  if (httpStatus && httpStatus > 0) {
    // 服务端等待请求体超时时会返回 400，OSS 用 code，S3 用 name。
    if (
      httpStatus === 400 &&
      (code === 'RequestTimeout' || name === 'RequestTimeout')
    ) {
      return 'HTTP 400 RequestTimeout';
    }
    if ([408, 429, 500, 502, 503, 504].includes(httpStatus)) {
      return `HTTP ${httpStatus}`;
    }
    return;
  }
  if (code && transientCodes.has(code)) return code;
  // OSS 用 -1、-2 表示网络错误和超时，响应超时可能只保留错误名。
  if (
    status === -1 ||
    status === -2 ||
    name === 'ResponseTimeoutError' ||
    name === 'ConnectionTimeoutError' ||
    name === 'TimeoutError'
  ) {
    return name;
  }
}

export async function retryUpload(
  to: string,
  retry: number,
  put: () => Promise<void>,
) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await put();
    } catch (cause) {
      const reason = retryReason(cause);
      if (!reason || attempt >= retry) throw cause;
      console.warn(`上传 ${to} 遇到 ${reason}，重试 ${attempt + 1}/${retry}`);
      await delay(Math.min(10_000, (200 + Math.random() * 100) * 2 ** attempt));
    }
  }
}
