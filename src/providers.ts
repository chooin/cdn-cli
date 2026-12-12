import type { Storage, Uploader } from './types';

// 每次发布只加载和初始化目标 SDK，两个上传阶段复用同一个客户端。
export async function createUploader(storage: Storage): Promise<Uploader> {
  if (storage.type === 's3') {
    return (await import('./s3.js')).createS3Uploader(storage);
  }

  const { default: OSS } = await import('ali-oss');
  const { bucket, region, accessKeyId } = storage;
  const client = new OSS({
    bucket,
    region,
    accessKeyId,
    accessKeySecret: storage.secretAccessKey,
    authorizationV4: true,
    secure: true,
  });
  return {
    async put({ from, to, isNoCache }) {
      const options = isNoCache
        ? { headers: { 'Cache-Control': 'no-cache' } }
        : {};
      const result = await client.put(to, from, options);
      const status = result?.res?.status;
      if (status !== 200)
        throw new Error(`阿里云 OSS 返回异常状态 ${status ?? '未知'}`);
    },
  };
}
