import { createReadStream } from 'fs';
import { stat } from 'fs/promises';
import type { Put, Storage } from './types';

// 每次发布只加载和初始化目标 SDK，两个上传阶段复用同一个客户端。
export async function createUploader(storage: Storage): Promise<Put> {
  const { bucket } = storage;
  switch (storage.type) {
    case 'aliyun': {
      const { default: OSS } = await import('ali-oss');
      const { region, accessKeyId, accessKeySecret } = storage;
      const client = new OSS({
        bucket,
        region,
        accessKeyId,
        accessKeySecret,
        authorizationV4: true,
        secure: true,
      });
      return async ({ from, to, isNoCache }) => {
        const options = isNoCache
          ? { headers: { 'Cache-Control': 'no-cache' } }
          : {};
        const result = await client.put(to, from, options);
        const status = result?.res?.status;
        if (status !== 200)
          throw new Error(`阿里云 OSS 返回异常状态 ${status ?? '未知'}`);
      };
    }
    case 'qiniu': {
      const { default: qiniu } = await import('qiniu');
      const mac = new qiniu.auth.digest.Mac(
        storage.accessKey,
        storage.secretKey,
      );
      const client = new qiniu.form_up.FormUploader(new qiniu.conf.Config());
      return ({ from, to }) =>
        new Promise<void>((resolve, reject) => {
          // 在真正开始上传时签发，仅授权当前文件，长队列不会共用旧凭证。
          const policy = new qiniu.rs.PutPolicy({
            scope: `${bucket}:${to}`,
            insertOnly: storage.overwrite ? 0 : 1,
            expires: 7200,
          });
          // SDK 会把文件名和 MIME 类型写回 PutExtra，不能跨文件共享。
          client.putFile(
            policy.uploadToken(mac),
            to,
            from,
            new qiniu.form_up.PutExtra(),
            (error, body, response) => {
              if (error) return reject(error);
              const status = response?.statusCode;
              if (status !== 200) {
                return reject(
                  new Error(
                    body?.error || `七牛云返回异常状态 ${status ?? '未知'}`,
                  ),
                );
              }
              resolve();
            },
          );
        });
    }
    case 'tencent': {
      const { default: COS } = await import('cos-nodejs-sdk-v5');
      const client = new COS({
        SecretId: storage.secretId,
        SecretKey: storage.secretKey,
      });
      return async ({ from, to, isNoCache }) => {
        const { size } = await stat(from);
        const body = createReadStream(from);
        try {
          await new Promise<void>((resolve, reject) => {
            body.once('error', reject);
            client.putObject(
              {
                Bucket: bucket,
                Region: storage.region,
                Key: to,
                Body: body,
                ContentLength: size,
                CacheControl: isNoCache ? 'no-cache' : undefined,
              },
              (error, data) => {
                if (error) return reject(error);
                const status = data?.statusCode;
                if (status !== 200) {
                  return reject(
                    new Error(`腾讯云 COS 返回异常状态 ${status ?? '未知'}`),
                  );
                }
                resolve();
              },
            );
          });
        } finally {
          body.destroy();
        }
      };
    }
  }
}
