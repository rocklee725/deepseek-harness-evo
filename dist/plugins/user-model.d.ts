/**
 * Cordis 插件：L2 隐式用户建模与纠错偏好规则
 */
import { type CordisLikeContext, type Disposer, type EvoRootConfig } from '../types.js';
export declare const name = "evo-user-model";
export declare const inject: string[];
export declare function apply(ctx: CordisLikeContext, config?: EvoRootConfig): Disposer;
export { UserModelStore } from '../memory/store.js';
//# sourceMappingURL=user-model.d.ts.map