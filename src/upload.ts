import type { Put, UploadFile } from './types';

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
          const message =
            cause && typeof cause === 'object' && 'message' in cause
              ? cause.message
              : String(cause);
          failure ??= Object.assign(
            new Error(`上传 ${file.to} 失败，${message}`),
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
