/**
 * Cordis 插件：L4 Evolution Lineage 可视化治理看板
 */

import { EvolutionDashboardServer } from '../dashboard/server.js';
import type { EvoDreamer } from '../dreamer/dreamer.js';
import type { FlashBooster } from '../flash-booster/booster.js';
import type { EvolutionGatekeeper } from '../gatekeeper/gatekeeper.js';
import type { ImmutableKernelLock } from '../kernel/lock.js';
import { EvoNotebookStore } from '../memory/notebook.js';
import { PromptCoach } from '../prompt-coach/coach.js';
import { MagpieTierBridge } from '../routing/magpie-bridge.js';
import type { SkillLoopManager } from '../skill-loop/manager.js';
import type { VaccineEngine } from '../vaccine/engine.js';
import {
  resolveEvoRoot,
  type CordisLikeContext,
  type Disposer,
  type EvoRootConfig,
  type MagpieTierRoutingConfig,
} from '../types.js';
import type { EvoKernelService } from './kernel.js';

export const name = 'evo-dashboard';
export const inject = [
  'evoKernel',
  'evoKernelLock',
  'evoSkillLoop',
  'evoVaccine',
  'evoFlashBooster',
  'evoGatekeeper',
  'evoDreamer',
];

export interface DashboardPluginConfig extends EvoRootConfig {
  autoStart?: boolean;
  port?: number;
  magpie?: Partial<MagpieTierRoutingConfig>;
}

export function apply(ctx: CordisLikeContext, config: DashboardPluginConfig = {}): Disposer {
  const kernel = (typeof ctx.get === 'function' ? ctx.get('evoKernel') : ctx.evoKernel) as
    | EvoKernelService
    | undefined;
  const kernelLock = (
    typeof ctx.get === 'function' ? ctx.get('evoKernelLock') : ctx.evoKernelLock
  ) as ImmutableKernelLock;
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
  const dreamer = (
    typeof ctx.get === 'function' ? ctx.get('evoDreamer') : ctx.evoDreamer
  ) as EvoDreamer | undefined;

  const evoRoot = resolveEvoRoot(config.evoRoot ?? kernel?.evoRoot);
  const existingNotebook = (
    typeof ctx.get === 'function' ? ctx.get('evoNotebook') : ctx.evoNotebook
  ) as EvoNotebookStore | undefined;
  const notebook = existingNotebook ?? new EvoNotebookStore(evoRoot, kernel?.redactor);
  const magpieBridge = new MagpieTierBridge(config.magpie, { evoRoot });
  const promptCoach = new PromptCoach(evoRoot, {
    magpieBridge,
    notebook,
    redactor: kernel?.redactor,
  });
  const dashboard = new EvolutionDashboardServer(evoRoot, {
    kernelLock,
    skillManager: skillLoop,
    vaccine,
    flashBooster,
    gatekeeper,
    dreamer,
    magpieBridge,
    notebook,
    promptCoach,
  });

  if (config.autoStart) {
    dashboard.start(config.port ?? 4318).catch((err) => {
      console.warn('[dsh-evo-dashboard] 本地看板自动启动失败:', err instanceof Error ? err.message : err);
    });
  }

  return ctx.effect(() => {
    if (typeof ctx.provide === 'function') ctx.provide('evoDashboard', dashboard);
    if (typeof ctx.set === 'function') ctx.set('evoDashboard', dashboard);
    else ctx.evoDashboard = dashboard;

    return () => {
      void dashboard.stop();
      if (typeof ctx.set === 'function') ctx.set('evoDashboard', undefined);
      else if (ctx.evoDashboard === dashboard) delete ctx.evoDashboard;
    };
  });
}

export { EvolutionDashboardServer } from '../dashboard/server.js';
