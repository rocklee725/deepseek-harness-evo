/**
 * Cordis 插件：L3 夜间做梦巩固与 Skill GC（evo-dreamer）
 */
import { type CordisLikeContext, type Disposer, type EvoRootConfig } from '../types.js';
export declare const name = "evo-dreamer";
export declare const inject: string[];
export interface DreamerPluginConfig extends EvoRootConfig {
    schedule?: string;
    staleDays?: number;
    similarityThreshold?: number;
    autoSchedule?: boolean;
    checkIntervalMs?: number;
}
export declare function apply(ctx: CordisLikeContext, config?: DreamerPluginConfig): Disposer;
export { EvoDreamer } from '../dreamer/dreamer.js';
//# sourceMappingURL=dreamer.d.ts.map