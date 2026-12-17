/**
 * @file 默认工作区与 POSIX locale 单元测试
 * @description 回归锁定两条语义：
 *              1. 位于 `<Documents>/deepseek-harness/` 下、末级目录名为
 *                 `default-workspace` / `默认工作区` / `Default Workspace` 的
 *                 默认工作区必须回落到用户家目录，普通目录下的同名文件夹不误判；
 *              2. buildPosixSessionEnv 保留宿主已有 LANG、不注入 LC_ALL，
 *                 LANG 缺失时按平台回退 UTF-8 locale。
 */

import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { homedir, tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { resolveSessionCwd } from '../../src/routes.js';
import { buildPosixSessionEnv } from '../../src/platform.js';
import { isDefaultWorkspacePath } from '../../src/workspace-path.js';

const root = mkdtempSync(join(tmpdir(), 'dsh-term-workspace-'));

/** 在临时根目录下创建真实存在的目录并返回其路径 */
function makeDir(...segments: string[]): string {
  const p = join(root, ...segments);
  mkdirSync(p, { recursive: true });
  return p;
}

describe('默认工作区路径判定', () => {
  it('deepseek-harness 下的 default-workspace 判定为默认工作区并回落到家目录', () => {
    const p = makeDir('documents', 'deepseek-harness', 'default-workspace');
    assert.equal(isDefaultWorkspacePath(p), true);
    assert.equal(resolveSessionCwd(p, undefined, undefined), homedir());
  });

  it('中文与英文目录名同样判定为默认工作区并回落到家目录', () => {
    const zh = makeDir('documents-zh', 'deepseek-harness', '默认工作区');
    const en = makeDir('documents-en', 'deepseek-harness', 'Default Workspace');
    assert.equal(isDefaultWorkspacePath(zh), true);
    assert.equal(isDefaultWorkspacePath(en), true);
    assert.equal(resolveSessionCwd(zh, undefined, undefined), homedir());
    assert.equal(resolveSessionCwd(en, undefined, undefined), homedir());
  });

  it('普通目录下的 default-workspace 不误判，仍作为 cwd', () => {
    const p = makeDir('projects', 'default-workspace');
    assert.equal(isDefaultWorkspacePath(p), false);
    assert.equal(resolveSessionCwd(p, undefined, undefined), p);
  });

  it('普通项目目录原样作为 cwd', () => {
    const p = makeDir('projects', 'demo');
    assert.equal(resolveSessionCwd(p, undefined, undefined), p);
  });

  it('workspaceRegistry 查到的默认工作区同样被过滤', () => {
    const dw = makeDir('documents-registry', 'deepseek-harness', 'default-workspace');
    const registry = { list: () => [{ path: dw, sessionIds: ['s1'] }] };
    assert.equal(resolveSessionCwd(undefined, 's1', registry), homedir());
  });
});

describe('buildPosixSessionEnv locale 策略', () => {
  it('宿主 LANG 原样保留，且不额外注入 LC_ALL', () => {
    const env = buildPosixSessionEnv({ LANG: 'zh_CN.UTF-8', PATH: '/usr/bin' });
    assert.equal(env.LANG, 'zh_CN.UTF-8');
    assert.equal('LC_ALL' in env, false);
  });

  it('宿主已设置的 LC_ALL 原样继承', () => {
    const env = buildPosixSessionEnv({ LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8' });
    assert.equal(env.LC_ALL, 'zh_CN.UTF-8');
  });

  it('空的 LC_ALL 被删除，LANG 缺失时按平台回退 UTF-8 locale', () => {
    const env = buildPosixSessionEnv({ LC_ALL: '' });
    assert.equal('LC_ALL' in env, false);
    assert.equal(env.LANG, process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8');
  });

  it('base 中值为 undefined 的键不会留在结果里', () => {
    const env = buildPosixSessionEnv({ LC_ALL: undefined, PATH: '/bin' });
    assert.equal('LC_ALL' in env, false);
    assert.equal(env.PATH, '/bin');
    assert.ok(Object.values(env).every(v => typeof v === 'string'));
  });

  it('仍补充 TERM 并剥离宿主泄漏变量', () => {
    const env = buildPosixSessionEnv({ ELECTRON_RUN_AS_NODE: '1', EFC_1_2: 'x', VIPSHOME: '/y', PATH: '/bin' });
    assert.equal(env.TERM, 'xterm-256color');
    assert.equal(env.COLORTERM, 'truecolor');
    assert.equal(env.PYTHONIOENCODING, 'utf-8');
    assert.equal('ELECTRON_RUN_AS_NODE' in env, false);
    assert.equal('EFC_1_2' in env, false);
    assert.equal('VIPSHOME' in env, false);
  });
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});
