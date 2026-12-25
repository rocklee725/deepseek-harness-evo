/**
 * Cordis 插件：L4 Evolution Lineage 可视化治理看板
 */
import { type CordisLikeContext, type Disposer, type EvoRootConfig, type MagpieTierRoutingConfig } from '../types.js';
export declare const name = "evo-dashboard";
export declare const inject: string[];
export interface DashboardPluginConfig extends EvoRootConfig {
    autoStart?: boolean;
    standalone?: boolean;
    port?: number;
    magpie?: Partial<MagpieTierRoutingConfig>;
}
export declare function apply(ctx: CordisLikeContext, config?: DashboardPluginConfig): Disposer;
export { EvolutionDashboardServer } from '../dashboard/server.js';
//# sourceMappingURL=dashboard.d.ts.map