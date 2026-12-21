/**
 * Cordis 插件：L2 Hermes 渐进披露技能闭环
 */

import { SkillLoopManager } from '../skill-loop/manager.js';
import type { TrajectoryStore } from '../trajectory/store.js';
import { resolveEvoRoot, type CordisLikeContext, type Disposer, type EvoRootConfig } from '../types.js';
import type { EvoKernelService } from './kernel.js';

export const name = 'evo-skill-loop';
export const inject = ['evoKernel', 'evoTrajectory'];

export interface SkillLoopPluginConfig extends EvoRootConfig {
  progressiveDisclosure?: boolean;
  summaryTokenBudget?: number;
  minDistillMatches?: number;
}

export function apply(ctx: CordisLikeContext, config: SkillLoopPluginConfig = {}): Disposer {
  const kernel = (typeof ctx.get === 'function' ? ctx.get('evoKernel') : ctx.evoKernel) as
    | EvoKernelService
    | undefined;
  const trajectory = (
    typeof ctx.get === 'function' ? ctx.get('evoTrajectory') : ctx.evoTrajectory
  ) as TrajectoryStore;
  const evoRoot = resolveEvoRoot(config.evoRoot ?? kernel?.evoRoot);
  const summaryTokenBudget = config.summaryTokenBudget ?? 600;
  const progressiveDisclosure = config.progressiveDisclosure ?? true;

  const manager = new SkillLoopManager(evoRoot, trajectory, kernel?.redactor);

  return ctx.effect(() => {
    if (typeof ctx.provide === 'function') ctx.provide('evoSkillLoop', manager);
    if (typeof ctx.set === 'function') ctx.set('evoSkillLoop', manager);
    else ctx.evoSkillLoop = manager;

    // 仅在渐进披露模式下向 prompt/summaries waterfall 注入预算内摘要
    const offWaterfall =
      progressiveDisclosure && typeof ctx.waterfall === 'function'
        ? ctx.waterfall(
            'evo/skill-summaries',
            (current: unknown[], next: (val: unknown[]) => unknown[]) => {
              const summaries = manager.listSummaries(summaryTokenBudget);
              return next([...(Array.isArray(current) ? current : []), ...summaries]);
            }
          )
        : () => {};

    return () => {
      offWaterfall();
      if (typeof ctx.set === 'function') ctx.set('evoSkillLoop', undefined);
      else if (ctx.evoSkillLoop === manager) delete ctx.evoSkillLoop;
    };
  });
}

export { SkillLoopManager } from '../skill-loop/manager.js';
