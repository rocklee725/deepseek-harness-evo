/**
 * Cordis 插件：L3 隐式满意度遥测采集与 git diff 纠错回流
 */
import { type CordisLikeContext, type Disposer, type EvoRootConfig } from '../types.js';
export declare const name = "evo-telemetry";
export declare const inject: string[];
export declare function apply(ctx: CordisLikeContext, config?: EvoRootConfig): Disposer;
export { DEFAULT_SIGNAL_WEIGHTS, TelemetryCollector } from '../telemetry/collector.js';
//# sourceMappingURL=telemetry.d.ts.map