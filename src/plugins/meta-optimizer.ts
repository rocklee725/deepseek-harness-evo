/**
 * Cordis 插件：L3 元优化器（根据真实指标反向提交策略调优提案，严格走异构审计+人工审批）
 */

import type { FlashBooster } from '../flash-booster/booster.js';
import type { EvolutionGatekeeper } from '../gatekeeper/gatekeeper.js';
import { MetaOptimizer } from '../meta/optimizer.js';
import type { SkillLoopManager } from '../skill-loop/manager.js';
import type { VaccineEngine } from '../vaccine/engine.js';
import { resolveEvoRoot, type CordisLikeContext, type Disposer, type EvoRootConfig } from '../types.js';
import type { EvoKernelService } from './kernel.js';

export const name = 'evo-meta-optimizer';
export const inject = [
  'evoKernel',
  'evoSkillLoop',
  'evoVaccine',
  'evoFlashBooster',
  'evoGatekeeper',
];

export function apply(ctx: CordisLikeContext, config: EvoRootConfig = {}): Disposer {
  const kernel = (typeof ctx.get === 'function' ? ctx.get('evoKernel') : ctx.evoKernel) as
    | EvoKernelService
    | undefined;
  const skillLoop = (
    typeof ctx.get === 'function' ? ctx.get('evoSkillLoop') : ctx.evoSkillLoop
  ) as SkillLoopManager;
  const vaccine = (
    typeof ctx.get === 'function' ? ctx.get('evoVaccine') : ctx.evoVaccine
  ) as VaccineEngine;
  const flashBooster = (
    typeof ctx.get === 'function' ? ctx.get('evoFlashBooster') : ctx.evoFlashBooster
  ) as FlashBooster;
  const gatekeeper = (
    typeof ctx.get === 'function' ? ctx.get('evoGatekeeper') : ctx.evoGatekeeper
  ) as EvolutionGatekeeper;

  const evoRoot = resolveEvoRoot(config.evoRoot ?? kernel?.evoRoot);
  const optimizer = new MetaOptimizer(evoRoot, {
    skillManager: skillLoop,
    vaccine,
    flashBooster,
    gatekeeper,
  });

  return ctx.effect(() => {
    if (typeof ctx.provide === 'function') ctx.provide('evoMetaOptimizer', optimizer);
    if (typeof ctx.set === 'function') ctx.set('evoMetaOptimizer', optimizer);
    else ctx.evoMetaOptimizer = optimizer;

    return () => {
      if (typeof ctx.set === 'function') ctx.set('evoMetaOptimizer', undefined);
      else if (ctx.evoMetaOptimizer === optimizer) delete ctx.evoMetaOptimizer;
    };
  });
}

export { DEFAULT_META_CONFIG, MetaOptimizer } from '../meta/optimizer.js';
