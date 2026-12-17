/**
 * @file settings 集成注册单元测试
 * @description 回归锁定 settings 集成的契约：
 *              1. registerSettingsIntegration 在 settings 服务注入后注册 bridge
 *                 路由（describe + mutate）；宿主提供 configure 时以
 *                 `{ auto: false }` 关闭自动写回并绑定本插件的 fiber，没有
 *                 configure 的宿主不得抛错阻断后续注册；插件销毁时注销路由与
 *                 configure 清理；
 *              2. 命名空间由 cordis loader entries 自动发现，不依赖运行时
 *                 register/get；registerSettingsNamespace 交出的通道 read 走
 *                 describe 扫描（解包 volatile 稳定引用），update 走服务级
 *                 update；宿主缺少对应能力时按「读不到 / 写失败」降级，不伪造
 *                 空配置。
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Context } from '@deepseek-ai/cordis';
import { registerSettingsIntegration, registerSettingsNamespace, SETTINGS_NS } from '../../src/settings/index.js';
import type { SettingsChannel } from '../../src/settings/index.js';

/** 被注册的路由配置（只断言测试关心的字段） */
interface RegisteredRoute {
  /** 路由匹配模式 */
  kind: string;
  /** 路由路径 */
  path: string;
}

/** 假 cordis 上下文与观测点 */
interface Harness {
  /** 传给被测函数的 cordis 上下文 */
  ctx: Context;
  /** 经 webServer.register 注册的路由 */
  routes: RegisteredRoute[];
  /** 已注册的 effect cleanups */
  cleanups: Array<() => void>;
  /** configure 的调用记录 */
  configureCalls: Array<{ options: unknown; fiber: unknown }>;
  /** 路由 disposer 被调用的次数 */
  disposed: () => number;
}

/**
 * 构造假 cordis 上下文：inject 只在所需服务都存在时回调，effect 收集 cleanup。
 *
 * @param settings - settings 服务实例（省略表示宿主没有该服务）
 * @param withWebServer - 是否提供 webServer 服务
 * @returns 上下文与观测点
 */
function makeHarness(
  settings: Record<string, unknown> | undefined,
  withWebServer = true,
): Harness {
  const routes: RegisteredRoute[] = [];
  const cleanups: Array<() => void> = [];
  const configureCalls: Array<{ options: unknown; fiber: unknown }> = [];
  let disposedCount = 0;
  const webserver = withWebServer
    ? {
      register(route: RegisteredRoute): () => void {
        routes.push(route);
        return (): void => {
          disposedCount += 1;
        };
      },
    }
    : undefined;
  const ctx = {
    fiber: { marker: 'plugin-fiber' },
    inject(deps: string[], callback: (sctx: Record<string, unknown>) => void): void {
      if (settings === undefined) return;
      if (deps.includes('webServer') && webserver === undefined) return;
      callback({
        settings,
        webServer: webserver,
        effect: (fn: () => unknown): void => {
          const returned = fn();
          if (typeof returned === 'function') cleanups.push(returned as () => void);
        },
      });
    },
  } as unknown as Context;
  return {
    ctx,
    routes,
    cleanups,
    configureCalls,
    disposed: () => disposedCount,
  };
}

/** 收集 configure 调用并返回清理函数的 settings 包装 */
function withConfigureRecorder(
  harness: Harness,
  settings: Record<string, unknown>,
  cleanup?: () => void,
): void {
  settings.configure = (options: unknown, fiber: unknown): (() => void) => {
    harness.configureCalls.push({ options, fiber });
    return cleanup ?? ((): void => undefined);
  };
}

describe('settings 集成注册', () => {
  it('无 configure 的宿主不抛错，并注册 describe/mutate 两条 bridge 路由', () => {
    const harness = makeHarness({
      describe: (): unknown[] => [],
      mutate: async (): Promise<void> => undefined,
      writable: true,
    });
    assert.doesNotThrow(() => {
      registerSettingsIntegration(harness.ctx, { marker: 'config-schema' }, []);
    });
    assert.equal(harness.routes.length, 2);
    assert.ok(harness.routes.some(r => r.path.endsWith('/settings/describe')));
    assert.ok(harness.routes.some(r => r.path.endsWith('/settings/mutate')));
    assert.deepEqual(harness.configureCalls, []);
  });

  it('有 configure 时以 auto:false 调用并绑定本插件 fiber，且照常注册路由', () => {
    const settings: Record<string, unknown> = {
      describe: (): unknown[] => [],
      mutate: async (): Promise<void> => undefined,
      writable: true,
    };
    const harness = makeHarness(settings);
    withConfigureRecorder(harness, settings);
    registerSettingsIntegration(harness.ctx, { marker: 'x' });
    assert.equal(harness.configureCalls.length, 1);
    assert.deepEqual(harness.configureCalls[0]?.options, { auto: false });
    assert.equal(harness.configureCalls[0]?.fiber, harness.ctx.fiber);
    assert.equal(harness.routes.length, 2);
  });

  it('宿主无 settings 服务时不激活也不抛错', () => {
    const harness = makeHarness(undefined);
    assert.doesNotThrow(() => {
      registerSettingsIntegration(harness.ctx, { marker: 'x' }, []);
    });
    assert.equal(harness.routes.length, 0);
    assert.equal(harness.cleanups.length, 0);
  });

  it('插件销毁时注销 bridge 路由与 configure 清理', () => {
    let configureCleaned = 0;
    const settings: Record<string, unknown> = {
      describe: (): unknown[] => [],
      mutate: async (): Promise<void> => undefined,
      writable: true,
    };
    const harness = makeHarness(settings);
    withConfigureRecorder(harness, settings, () => {
      configureCleaned += 1;
    });
    registerSettingsIntegration(harness.ctx, { marker: 'x' });
    assert.equal(harness.routes.length, 2);
    assert.equal(harness.cleanups.length, 2);
    for (const cleanup of harness.cleanups) cleanup();
    assert.equal(harness.disposed(), 2);
    assert.equal(configureCleaned, 1);
  });
});

