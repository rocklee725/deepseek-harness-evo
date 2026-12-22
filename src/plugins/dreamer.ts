/**
 * Cordis 插件：L3 夜间做梦巩固与 Skill GC（evo-dreamer）
 */

import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { EvoDreamer } from '../dreamer/dreamer.js';
import type { FlashBooster } from '../flash-booster/booster.js';
import type { EvolutionGatekeeper } from '../gatekeeper/gatekeeper.js';
import type { SkillLoopManager } from '../skill-loop/manager.js';
import type { TelemetryCollector } from '../telemetry/collector.js';
import { resolveEvoRoot, type CordisLikeContext, type Disposer, type EvoRootConfig } from '../types.js';
import type { EvoKernelService } from './kernel.js';

export const name = 'evo-dreamer';
export const inject = [
  'evoKernel',
  'evoSkillLoop',
  'evoTelemetry',
  'evoFlashBooster',
  'evoGatekeeper',
];

export interface DreamerPluginConfig extends EvoRootConfig {
  schedule?: string;
  staleDays?: number;
  similarityThreshold?: number;
  autoSchedule?: boolean;
  checkIntervalMs?: number;
}

export function apply(ctx: CordisLikeContext, config: DreamerPluginConfig = {}): Disposer {
  const kernel = (typeof ctx.get === 'function' ? ctx.get('evoKernel') : ctx.evoKernel) as
    | EvoKernelService
    | undefined;
  const skillLoop = (
    typeof ctx.get === 'function' ? ctx.get('evoSkillLoop') : ctx.evoSkillLoop
  ) as SkillLoopManager;
  const telemetry = (
    typeof ctx.get === 'function' ? ctx.get('evoTelemetry') : ctx.evoTelemetry
  ) as TelemetryCollector;
  const flashBooster = (
    typeof ctx.get === 'function' ? ctx.get('evoFlashBooster') : ctx.evoFlashBooster
  ) as FlashBooster;
  const gatekeeper = (
    typeof ctx.get === 'function' ? ctx.get('evoGatekeeper') : ctx.evoGatekeeper
  ) as EvolutionGatekeeper;

  const evoRoot = resolveEvoRoot(config.evoRoot ?? kernel?.evoRoot);
  const dreamer = new EvoDreamer(evoRoot, {
    skillManager: skillLoop,
    telemetry,
    flashBooster,
    gatekeeper,
  });

  return ctx.effect(() => {
    if (typeof ctx.provide === 'function') ctx.provide('evoDreamer', dreamer);
    if (typeof ctx.set === 'function') ctx.set('evoDreamer', dreamer);
    else ctx.evoDreamer = dreamer;

    const offSchedule = ctx.on('schedule/dreaming', (payload: Record<string, unknown>) => {
      dreamer.runConsolidation({
        dryRun: Boolean(payload?.dryRun),
        staleDays:
          typeof payload?.staleDays === 'number' ? payload.staleDays : config.staleDays,
        similarityThreshold:
          typeof payload?.similarityThreshold === 'number'
            ? payload.similarityThreshold
            : config.similarityThreshold,
      });
    });

    // 轻量每日自动巩固定时器（当天报告已存在则跳过，绝不重复烧预算，不阻止进程退出）
    let autoTimer: NodeJS.Timeout | undefined;
    if (config.autoSchedule !== false) {
      const intervalMs = Math.max(50, config.checkIntervalMs ?? 6 * 60 * 60 * 1000);
      const runDailyIfDue = () => {
        try {
          const today = new Date().toISOString().slice(0, 10);
          const todayReport = nodePath.join(evoRoot, 'reports', `${today}-evolution.md`);
          if (fs.existsSync(todayReport)) return;
          dreamer.runConsolidation({
            dryRun: false,
            staleDays: config.staleDays,
            similarityThreshold: config.similarityThreshold,
          });
        } catch {
          // 自动整理异常绝不影响宿主运行
        }
      };
      autoTimer = setInterval(runDailyIfDue, intervalMs);
      if (typeof autoTimer.unref === 'function') {
        autoTimer.unref();
      }
    }

    return () => {
      offSchedule();
      if (autoTimer) {
        clearInterval(autoTimer);
        autoTimer = undefined;
      }
      if (typeof ctx.set === 'function') ctx.set('evoDreamer', undefined);
      else if (ctx.evoDreamer === dreamer) delete ctx.evoDreamer;
    };
  });
}

export { EvoDreamer } from '../dreamer/dreamer.js';
