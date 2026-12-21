/**
 * Cordis 插件：L3 安全进化闸门（Shadow Replay 模拟考 + Canary 灰度熔断 + 秒级回滚）
 */

import { EvolutionGatekeeper } from '../gatekeeper/gatekeeper.js';
import { ImmutableKernelLock } from '../kernel/lock.js';
import type { SkillLoopManager } from '../skill-loop/manager.js';
import { resolveEvoRoot, type AutonomyLevel, type CordisLikeContext, type Disposer, type EvoRootConfig } from '../types.js';
import type { EvoKernelService } from './kernel.js';

export const name = 'evo-gatekeeper';
export const inject = ['evoKernel', 'evoTrajectory', 'evoSkillLoop'];

export interface GatekeeperPluginConfig extends EvoRootConfig {
  defaultAutonomyLevel?: AutonomyLevel;
}

export function apply(ctx: CordisLikeContext, config: GatekeeperPluginConfig = {}): Disposer {
  const kernel = (typeof ctx.get === 'function' ? ctx.get('evoKernel') : ctx.evoKernel) as
    | EvoKernelService
    | undefined;
  const skillLoop = (
    typeof ctx.get === 'function' ? ctx.get('evoSkillLoop') : ctx.evoSkillLoop
  ) as SkillLoopManager;
  const evoRoot = resolveEvoRoot(config.evoRoot ?? kernel?.evoRoot);

  const kernelLock = new ImmutableKernelLock(evoRoot);
  kernelLock.initializeLock();

  const gatekeeper = new EvolutionGatekeeper(evoRoot, {
    kernelLock,
    skillManager: skillLoop,
    guard: kernel?.guard,
    defaultAutonomyLevel: config.defaultAutonomyLevel ?? 2,
  });

  const interruptedSessions = new Set<string>();

  return ctx.effect(() => {
    if (typeof ctx.provide === 'function') ctx.provide('evoKernelLock', kernelLock);
    if (typeof ctx.set === 'function') ctx.set('evoKernelLock', kernelLock);
    else ctx.evoKernelLock = kernelLock;

    if (typeof ctx.provide === 'function') ctx.provide('evoGatekeeper', gatekeeper);
    if (typeof ctx.set === 'function') ctx.set('evoGatekeeper', gatekeeper);
    else ctx.evoGatekeeper = gatekeeper;

    const offInterrupt = ctx.on('user/interrupt', (payload: Record<string, unknown>) => {
      const sessionId =
        typeof payload?.sessionId === 'string' ? payload.sessionId : 'default-session';
      interruptedSessions.add(sessionId);
    });

    const offSessionEnd = ctx.on('session/end', (payload: Record<string, unknown>) => {
      const sessionId =
        typeof payload?.sessionId === 'string' ? payload.sessionId : 'default-session';
      const interrupted = Boolean(payload?.interrupted) || interruptedSessions.has(sessionId);
      const succeeded = !interrupted && payload?.succeeded !== false;
      interruptedSessions.delete(sessionId);

      // 自动结算所有活跃 Canary 灰度提案，触发异常秒级熔断回滚
      for (const proposalId of gatekeeper.getActiveCanaryIds()) {
        gatekeeper.observeCanarySession(proposalId, {
          sessionId,
          interrupted,
          succeeded,
        });
      }
    });

    return () => {
      offInterrupt();
      offSessionEnd();
      interruptedSessions.clear();
      if (typeof ctx.set === 'function') {
        ctx.set('evoGatekeeper', undefined);
        ctx.set('evoKernelLock', undefined);
      } else {
        if (ctx.evoGatekeeper === gatekeeper) delete ctx.evoGatekeeper;
        if (ctx.evoKernelLock === kernelLock) delete ctx.evoKernelLock;
      }
    };
  });
}

export { EvolutionGatekeeper } from '../gatekeeper/gatekeeper.js';
export { ImmutableKernelLock, KernelTamperError } from '../kernel/lock.js';
