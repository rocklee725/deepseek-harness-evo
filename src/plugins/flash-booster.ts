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

    // 注册可逆的工具输出裁切 waterfall，防止长日志撑爆 Flash 上下文
    const offCompact =
      typeof ctx.waterfall === 'function'
        ? ctx.waterfall(
            'tools/after-output',
            (
              toolName: string,
              rawOutput: string,
              next: (t: string, out: string) => string
            ) => {
              const compacted = booster.compactToolOutput(toolName, rawOutput);
              return next(toolName, compacted);
            }
          )
        : () => {};

    return () => {
      offCompact();
      if (typeof ctx.set === 'function') ctx.set('evoFlashBooster', undefined);
      else if (ctx.evoFlashBooster === booster) delete ctx.evoFlashBooster;
    };
  });
}

export { DEFAULT_FLASH_BOOSTER_CONFIG, FlashBooster } from '../flash-booster/booster.js';