describe('settings 命名空间读写通道', () => {
  /** 捕获 onReady 交出的通道与 harness 观测点 */
  function captureChannel(
    settings: Record<string, unknown>,
  ): { channel: SettingsChannel | undefined; harness: Harness } {
    const harness = makeHarness(settings);
    let channel: SettingsChannel | undefined;
    registerSettingsNamespace(harness.ctx, { marker: 'x' }, (c) => {
      channel = c;
    });
    return { channel, harness };
  }

  /** 构造 schemastery volatile 字段的解析产物形态（cosmokit 稳定引用） */
  function volatileRef(value: unknown): unknown {
    return Object.freeze({
      get: (): unknown => value,
      [Symbol.for('cosmokit.volatile.write')]: (): void => undefined,
    });
  }

  it('read 走 describe({ redactSecrets: false }) 扫描并解包 volatile 引用', () => {
    const describeCalls: unknown[] = [];
    const { channel } = captureChannel({
      describe: (options?: unknown): unknown[] => {
        describeCalls.push(options);
        return [{
          ns: SETTINGS_NS,
          value: {
            terminalProfiles: volatileRef('[{"id":"t-a"}]'),
            fontFamily: volatileRef(''),
            fontSize: volatileRef(12.5),
          },
        }];
      },
    });
    assert.notEqual(channel, undefined);
    assert.deepEqual(channel?.read(), {
      terminalProfiles: '[{"id":"t-a"}]',
      fontFamily: '',
      fontSize: 12.5,
    });
    assert.deepEqual(describeCalls, [{ redactSecrets: false }]);
  });

  it('普通值原样透传，不被误判为引用', () => {
    const { channel } = captureChannel({
      describe: (): unknown[] => [{ ns: SETTINGS_NS, value: { terminalProfiles: '[{"id":"t-c"}]' } }],
    });
    assert.deepEqual(channel?.read(), { terminalProfiles: '[{"id":"t-c"}]' });
  });

  it('describe 缺失、命名空间不存在或值非对象时 read 返回 undefined', () => {
    assert.equal(captureChannel({}).channel?.read(), undefined);
    assert.equal(captureChannel({ describe: (): unknown[] => [] }).channel?.read(), undefined);
    assert.equal(
      captureChannel({ describe: (): unknown[] => [{ ns: SETTINGS_NS, value: 'not-an-object' }] }).channel?.read(),
      undefined,
    );
  });

  it('update 走服务级 update(SETTINGS_NS, patch)', async () => {
    const updates: Array<{ ns: string; patch: Record<string, unknown> }> = [];
    const { channel } = captureChannel({
      describe: (): unknown[] => [],
      update: async (ns: string, patch: Record<string, unknown>): Promise<void> => {
        updates.push({ ns, patch });
      },
    });
    await channel?.update({ terminalProfiles: '[]' });
    assert.deepEqual(updates, [{ ns: SETTINGS_NS, patch: { terminalProfiles: '[]' } }]);
  });

  it('宿主无 update 时返回 rejected promise（调用方按写失败降级）', async () => {
    const { channel } = captureChannel({ describe: (): unknown[] => [] });
    await assert.rejects(
      async () => channel?.update({ terminalProfiles: '[]' }),
      /无法落盘/u,
    );
  });

  it('无 configure 的宿主通道仍就绪且不抛错', () => {
    const { channel, harness } = captureChannel({
      describe: (): unknown[] => [{ ns: SETTINGS_NS, value: { terminalProfiles: '[{"id":"t-d"}]' } }],
    });
    assert.deepEqual(channel?.read(), { terminalProfiles: '[{"id":"t-d"}]' });
    assert.equal(harness.configureCalls.length, 0);
  });

  it('有 configure 时以 auto:false 调用并绑定插件 fiber，cleanup 经 effect 回收', () => {
    let configureCleaned = 0;
    const settings: Record<string, unknown> = {
      describe: (): unknown[] => [{ ns: SETTINGS_NS, value: {} }],
    };
    const harness = makeHarness(settings);
    withConfigureRecorder(harness, settings, () => {
      configureCleaned += 1;
    });
    let channel: SettingsChannel | undefined;
    registerSettingsNamespace(harness.ctx, { marker: 'x' }, (c) => {
      channel = c;
    });
    assert.notEqual(channel, undefined);
    assert.equal(harness.configureCalls.length, 1);
    assert.deepEqual(harness.configureCalls[0]?.options, { auto: false });
    assert.equal(harness.configureCalls[0]?.fiber, harness.ctx.fiber);
    assert.equal(harness.cleanups.length, 1);
    harness.cleanups[0]?.();
    assert.equal(configureCleaned, 1);
  });
});
