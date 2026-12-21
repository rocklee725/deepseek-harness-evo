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

    // 监听 DSH 标准 session/event（兼容真实 2 参数 (session, event) 与旧 1 参数 payload 格式）
    const offSessionEvent = ctx.on('session/event', (sessionOrPayload: unknown, maybeEvent?: unknown) => {
      try {
        const isTwoArg = maybeEvent !== undefined;
        const sessionObj = (isTwoArg && sessionOrPayload && typeof sessionOrPayload === 'object'
          ? sessionOrPayload
          : undefined) as Record<string, unknown> | undefined;
        const eventObj = ((isTwoArg ? maybeEvent : sessionOrPayload) &&
        typeof (isTwoArg ? maybeEvent : sessionOrPayload) === 'object'
          ? (isTwoArg ? maybeEvent : sessionOrPayload)
          : {}) as Record<string, unknown>;

        const sessionId =
          typeof sessionObj?.id === 'string' && sessionObj.id
            ? sessionObj.id
            : typeof eventObj.sessionId === 'string' && eventObj.sessionId
              ? eventObj.sessionId
              : 'default-session';

        const eventType = typeof eventObj.type === 'string' ? eventObj.type : 'user/message';
        const allowedKinds = new Set([
          'session/start',
          'prompt/system',
          'user/message',
          'user/interrupt',
          'assistant/reasoning',
          'assistant/message',
          'tool/before',
          'tool/after',
          'tool/blocked_by_vaccine',
          'skill/loaded',
          'git/diff_captured',
          'session/end',
        ]);
        const kind = (allowedKinds.has(eventType) ? eventType : 'user/message') as
          | 'session/start'
          | 'prompt/system'
          | 'user/message'
          | 'user/interrupt'
          | 'assistant/reasoning'
          | 'assistant/message'
          | 'tool/before'
          | 'tool/after'
          | 'tool/blocked_by_vaccine'
          | 'skill/loaded'
          | 'git/diff_captured'
          | 'session/end';

        const payload =
          isTwoArg && eventObj.data && typeof eventObj.data === 'object'
            ? { type: eventType, ...(eventObj.data as Record<string, unknown>) }
            : eventObj;

        store.append({
          sessionId,
          kind,
          payload,
        });
      } catch {
        // 避免轨迹记录异常影响真实对话流程
      }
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
