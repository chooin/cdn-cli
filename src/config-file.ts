import { constants, copyFileSync, existsSync, readFileSync } from 'fs';
import { spawnSync } from 'child_process';
import path from 'path';
import { pathToFileURL } from 'url';
import type { Config } from './types';

export const initFormats = ['js', 'yaml', 'yml'] as const;
export type ConfigFormat = (typeof initFormats)[number];
const filenames = [...initFormats, 'cjs', 'mjs'].map(
  (ext) => 'cdn.config.' + ext,
);

export function isConfigFile(name: string) {
  return filenames.includes(name.toLowerCase());
}

function findConfig() {
  const names = filenames.filter((name) => existsSync(name));
  if (names.length > 1) {
    throw new Error(`发现多个配置文件，请只保留一个：${names.join('、')}`);
  }
  return names[0];
}

// 模板使用 CommonJS。在 ESM 项目中用 .cjs，避免 Node 将它当作 ES 模块加载。
function jsFilename() {
  let dir = process.cwd();
  while (true) {
    const manifest = path.join(dir, 'package.json');
    if (existsSync(manifest)) {
      const { type } = JSON.parse(readFileSync(manifest, 'utf8'));
      if (type === 'module') return 'cdn.config.cjs';
      break;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return 'cdn.config.js';
}

export function init(format: ConfigFormat = 'js') {
  const existing = findConfig();
  if (existing) throw new Error(`${existing} 文件已存在`);
  const name = format === 'js' ? jsFilename() : `cdn.config.${format}`;
  const template = format === 'js' ? 'cdn.config.js' : 'cdn.config.yaml';
  copyFileSync(
    path.resolve(__dirname, '../templates', template),
    name,
    constants.COPYFILE_EXCL,
  );
  return name;
}

export async function readConfig() {
  const filename = findConfig();
  if (!filename) {
    throw new Error(
      `未找到配置文件（${filenames.join(
        '、',
      )}），请先运行 npx cdn-cli init 或 npx cdn-cli init --format yaml`,
    );
  }
  const config: Config = /\.ya?ml$/.test(filename)
    ? await readYaml(filename)
    : await readJavaScript(filename);
  return { filename, config };
}

async function readJavaScript(filename: string): Promise<Config> {
  try {
    return (await import(pathToFileURL(filename).href)).default;
  } catch (error) {
    // 部分 Node 版本导入 ESM 出错时不提供位置。仅做语法检查，不重复执行配置。
    const syntax = error instanceof SyntaxError;
    const location = /cdn\.config\.[cm]?js:(\d+)/;
    let line = error instanceof Error && error.stack?.match(location)?.[1];
    if (!line && syntax) {
      const check = spawnSync(process.execPath, ['--check', filename], {
        encoding: 'utf8',
      });
      line = check.stderr?.match(location)?.[1];
    }
    const where = line ? `${filename} 第 ${line} 行` : filename;
    throw new Error(
      `${where} ${
        syntax ? 'JavaScript 语法错误' : '加载失败，请检查配置及其依赖'
      }`,
    );
  }
}

async function readYaml(filename: string): Promise<Config> {
  const { LineCounter, parseDocument } = await import('yaml');
  const lineCounter = new LineCounter();
  // 不在错误信息中回显配置原文，避免把密钥写入 CI 日志。
  const doc = parseDocument(readFileSync(filename, 'utf8'), {
    lineCounter,
    prettyErrors: false,
  });
  const issue = doc.errors[0] ?? doc.warnings[0];
  if (issue) {
    const { line, col } = lineCounter.linePos(issue.pos[0]);
    const hint =
      issue.code === 'DUPLICATE_KEY'
        ? '字段名重复'
        : issue.code === 'MULTIPLE_DOCS'
        ? '只允许一个 YAML 文档'
        : '请检查缩进、引号和 YAML 语法';
    throw new Error(
      `${filename} 第 ${line} 行第 ${col} 列，${hint}（${issue.code}）`,
    );
  }
  try {
    return doc.toJS();
  } catch {
    throw new Error(
      `${filename} 无法解析 YAML 引用，请检查锚点，并给 **/*.html 等匹配模式加引号`,
    );
  }
}
