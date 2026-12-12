import path from 'path';
import { cyan, dim, green, yellow } from 'kleur';
import { loadConfig } from './config';
import { scanFiles } from './files';
import { createUploader } from './providers';
import { uploadFiles } from './upload';
import type { DeployOptions } from './types';

export async function deploy(name: string, options: DeployOptions = {}) {
  const { filename, rules, domain, target, storage, concurrency } =
    await loadConfig(name, options);
  const files = await scanFiles(rules, filename, (message) =>
    console.warn(yellow(message)),
  );
  const put = storage && (await createUploader(storage));
  const status = put ? green('✓') : cyan('[预览]');

  await uploadFiles(files, concurrency, async (file) => {
    if (put) await put(file);
    const from = path
      .relative(process.cwd(), file.from)
      .split(path.sep)
      .join('/');
    const cache = file.isNoCache
      ? yellow(target === 'qiniu' ? ' [未设置缓存头]' : ' [no-cache]')
      : '';
    console.log(`${status} ${from} ${dim('→')} ${domain}/${file.to}${cache}`);
  });
  console.log(`${put ? '上传' : '预览'}完成，共 ${files.length} 个文件`);
}
