import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { lookup } from 'mime-types';
import type { S3Storage, Uploader } from './types';

export function createS3Uploader(storage: S3Storage): Uploader {
  const {
    bucket,
    region,
    accessKeyId,
    secretAccessKey,
    endpoint,
    forcePathStyle,
    overwrite,
  } = storage;
  const client = new S3Client({
    region,
    endpoint,
    ignoreConfiguredEndpointUrls: true,
    forcePathStyle,
    credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
  });

  return {
    async put({ from, to, isNoCache }) {
      const { size } = await stat(from);
      const controller = new AbortController();
      const body = createReadStream(from);
      // 文件读取失败时取消对应请求，避免请求继续等待未发送的内容。
      body.once('error', (error) => controller.abort(error));
      try {
        await client.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: to,
            Body: body,
            ContentLength: size,
            ContentType: lookup(from) || 'application/octet-stream',
            CacheControl: isNoCache ? 'no-cache' : undefined,
            IfNoneMatch: overwrite === false ? '*' : undefined,
          }),
          { abortSignal: controller.signal },
        );
      } catch (error) {
        throw controller.signal.reason ?? error;
      } finally {
        body.destroy();
      }
    },
    close() {
      client.destroy();
    },
  };
}
