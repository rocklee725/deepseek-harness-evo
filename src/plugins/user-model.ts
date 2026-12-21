/**
 * Cordis 插件：L2 隐式用户建模与纠错偏好规则
 */

import { UserModelStore } from '../memory/store.js';
import { resolveEvoRoot, type CordisLikeContext, type Disposer, type EvoRootConfig } from '../types.js';
import type { EvoKernelService } from './kernel.js';

export const name = 'evo-user-model';
export const inject = ['evoKernel'];

export function apply(ctx: CordisLikeContext, config: EvoRootConfig = {}): Disposer {
  const kernel = (typeof ctx.get === 'function' ? ctx.get('evoKernel') : ctx.evoKernel) as
    | EvoKernelService
    | undefined;
  const evoRoot = resolveEvoRoot(config.evoRoot ?? kernel?.evoRoot);
  const store = new UserModelStore(evoRoot, kernel?.redactor);

  return ctx.effect(() => {
    if (typeof ctx.provide === 'function') ctx.provide('evoUserModel', store);
    if (typeof ctx.set === 'function') ctx.set('evoUserModel', store);
    else ctx.evoUserModel = store;

    const offCorrection = ctx.on('user/correction', (payload: Record<string, unknown>) => {
      const text = typeof payload?.correction === 'string' ? payload.correction : '';
      const sessionId =
        typeof payload?.sessionId === 'string' ? payload.sessionId : 'default-session';
      if (text) {
        store.recordUserCorrection(text, {
          sessionId,
          gitDiffSummary:
            typeof payload?.gitDiffSummary === 'string' ? payload.gitDiffSummary : undefined,
        });
      }
    });

    return () => {
      offCorrection();
      if (typeof ctx.set === 'function') ctx.set('evoUserModel', undefined);
      else if (ctx.evoUserModel === store) delete ctx.evoUserModel;
    };
  });
}

export { UserModelStore } from '../memory/store.js';
