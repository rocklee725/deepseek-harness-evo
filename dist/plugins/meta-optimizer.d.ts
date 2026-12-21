/**
 * Cordis 插件：L3 元优化器（根据真实指标反向提交策略调优提案，严格走异构审计+人工审批）
 */
import { type CordisLikeContext, type Disposer, type EvoRootConfig } from '../types.js';
export declare const name = "evo-meta-optimizer";
export declare const inject: string[];
export declare function apply(ctx: CordisLikeContext, config?: EvoRootConfig): Disposer;
export { DEFAULT_META_CONFIG, MetaOptimizer } from '../meta/optimizer.js';
//# sourceMappingURL=meta-optimizer.d.ts.map