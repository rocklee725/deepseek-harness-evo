/**
 * Cordis 插件：L2 Hermes 渐进披露技能闭环
 */
import { type CordisLikeContext, type Disposer, type EvoRootConfig } from '../types.js';
export declare const name = "evo-skill-loop";
export declare const inject: string[];
export interface SkillLoopPluginConfig extends EvoRootConfig {
    progressiveDisclosure?: boolean;
    summaryTokenBudget?: number;
    minDistillMatches?: number;
}
export declare function apply(ctx: CordisLikeContext, config?: SkillLoopPluginConfig): Disposer;
export { SkillLoopManager } from '../skill-loop/manager.js';
//# sourceMappingURL=skill-loop.d.ts.map