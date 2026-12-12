import { defaultRetry, retryUpload } from './retry';
import type { Storage, Uploader } from './types';

// 每次发布只加载和初始化目标 SDK，两个上传阶段复用同一个客户端。
export async function createUploader(
  storage: Storage,
  retry = defaultRetry,
): Promise<Uploader> {
  if (storage.type === 's3') {
    return (await import('./s3.js')).createS3Uploader(storage, retry);
  }

  const { default: OSS } = await import('ali-oss');
  const { bucket, region, accessKeyId } = storage;
  // 内网后缀只属于访问地址，OSS V4 的签名范围仍使用桶的实际地域。
  const client = new OSS({
    bucket,
    region: region.replace(/-internal$/, ''),
    endpoint: storage.endpoint,
    cname: storage.cname,
    internal: !storage.endpoint && region.endsWith('-internal'),
    accessKeyId,
    accessKeySecret: storage.secretAccessKey,
    timeout: storage.requestTimeoutMs ?? 60_000,
    authorizationV4: true,
    secure: true,
  });
  return {
    put({ from, to, isNoCache }) {
      return retryUpload(to, retry, async () => {
        const options = isNoCache
          ? { headers: { 'Cache-Control': 'no-cache' } }
          : {};
        const result = await client.put(to, from, options);
        const status = result?.res?.status;
        if (status !== 200) {
          throw Object.assign(
            new Error(`阿里云 OSS 返回异常状态 ${status ?? '未知'}`),
            { status },
          );
        }
      });
    },
  };
}
