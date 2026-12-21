/**
 * Cordis 插件：L3 安全进化闸门（Shadow Replay 模拟考 + Canary 灰度熔断 + 秒级回滚）
 */
import { type AutonomyLevel, type CordisLikeContext, type Disposer, type EvoRootConfig } from '../types.js';
export declare const name = "evo-gatekeeper";
export declare const inject: string[];
export interface GatekeeperPluginConfig extends EvoRootConfig {
    defaultAutonomyLevel?: AutonomyLevel;
}
export declare function apply(ctx: CordisLikeContext, config?: GatekeeperPluginConfig): Disposer;
export { EvolutionGatekeeper } from '../gatekeeper/gatekeeper.js';
export { ImmutableKernelLock, KernelTamperError } from '../kernel/lock.js';
//# sourceMappingURL=gatekeeper.d.ts.map