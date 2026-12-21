/**
 * Cordis 插件：L1 Append-Only 轨迹存储与分叉服务
 */
import { type CordisLikeContext, type Disposer, type EvoRootConfig } from '../types.js';
export declare const name = "evo-trajectory";
export declare const inject: string[];
export declare function apply(ctx: CordisLikeContext, config?: EvoRootConfig): Disposer;
export { TrajectoryStore } from '../trajectory/store.js';
//# sourceMappingURL=trajectory.d.ts.map