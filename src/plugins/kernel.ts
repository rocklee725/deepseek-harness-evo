/**
 * Cordis 插件：L0 不可变安全内核（强制脱敏与 kernel/ 只读守卫）
 */

import { ImmutableKernelGuard, SecretRedactor } from '../kernel/redact.js';
import { resolveEvoRoot, type CordisLikeContext, type Disposer, type EvoRootConfig } from '../types.js';

export const name = 'evo-kernel';
export const inject: string[] = [];

export interface EvoKernelService {
  readonly evoRoot: string;
  readonly redactor: SecretRedactor;
  readonly guard: ImmutableKernelGuard;
  assertMutableTarget(targetPath: string): void;
}

function attachService(ctx: CordisLikeContext, key: string, service: unknown): Disposer {
  if (typeof ctx.provide === 'function') {
    ctx.provide(key, service);
  }
  if (typeof ctx.set === 'function') {
    ctx.set(key, service);
  } else {
    ctx[key] = service;
  }
  return () => {
    if (typeof ctx.set === 'function') {
      ctx.set(key, undefined);
    } else if (ctx[key] === service) {
      delete ctx[key];
    }
  };
}

export function apply(ctx: CordisLikeContext, config: EvoRootConfig = {}): Disposer {
  const evoRoot = resolveEvoRoot(config.evoRoot);
  const redactor = new SecretRedactor();
  const guard = new ImmutableKernelGuard();

  const service: EvoKernelService = {
    evoRoot,
    redactor,
    guard,
    assertMutableTarget: (targetPath: string) => guard.assertMutableTarget(targetPath, evoRoot),
  };

  return ctx.effect(() => {
    const detach = attachService(ctx, 'evoKernel', service);
    return () => {
      detach();
    };
  });
}

export { ImmutableKernelGuard, KernelViolationError, SecretRedactor } from '../kernel/redact.js';
