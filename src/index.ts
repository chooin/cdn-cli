import path from 'path';
import { cyan, dim, green, yellow } from 'kleur';
import { loadConfig } from './config';
import { scanFiles } from './files';
import { createUploader } from './providers';
import { uploadFiles } from './upload';
import type { DeployOptions } from './types';

export async function deploy(name: string, options: DeployOptions = {}) {
  const { filename, rules, domain, storage, concurrency, retry } =
    await loadConfig(name, options);
  const files = await scanFiles(rules, filename, (message) =>
    console.warn(yellow(message)),
  );
  const uploader = storage && (await createUploader(storage, retry));
  const status = uploader ? green('✓') : cyan('[预览]');

  try {
    await uploadFiles(files, concurrency, async (file) => {
      await uploader?.put(file);
      const from = path
        .relative(process.cwd(), file.from)
        .split(path.sep)
        .join('/');
      const cache = file.isNoCache ? yellow(' [no-cache]') : '';
      console.log(`${status} ${from} ${dim('→')} ${domain}/${file.to}${cache}`);
    });
  } finally {
    uploader?.close?.();
  }
  console.log(`${uploader ? '上传' : '预览'}完成，共 ${files.length} 个文件`);
}
