/**
 * Cordis 插件：L4 Evolution Lineage 可视化治理看板
 */

import { EvolutionDashboardServer, type WebServerLike } from '../dashboard/server.js';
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
  standalone?: boolean;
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

  const webCandidate = (typeof ctx.get === 'function' ? ctx.get('webServer') : ctx.webServer) as
    | Partial<WebServerLike>
    | undefined;
  const directWebServer =
    webCandidate && typeof webCandidate.register === 'function'
      ? (webCandidate as WebServerLike)
      : undefined;

  return ctx.effect(() => {
    let webDispose: (() => void) | undefined;
    let injectWebDispose: Disposer | undefined;

    const mountWebServer = (ws: WebServerLike): Disposer => {
      void dashboard.stop();
      const off = dashboard.registerOnWebServer(ws);
      return () => {
        try {
          off();
        } catch {
          // 忽略路由卸载异常
        }
      };
    };

    if (directWebServer) {
      // 宿主同源代理已就绪：绝不绑定旧端口 4318，杜绝绕过鉴权
      webDispose = mountWebServer(directWebServer);
    } else if (typeof ctx.inject === 'function') {
      // 支持 DSH 桌面端延迟就绪的 webServer；仅显式 standalone: true 时才监听旧端口
      const d = ctx.inject(['webServer'], (wctx) => {
        const svc = (
          typeof wctx.get === 'function' ? wctx.get('webServer') : wctx.webServer
        ) as Partial<WebServerLike> | undefined;
        if (!svc || typeof svc.register !== 'function') return;
        const bind = () => mountWebServer(svc as WebServerLike);
        if (typeof wctx.effect === 'function') {
          return wctx.effect(bind);
        }
        return bind();
      });
      if (typeof d === 'function') injectWebDispose = d;

      if (config.standalone === true && config.autoStart !== false) {
        dashboard.start(config.port ?? 4318).catch((err) => {
          console.warn(
            '[dsh-evo-dashboard] 本地看板独立模式启动失败:',
            err instanceof Error ? err.message : err
          );
        });
      }
    } else if (config.autoStart) {
      dashboard.start(config.port ?? 4318).catch((err) => {
        console.warn(
          '[dsh-evo-dashboard] 本地看板自动启动失败:',
          err instanceof Error ? err.message : err
        );
      });
    }

    if (typeof ctx.provide === 'function') ctx.provide('evoDashboard', dashboard);
    if (typeof ctx.set === 'function') ctx.set('evoDashboard', dashboard);
    else ctx.evoDashboard = dashboard;

    return () => {
      webDispose?.();
      injectWebDispose?.();
      void dashboard.stop();
      if (typeof ctx.set === 'function') ctx.set('evoDashboard', undefined);
      else if (ctx.evoDashboard === dashboard) delete ctx.evoDashboard;
    };
  });
}

export { EvolutionDashboardServer } from '../dashboard/server.js';
