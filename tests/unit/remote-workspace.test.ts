/**
 * @file 远端默认工作区与 POSIX locale 单元测试
 * @description 回归锁定两处远端问题：
 *              1. DSH 0.3.x 的默认工作区末级目录名是 language-neutral 的
 *                 `default-workspace`，resolveSessionCwd 必须把它与旧名
 *                 `默认工作区` / `Default Workspace` 一样回落到用户家目录，
 *                 不能让终端直接在默认工作区里启动；
 *              2. buildPosixSessionEnv 不得给未设置的 LC_ALL 硬编码
 *                 en_US.UTF-8（机器没装该 locale 时 bash 会退回 C locale，
 *                 提示符里的中文变成 M- 转义乱码），宿主已有的 LANG 必须保留。
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { homedir, tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { resolveSessionCwd } from '../../src/routes.js';
import { buildPosixSessionEnv } from '../../src/platform.js';

describe('resolveSessionCwd 识别默认工作区', () => {
  it('新版 default-workspace 目录回落到用户家目录', () => {
    assert.equal(
      resolveSessionCwd('/home/lixinlong/文档/deepseek-harness/default-workspace', undefined, undefined),
      homedir(),
    );
  });

  it('旧版中文与英文目录名仍回落到用户家目录', () => {
    assert.equal(resolveSessionCwd('/home/x/文档/deepseek-harness/默认工作区', undefined, undefined), homedir());
    assert.equal(resolveSessionCwd('/home/x/Documents/deepseek-harness/Default Workspace', undefined, undefined), homedir());
  });

  it('普通项目目录原样作为 cwd', () => {
    const project = mkdtempSync(join(tmpdir(), 'dsh-term-cwd-'));
    try {
      assert.equal(resolveSessionCwd(project, undefined, undefined), project);
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });

  it('workspaceRegistry 查到的 default-workspace 同样被过滤', () => {
    const registry = {
      list: () => [{ path: '/home/x/Documents/deepseek-harness/default-workspace', sessionIds: ['s1'] }],
    };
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
