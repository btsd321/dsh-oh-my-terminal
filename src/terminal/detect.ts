/**
 * @file 终端种类自动探测
 * @description 启动时按 KIND_SPECS 在 $PATH 中探测可用终端，产出配置表的默认值。
 *              探测逻辑封装 Windows `where` 与 POSIX `which`，对 WindowsApps 下的
 *              App Execution Alias 先解析重解析点再判定可用性——winget / Store 安装的
 *              应用（如 PowerShell 7）在 PATH 里只有别名，实体在 Program Files\WindowsApps。
 *
 *              Git Bash 特殊处理：Windows 上从 git.exe 位置推导 bash.exe 路径，
 *              避免与 WSL bash / Cygwin bash 混淆。
 */

import { execSync } from 'node:child_process';
import { existsSync, readlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import type { TerminalKind } from './kinds.js';
import { KIND_SPECS } from './kinds.js';

/** 一个终端种类的配置项（配置表的行） */
export interface TerminalProfile {
  /** 稳定标识（UUID，生成后不变） */
  id: string;
  /** 终端类型 */
  type: TerminalKind;
  /** 显示名（用户可改） */
  name: string;
  /** 可执行文件路径（探测时填完整路径） */
  path: string;
  /** 来源：auto = 启动时探测，user = 用户手动新增 */
  origin: 'auto' | 'user';
}

/**
 * 判断路径是否位于 WindowsApps 目录下。
 *
 * 该目录承载两类东西：`%LOCALAPPDATA%\Microsoft\WindowsApps` 下的 App Execution Alias
 * （0 字节重解析点）与 `C:\Program Files\WindowsApps` 下的应用实体（带版本号目录）。
 *
 * @param filePath - 待判定的路径
 * @returns 位于 WindowsApps 目录下时 true
 */
function isUnderWindowsApps(filePath: string): boolean {
  return /[\\/]WindowsApps[\\/]/i.test(filePath);
}

/**
 * 判定一个 WindowsApps 下的候选路径是否是"可用的" App Execution Alias。
 *
 * 别名本身是 `IO_REPARSE_TAG_APPEXECLINK` 重解析点，大小 0 字节——单看文件系统存在性
 * 无法区分"应用已安装"与"目标已被卸载/损坏"。libuv 的 readlink 对该重解析标签会解出
 * 真实目标（Node 20+ 均支持），据此确认目标文件存在才认为别名叫得动。
 *
 * 注意返回 true 时调用方仍使用**别名路径**而非真实目标：真实目标带版本号目录
 * （`..._7.7.0.0_x64__8wekyb3d8bbwe\pwsh.exe`），应用一升级路径就变，会让已持久化的
 * 配置表路径失效并重复探测出第二条同类型配置；别名路径按包族名固定，跨版本稳定。
 *
 * @param aliasPath - WindowsApps 下的候选路径
 * @returns 别名解析出存在目标时 true；不是重解析点、读取失败或目标缺失时 false
 */
function isUsableAppExecutionAlias(aliasPath: string): boolean {
  try {
    const target = readlinkSync(aliasPath);
    return existsSync(target);
  } catch {
    /* 不是符号链接/重解析点，或权限不足读不到目标——按不可用处理 */
    return false;
  }
}

/**
 * 用 `where`（Windows）或 `which`（POSIX）在 PATH 中解析命令。
 *
 * Windows 候选分两级取用：
 * 1. 普通可执行文件（不在 WindowsApps 下）——直接可用
 * 2. WindowsApps 下的 App Execution Alias——winget / Store 安装的应用（如 PowerShell 7）
 *    在 PATH 里只登记 0 字节重解析点，实体在 `C:\Program Files\WindowsApps\<包名>_<版本>_x64__<发布者>\`。
 *    这类别名经 CreateProcess 启动是可行的（ConPTY 同样是 CreateProcess），但包未安装或损坏时
 *    重解析点会指向不存在的目标，spawn 才失败。因此用 `readlink` 读出目标并确认存在后才取用。
 *
 * 导出供 platform.ts 的默认 shell 探测与 resolve.ts 的 path 补全复用，避免同一段
 * where/which 逻辑存在两份。
 *
 * @param command - 裸命令名（如 'pwsh'、'bash'）
 * @returns 可执行文件绝对路径；未找到或无有效候选时 null
 */
export function resolveCommand(command: string): string | null {
  try {
    const isWin32 = process.platform === 'win32';
    const cmd = isWin32 ? `where ${command}` : `which ${command}`;
    // stderr 静默：`where` 找不到会打 “INFO: Could not find files…”，这里已用返回值表达
    // 未找到，让那行提示漏到宿主 stderr 只会污染 dsh 日志
    const out = execSync(cmd, {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const candidates = out
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => line.length > 0);

    // 1. 优先取 PATH 中的普通可执行文件
    for (const candidate of candidates) {
      if (isWin32 && isUnderWindowsApps(candidate)) continue;
      if (existsSync(candidate)) return candidate;
    }

    // 2. 其次取能解析到真实目标的 App Execution Alias
    if (isWin32) {
      for (const candidate of candidates) {
        if (!isUnderWindowsApps(candidate)) continue;
        if (isUsableAppExecutionAlias(candidate)) return candidate;
      }
    }

    return null;
  } catch {
    /* 命令不存在或 where/which 失败 */
    return null;
  }
}

/**
 * 探测 Git Bash 的 bash.exe 路径（Windows 专用）。
 *
 * 从 git.exe 的安装位置推断：git.exe 通常在 <GitRoot>/cmd/git.exe，
 * bash.exe 在 <GitRoot>/bin/bash.exe。找不到时返回 null。
 *
 * @returns bash.exe 绝对路径；未安装 Git 时 null
 */
export function detectGitBash(): string | null {
  if (process.platform !== 'win32') return null;
  try {
    const gitPath = execSync('where git', { encoding: 'utf8', timeout: 3000 })
      .trim()
      .split(/\r?\n/)[0];
    if (typeof gitPath !== 'string' || gitPath.length === 0) return null;
    // git.exe 在 <GitRoot>/cmd/git.exe → bash.exe 在 <GitRoot>/bin/bash.exe
    const gitDir = dirname(dirname(gitPath));
    const bashPath = join(gitDir, 'bin', 'bash.exe');
    return existsSync(bashPath) ? bashPath : null;
  } catch {
    return null;
  }
}

/**
 * 生成一个简短的终端配置 id（形如 `t-pwsh-a1b2`）。
 *
 * 格式：`t-<kind>-<4位随机十六进制>`。不用完整 UUID 以节省配置文件长度，
 * 4 位随机后缀足够区分同种类的多个配置（如两个不同路径的 bash）。
 *
 * @param kind - 终端种类
 * @returns 配置 id
 */
function generateProfileId(kind: TerminalKind): string {
  const suffix = Math.random().toString(16).slice(2, 6).padStart(4, '0');
  return `t-${kind}-${suffix}`;
}

/**
 * 探测当前平台的可用终端，产出配置表的默认值。
 *
 * 探测逻辑：
 * 1. 遍历 KIND_SPECS，跳过 custom（不探测）和当前平台不支持的种类（binary = null）
 * 2. gitbash 在 Windows 上特殊处理：从 git.exe 位置推导 bash.exe 路径
 * 3. 其他种类用 resolveCommand 在 PATH 中查找
 * 4. 找到的终端生成 TerminalProfile，origin = 'auto'，name = spec.label
 *
 * @returns 探测到的终端配置数组（按 KIND_SPECS 顺序）
 */
export function detectTerminalProfiles(): TerminalProfile[] {
  const profiles: TerminalProfile[] = [];

  for (const spec of KIND_SPECS) {
    // custom 不探测，用户手填
    if (spec.kind === 'custom') continue;

    const binary = process.platform === 'win32' ? spec.win32Binary : spec.posixBinary;
    // 当前平台不支持此种类
    if (binary === null) continue;

    let path: string | null = null;

    // Git Bash 特殊处理（Windows 专用）
    if (spec.kind === 'gitbash' && process.platform === 'win32') {
      path = detectGitBash();
    } else {
      path = resolveCommand(binary);
    }

    if (path !== null) {
      profiles.push({
        id: generateProfileId(spec.kind),
        type: spec.kind,
        name: spec.label,
        path,
        origin: 'auto',
      });
    }
  }

  return profiles;
}
