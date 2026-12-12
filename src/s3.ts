import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { lookup } from 'mime-types';
import { defaultRetry, retryUpload, type RequestError } from './retry';
import type { S3Storage, Uploader } from './types';

export function createS3Uploader(
  storage: S3Storage,
  retry = defaultRetry,
): Uploader {
  const {
    bucket,
    region,
    accessKeyId,
    secretAccessKey,
    endpoint,
    forcePathStyle,
    overwrite,
    requestTimeoutMs = 300_000,
  } = storage;
  const client = new S3Client({
    region,
    endpoint,
    ignoreConfiguredEndpointUrls: true,
    ...(endpoint && { useFipsEndpoint: false, useDualstackEndpoint: false }),
    forcePathStyle,
    credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    // 兼容不响应 100 Continue 的存储端点，直接发送文件内容。
    expectContinueHeader: false,
    // SDK 无法重放已消费的文件流，重试由下面的上传循环负责。
    maxAttempts: 1,
    logger: {
      debug() {},
      info() {},
      error() {},
      warn(message, ...details) {
        // 保留 SDK 的其他警告，避免重试成功后仍提示文件流无法重试。
        if (
          message !==
          'An error was encountered in a non-retryable streaming request.'
        ) {
          console.warn(message, ...details);
        }
      },
    },
    requestHandler: {
      // uploadFiles 已限制并发，避免 SDK 再次排队占用连接超时时间。
      httpAgent: { maxSockets: Infinity },
      httpsAgent: { maxSockets: Infinity },
      connectionTimeout: 10_000,
      socketTimeout: 60_000,
      requestTimeout: requestTimeoutMs,
      throwOnRequestTimeout: true,
    },
  });

  return {
    async put({ from, to, isNoCache }) {
      const { size } = await stat(from);
      const input = {
        Bucket: bucket,
        Key: to,
        ContentLength: size,
        ContentType: lookup(from) || 'application/octet-stream',
        CacheControl: isNoCache ? 'no-cache' : undefined,
        IfNoneMatch: overwrite === false ? '*' : undefined,
      };
      return retryUpload(to, retry, async () => {
        const controller = new AbortController();
        const body = createReadStream(from);
        body.once('error', (error) => controller.abort(error));
        try {
          await client.send(new PutObjectCommand({ ...input, Body: body }), {
            abortSignal: controller.signal,
          });
        } catch (cause) {
          if (controller.signal.aborted) throw controller.signal.reason;
          if (!(cause instanceof Error)) throw cause;
          const error = cause as RequestError;
          if (overwrite === false && error.$metadata?.httpStatusCode === 412) {
            error.message =
              '对象已存在（412），overwrite: false 禁止覆盖。请更换目标路径，或确认允许覆盖后再发布';
          }
          throw error;
        } finally {
          body.destroy();
        }
      });
    },
    close() {
      client.destroy();
    },
  };
}
