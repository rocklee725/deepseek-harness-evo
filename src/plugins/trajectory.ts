/**
 * Cordis 插件：L1 Append-Only 轨迹存储与分叉服务
 */

import { TrajectoryStore } from '../trajectory/store.js';
import { resolveEvoRoot, type CordisLikeContext, type Disposer, type EvoRootConfig } from '../types.js';
import type { EvoKernelService } from './kernel.js';

export const name = 'evo-trajectory';
export const inject = ['evoKernel'];

export function apply(ctx: CordisLikeContext, config: EvoRootConfig = {}): Disposer {
  const kernel = (typeof ctx.get === 'function' ? ctx.get('evoKernel') : ctx.evoKernel) as
    | EvoKernelService
    | undefined;
  const evoRoot = resolveEvoRoot(config.evoRoot ?? kernel?.evoRoot);
  const store = new TrajectoryStore(evoRoot, kernel?.redactor);

  return ctx.effect(() => {
    if (typeof ctx.provide === 'function') ctx.provide('evoTrajectory', store);
    if (typeof ctx.set === 'function') ctx.set('evoTrajectory', store);
    else ctx.evoTrajectory = store;

    // 监听 DSH 标准 session/event，自动归档为脱敏后的 Append-Only 轨迹
    const offSessionEvent = ctx.on('session/event', (payload: Record<string, unknown>) => {
      const sessionId =
        typeof payload?.sessionId === 'string' ? payload.sessionId : 'default-session';
      store.append({
        sessionId,
        kind: 'user/message',
        payload,
      });
    });

    const offInterrupt = ctx.on('user/interrupt', (payload: Record<string, unknown>) => {
      const sessionId =
        typeof payload?.sessionId === 'string' ? payload.sessionId : 'default-session';
      store.append({
        sessionId,
        kind: 'user/interrupt',
        payload,
      });
    });

    return () => {
      offSessionEvent();
      offInterrupt();
      store.close();
      if (typeof ctx.set === 'function') ctx.set('evoTrajectory', undefined);
      else if (ctx.evoTrajectory === store) delete ctx.evoTrajectory;
    };
  });
}

export { TrajectoryStore } from '../trajectory/store.js';
