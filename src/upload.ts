import type { Put, UploadFile } from './types';

function failureReason(cause: unknown): string {
  if (cause && typeof cause === 'object') {
    const { message, code, name } = cause as NodeJS.ErrnoException;
    if (typeof message === 'string' && message.trim()) return message;
    if (code) return code;
    if (cause instanceof AggregateError && cause.errors[0] instanceof Error) {
      const first = cause.errors[0] as NodeJS.ErrnoException;
      return first.message || first.code || first.name;
    }
    return name || '未知错误';
  }
  return String(cause ?? '') || '未知错误';
}

export async function uploadFiles(
  files: UploadFile[],
  concurrency: number,
  put: Put,
): Promise<void> {
  async function uploadBatch(batch: UploadFile[]) {
    const queue = batch.values();
    let failure: Error | undefined;

    async function worker() {
      // 失败后停止领取任务，等正在上传的文件结束再抛出错误。
      while (!failure) {
        const next = queue.next();
        if (next.done) return;
        const file = next.value;
        try {
          await put(file);
        } catch (cause) {
          failure ??= Object.assign(
            new Error(`上传 ${file.to} 失败，${failureReason(cause)}`),
            { cause },
          );
        }
      }
    }

    await Promise.all(
      Array.from({ length: Math.min(concurrency, batch.length) }, worker),
    );
    if (failure) throw failure;
  }

  await uploadBatch(files.filter((file) => !file.isLastUpload));
  await uploadBatch(files.filter((file) => file.isLastUpload));
}
