/**
 * Cordis 插件：L2 失败疫苗 Pre-Tool Hook（warn / block / rewrite）
 */

import type { TrajectoryStore } from '../trajectory/store.js';
import { resolveEvoRoot, type CordisLikeContext, type Disposer, type EvoRootConfig } from '../types.js';
import { VaccineEngine } from '../vaccine/engine.js';
import type { EvoKernelService } from './kernel.js';

export const name = 'evo-vaccine';
export const inject = ['evoKernel', 'evoTrajectory'];

export interface ToolExecutionRequest {
  toolName: string;
  args: unknown;
  cwd?: string;
  sessionId?: string;
  blocked?: boolean;
  reason?: string;
  hint?: string;
  warnings?: string[];
}

export function apply(ctx: CordisLikeContext, config: EvoRootConfig = {}): Disposer {
  const kernel = (typeof ctx.get === 'function' ? ctx.get('evoKernel') : ctx.evoKernel) as
    | EvoKernelService
    | undefined;
  const trajectory = (
    typeof ctx.get === 'function' ? ctx.get('evoTrajectory') : ctx.evoTrajectory
  ) as TrajectoryStore | undefined;
  const evoRoot = resolveEvoRoot(config.evoRoot ?? kernel?.evoRoot);

  const engine = new VaccineEngine(evoRoot, {
    trajectoryStore: trajectory,
    redactor: kernel?.redactor,
  });

  return ctx.effect(() => {
    if (typeof ctx.provide === 'function') ctx.provide('evoVaccine', engine);
    if (typeof ctx.set === 'function') ctx.set('evoVaccine', engine);
    else ctx.evoVaccine = engine;

    // 通过 ctx.on 注册可逆的 Pre-Tool Hook（真实 Cordis 中 ctx.on 注册监听器，ctx.waterfall 用于分发）
    const offWaterfall = ctx.on(
      'tools/before-execute',
      (req: ToolExecutionRequest, next?: (r: ToolExecutionRequest) => ToolExecutionRequest) => {
        if (!req || typeof req !== 'object' || typeof req.toolName !== 'string') {
          return typeof next === 'function' ? next(req) : req;
        }
        const decision = engine.inspectToolCall(
          req.toolName,
          req.args,
          req.cwd ?? process.cwd(),
          req.sessionId
        );

        if (decision.action === 'block') {
          // 短路不调用 next()，直接阻断工具执行并附带纠错引导
          return {
            ...req,
            blocked: true,
            reason: decision.reason,
            hint: decision.hint,
          };
        }
        if (decision.action === 'rewrite') {
          // 原地改写参数后直接放行，省去一轮重试 Token
          const updated: ToolExecutionRequest = {
            ...req,
            args: decision.rewrittenArgs,
            hint: decision.hint,
          };
          return typeof next === 'function' ? next(updated) : updated;
        }
        if (decision.action === 'warn') {
          const updated: ToolExecutionRequest = {
            ...req,
            warnings: [...(req.warnings ?? []), decision.hint],
          };
          return typeof next === 'function' ? next(updated) : updated;
        }
        return typeof next === 'function' ? next(req) : req;
      }
    );

    return () => {
      offWaterfall();
      if (typeof ctx.set === 'function') ctx.set('evoVaccine', undefined);
      else if (ctx.evoVaccine === engine) delete ctx.evoVaccine;
    };
  });
}

export { VaccineEngine } from '../vaccine/engine.js';
