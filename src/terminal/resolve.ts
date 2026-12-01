/**
 * @file 终端配置解析为 spawn 参数
 * @description 将 TerminalProfile（type/name/path）解析为 node-pty spawn 的
 *              { file, args }。path 留空时按 type 在 $PATH 中解析（Windows 用 where）。
 *
 *              Windows 特殊处理：node-pty 不做 PATH 查找，必须给完整路径。命令解析
 *              复用 detect.ts 的 resolveCommand——它对 WindowsApps 下的 App Execution
 *              Alias（winget / Store 安装的 PowerShell 7 等）会先解出真实目标再取用，
 *              不能在这里再写一份过滤逻辑，否则两处判定迟早不一致。
 */

import type { TerminalProfile } from './detect.js';
import { resolveCommand } from './detect.js';
import { getBinaryName, getInteractiveArgs } from './kinds.js';

/** spawn 参数：node-pty spawn(file, args, opts) 的 file 和 args */
export interface SpawnArgs {
  /** 可执行文件路径 */
  file: string;
  /** 命令行参数（不含 file 本身） */
  args: string[];
}

/**
 * 将 TerminalProfile 解析为 spawn 参数。
 *
 * 解析逻辑：
 * 1. path 非空 → 直接用 path 作为 file（用户填的完整路径或已探测的路径）
 * 2. path 空 + type = custom → 报错（custom 必须填 path）
 * 3. path 空 + 其他 type → 按 type 查 kinds 表的 binary，在 PATH 中解析
 * 4. args 从 kinds 表按 type + 平台取交互参数
 *
 * @param profile - 终端配置项
 * @returns spawn 参数；path 空且无法解析时 null
 * @throws 当 type = custom 且 path 空时抛错
 */
export function resolveProfile(profile: TerminalProfile): SpawnArgs | null {
  let file: string;

  if (profile.path.length > 0) {
    // path 已填，直接用（探测时已填完整路径，或用户手填）
    file = profile.path;
  } else {
    // path 空，按 type 自动补全
    if (profile.type === 'custom') {
      throw new Error(`Profile "${profile.name}" (type=custom) 必须填写 path 字段`);
    }
    const binary = getBinaryName(profile.type);
    if (binary === null) {
      // 当前平台不支持此 type（如 Linux 上的 cmd）
      return null;
    }
    const resolved = resolveCommand(binary);
    if (resolved === null) {
      // PATH 中找不到（如用户配了 pwsh 但没装）
      return null;
    }
    file = resolved;
  }

  // 从 kinds 表取交互参数
  const args = getInteractiveArgs(profile.type);

  return { file, args };
}
