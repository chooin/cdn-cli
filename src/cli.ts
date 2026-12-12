import { Command, Option } from 'commander';
import { init, initFormats, type ConfigFormat } from './config-file';
import type { DeployOptions } from './types';

export async function run() {
  const program = new Command()
    .name('cdn')
    .version(require('../package.json').version)
    .description('将静态资源发布到对象存储')
    .allowExcessArguments(false);

  program
    .command('init')
    .description('在当前目录生成配置文件')
    .addOption(
      new Option('-f, --format <format>', '配置文件格式')
        .choices(initFormats)
        .default('js'),
    )
    .action(({ format }: { format: ConfigFormat }) => {
      console.log(`已生成 ${init(format)}`);
    });

  program
    .command('deploy <environment>')
    .description('上传资源到指定环境')
    .option('--dry-run', '预览文件和上传顺序，不连接云存储')
    .option(
      '--concurrency <count>',
      '并发文件数，覆盖配置中的 concurrency',
      Number,
    )
    .option(
      '--retry <count>',
      '每个文件的最大重试次数，默认 2，设为 0 关闭重试',
      (value: string) => (value.trim() ? Number(value) : NaN),
    )
    .action(async (name: string, options: DeployOptions) => {
      const { deploy } = await import('./index.js');
      await deploy(name, options);
    });

  program.addHelpText(
    'after',
    '\n示例\n  cdn init --format yaml\n  cdn deploy production --dry-run\n  cdn deploy production',
  );
  await program.parseAsync();
}
