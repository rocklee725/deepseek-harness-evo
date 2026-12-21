/**
 * Cordis 插件：L3 隐式满意度遥测采集与 git diff 纠错回流
 */

import type { UserModelStore } from '../memory/store.js';
import { TelemetryCollector } from '../telemetry/collector.js';
import type { TrajectoryStore } from '../trajectory/store.js';
import { resolveEvoRoot, type CordisLikeContext, type Disposer, type EvoRootConfig } from '../types.js';
import type { EvoKernelService } from './kernel.js';

export const name = 'evo-telemetry';
export const inject = ['evoKernel', 'evoTrajectory', 'evoUserModel'];

export function apply(ctx: CordisLikeContext, config: EvoRootConfig = {}): Disposer {
  const kernel = (typeof ctx.get === 'function' ? ctx.get('evoKernel') : ctx.evoKernel) as
    | EvoKernelService
    | undefined;
  const trajectory = (
    typeof ctx.get === 'function' ? ctx.get('evoTrajectory') : ctx.evoTrajectory
  ) as TrajectoryStore | undefined;
  const userModel = (
    typeof ctx.get === 'function' ? ctx.get('evoUserModel') : ctx.evoUserModel
  ) as UserModelStore | undefined;
  const evoRoot = resolveEvoRoot(config.evoRoot ?? kernel?.evoRoot);

  const collector = new TelemetryCollector(evoRoot, {
    redactor: kernel?.redactor,
    trajectoryStore: trajectory,
    userModelStore: userModel,
  });

  return ctx.effect(() => {
    if (typeof ctx.provide === 'function') ctx.provide('evoTelemetry', collector);
    if (typeof ctx.set === 'function') ctx.set('evoTelemetry', collector);
    else ctx.evoTelemetry = collector;

    const offInterrupt = ctx.on('user/interrupt', (payload: Record<string, unknown>) => {
      const sessionId =
        typeof payload?.sessionId === 'string' ? payload.sessionId : 'default-session';
      collector.recordSignal({
        sessionId,
        signal: 'user_interrupt',
        details: payload ?? {},
      });
    });

    const offToolAfter = ctx.on('tool/after', (payload: Record<string, unknown>) => {
      if (payload?.error) {
        const sessionId =
          typeof payload.sessionId === 'string' ? payload.sessionId : 'default-session';
        const toolName = typeof payload.toolName === 'string' ? payload.toolName : 'unknown';
        collector.recordToolError(sessionId, toolName, String(payload.error));
      }
    });

    const offGitDiff = ctx.on('git/diff', (payload: Record<string, unknown>) => {
      const sessionId =
        typeof payload?.sessionId === 'string' ? payload.sessionId : 'default-session';
      const diff = typeof payload?.diff === 'string' ? payload.diff : '';
      if (diff) {
        collector.captureGitDiffCorrection(
          sessionId,
          diff,
          typeof payload?.summary === 'string' ? payload.summary : undefined
        );
      }
    });

    return () => {
      offInterrupt();
      offToolAfter();
      offGitDiff();
      collector.close();
      if (typeof ctx.set === 'function') ctx.set('evoTelemetry', undefined);
      else if (ctx.evoTelemetry === collector) delete ctx.evoTelemetry;
    };
  });
}

export { DEFAULT_SIGNAL_WEIGHTS, TelemetryCollector } from '../telemetry/collector.js';
