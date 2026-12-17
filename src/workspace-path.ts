/**
 * @file 默认工作区路径判定
 * @description 宿主半（routes.ts 的会话 cwd 解析）与浏览器半（client.tsx 选择
 *              终端 cwd）共用的纯函数，保证两端对「DSH 默认工作区」的认定一致。
 */

/**
 * 判断路径是否是 DSH 的默认工作区目录。
 *
 * 默认工作区位于 `<Documents>/deepseek-harness/` 下，末级目录名可能为
 * `default-workspace`（中文系统 Documents 为 `~/文档`）、`默认工作区` 或
 * `Default Workspace`。该目录是 DSH 内部数据目录，不适合作为终端工作目录。
 * `default-workspace` 是常见目录名，必须同时满足父级目录名为
 * `deepseek-harness` 才算命中，避免误伤普通项目目录。
 *
 * @param path - 待检查的路径
 * @returns 是否是默认工作区目录
 */
export function isDefaultWorkspacePath(path: string): boolean {
  const segments = path.replace(/[/\\]+$/, '').split(/[/\\]+/);
  const leaf = (segments[segments.length - 1] ?? '').toLowerCase();
  const parent = (segments[segments.length - 2] ?? '').toLowerCase();
  if (parent !== 'deepseek-harness') return false;
  return leaf === '默认工作区' || leaf === 'default workspace' || leaf === 'default-workspace';
}
