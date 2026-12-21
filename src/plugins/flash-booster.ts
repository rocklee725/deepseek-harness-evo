/**
 * Cordis 插件：L2 DeepSeek-V4.1-Flash 弱模型战力放大与极端省钱引擎
 */

import { FlashBooster } from '../flash-booster/booster.js';
import {
  resolveEvoRoot,
  type CordisLikeContext,
  type Disposer,
  type EvoRootConfig,
  type FlashBoosterConfig,
} from '../types.js';
import type { EvoKernelService } from './kernel.js';

export const name = 'evo-flash-booster';
export const inject = ['evoKernel'];

export interface FlashBoosterPluginConfig extends EvoRootConfig, Partial<FlashBoosterConfig> {}

export function apply(ctx: CordisLikeContext, config: FlashBoosterPluginConfig = {}): Disposer {
  const kernel = (typeof ctx.get === 'function' ? ctx.get('evoKernel') : ctx.evoKernel) as
    | EvoKernelService
    | undefined;
  const evoRoot = resolveEvoRoot(config.evoRoot ?? kernel?.evoRoot);
  const booster = new FlashBooster(evoRoot, config);

  return ctx.effect(() => {
    if (typeof ctx.provide === 'function') ctx.provide('evoFlashBooster', booster);
    if (typeof ctx.set === 'function') ctx.set('evoFlashBooster', booster);
    else ctx.evoFlashBooster = booster;

    // 通过 ctx.on 注册可逆的工具输出裁切 waterfall 监听器，防止长日志撑爆 Flash 上下文
    // 注意：真实 Cordis 中 ctx.on() 注册监听器，ctx.waterfall() 用于分发事件而非注册监听
    const offCompact = ctx.on(
      'tools/after-output',
      (
        toolName: unknown,
        rawOutput: unknown,
        next?: (t: unknown, out: unknown) => unknown
      ) => {
        const compacted =
          typeof rawOutput === 'string'
            ? booster.compactToolOutput(
                typeof toolName === 'string' ? toolName : 'tool',
                rawOutput
              )
            : rawOutput;
        return typeof next === 'function' ? next(toolName, compacted) : compacted;
      }
    );

    return () => {
      offCompact();
      if (typeof ctx.set === 'function') ctx.set('evoFlashBooster', undefined);
      else if (ctx.evoFlashBooster === booster) delete ctx.evoFlashBooster;
    };
  });
}

export { DEFAULT_FLASH_BOOSTER_CONFIG, FlashBooster } from '../flash-booster/booster.js';
