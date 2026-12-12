import { realpath, stat } from 'fs/promises';
import path from 'path';
import { escape, glob } from 'glob';
import { Minimatch } from 'minimatch';
import { isConfigFile } from './config-file';
import type { Rule, UploadFile } from './types';

// POSIX 上的反斜杠可以转义 glob 元字符，不能当成目录分隔符。
const posix = (value: string) => value.split(path.sep).join('/');
const escapeLiteral = (value: string) => escape(value).replace(/[{}]/g, '\\$&');
const matcherOptions = { dot: true, nocomment: true, nonegate: true };

function outside(relative: string) {
  return (
    path.isAbsolute(relative) ||
    relative === '..' ||
    relative.startsWith('..' + path.sep)
  );
}

async function inspect(file: string) {
  try {
    return await stat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

// 先展开花括号，再取各分支共有的字面目录，避免在 {a,b/c} 中途截断。
function globBase(pattern: string) {
  const { root } = path.parse(pattern);
  const { set: branches } = new Minimatch(
    pattern.slice(root.length),
    matcherOptions,
  );
  const common: string[] = [];
  for (const segment of branches[0] ?? []) {
    const i = common.length;
    if (
      typeof segment !== 'string' ||
      !branches.every((parts) => i < parts.length - 1 && parts[i] === segment)
    )
      break;
    common.push(segment);
  }
  return path.resolve(root || '.', ...common);
}

async function expand(input: string, base?: string) {
  const source = posix(input).replace(/^(?:\.\/)+/, '') || '.';
  const info =
    (await inspect(source)) ??
    (base && !path.isAbsolute(source)
      ? await inspect(path.join(base, source))
      : undefined);
  if (!info) return { pattern: source };
  const literal = escapeLiteral(source);
  return info.isDirectory()
    ? { pattern: path.posix.join(literal, '**'), base: path.resolve(source) }
    : { pattern: literal, base: path.resolve(path.dirname(source)) };
}

async function compile(inputs: string[] | null | undefined, base: string) {
  const patterns = await Promise.all(
    (inputs ?? []).map((input) => expand(input, base)),
  );
  const matchers = patterns.map(({ pattern }) => ({
    absolute: path.isAbsolute(pattern),
    matcher: new Minimatch(pattern, matcherOptions),
  }));
  // 相对模式只看项目内和源目录内的路径，不匹配项目上层的目录名。
  return (sourcePath: string, projectPath: string, fullPath: string) =>
    matchers.some(({ absolute, matcher }) =>
      absolute
        ? matcher.match(fullPath)
        : matcher.match(sourcePath) || matcher.match(projectPath),
    );
}

async function scanRule(
  rule: Rule,
  configPath?: string,
): Promise<UploadFile[]> {
  const { pattern, base = globBase(pattern) } = await expand(rule.from);
  const prefix = rule.to.replace(/\\/g, '/').replace(/^\/+/, '');
  if (prefix.split('/').includes('..')) {
    throw new Error(`远端目录不能包含上级路径：${rule.to}`);
  }
  const [ignore, isNoCache, isLastUpload] = await Promise.all([
    compile(rule.ignore, base),
    compile(rule.noCache, base),
    compile(rule.lastUpload, base),
  ]);

  // 从已知目录开始扫描，避免从盘符根目录逐级匹配 Windows 短目录名。
  const anchor = escapeLiteral(posix(base)).replace(/\/?$/, '/');
  const anchored = pattern.startsWith(anchor);
  const matches = await glob(
    anchored ? pattern.slice(anchor.length) : pattern,
    {
      cwd: anchored ? base : process.cwd(),
      nodir: true,
      withFileTypes: true,
      ignore: { childrenIgnored: (entry) => entry.name === 'node_modules' },
    },
  );
  if (!matches.length) return [];

  // 每个目录只解析一次真实路径，同时检查文件链接和父目录链接。
  const root = await realpath(base);
  const directories = new Map([[base, root]]);
  const files: UploadFile[] = [];
  for (const match of matches) {
    const from = match.fullpath();
    if (
      isConfigFile(match.name) ||
      (!match.isFile() && !match.isSymbolicLink())
    )
      continue;

    const relative = path.relative(base, from);
    if (outside(relative)) throw new Error(`文件超出上传目录：${from}`);
    const key = posix(relative);
    const paths = [
      key,
      posix(path.relative(process.cwd(), from)),
      posix(from),
    ] as const;
    if (ignore(...paths)) continue;

    const dir = path.dirname(from);
    let realDir = directories.get(dir);
    if (!realDir) {
      realDir = await realpath(dir);
      directories.set(dir, realDir);
    }
    const actual = match.isSymbolicLink()
      ? await realpath(from)
      : path.join(realDir, match.name);
    const resolved = path.relative(root, actual);
    if (
      actual === configPath ||
      isConfigFile(path.basename(actual)) ||
      outside(resolved) ||
      resolved.split(path.sep).includes('node_modules')
    ) {
      continue;
    }
    if (match.isSymbolicLink() && !(await stat(actual)).isFile()) continue;

    files.push({
      from,
      to: path.posix.join(prefix, key),
      isNoCache: isNoCache(...paths),
      isLastUpload: isLastUpload(...paths),
    });
  }
  return files;
}

export async function scanFiles(
  rules: Rule[],
  filename?: string,
  warn?: (message: string) => void,
): Promise<UploadFile[]> {
  const configPath = filename && (await realpath(filename));
  const byKey = new Map<string, UploadFile>();
  for (const rule of rules) {
    const files = await scanRule(rule, configPath);
    if (!files.length && !rule.optional) {
      throw new Error(
        `规则 ${rule.from} 未匹配到待上传文件，请检查构建产物和 ignore`,
      );
    }
    if (
      files.length &&
      rule.lastUpload?.length &&
      !files.some((file) => file.isLastUpload)
    ) {
      warn?.(`规则 ${rule.from} 的 lastUpload 没有匹配文件，请核对入口页路径`);
    }
    for (const file of files) {
      const existing = byKey.get(file.to);
      if (existing && existing.from !== file.from) {
        throw new Error(
          `上传路径冲突 ${file.to}，来源为 ${existing.from} 和 ${file.from}`,
        );
      }
      if (existing) {
        existing.isLastUpload ||= file.isLastUpload;
        existing.isNoCache ||= file.isNoCache;
      } else {
        byKey.set(file.to, file);
      }
    }
  }
  if (!byKey.size) throw new Error('未匹配到待上传文件');
  return Array.from(byKey.values());
}
