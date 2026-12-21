/**
 * Cordis 插件：L2 DeepSeek-V4.1-Flash 弱模型战力放大与极端省钱引擎
 */
import { type CordisLikeContext, type Disposer, type EvoRootConfig, type FlashBoosterConfig } from '../types.js';
export declare const name = "evo-flash-booster";
export declare const inject: string[];
export interface FlashBoosterPluginConfig extends EvoRootConfig, Partial<FlashBoosterConfig> {
}
export declare function apply(ctx: CordisLikeContext, config?: FlashBoosterPluginConfig): Disposer;
export { DEFAULT_FLASH_BOOSTER_CONFIG, FlashBooster } from '../flash-booster/booster.js';
//# sourceMappingURL=flash-booster.d.ts.map