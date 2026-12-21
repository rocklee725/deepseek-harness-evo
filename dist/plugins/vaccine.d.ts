/**
 * Cordis 插件：L2 失败疫苗 Pre-Tool Hook（warn / block / rewrite）
 */
import { type CordisLikeContext, type Disposer, type EvoRootConfig } from '../types.js';
export declare const name = "evo-vaccine";
export declare const inject: string[];
export interface ToolExecutionRequest {
    toolName: string;
    args: unknown;
    cwd?: string;
    sessionId?: string;
    blocked?: boolean;
    reason?: string;
    hint?: string;
    warnings?: string[];
}
export declare function apply(ctx: CordisLikeContext, config?: EvoRootConfig): Disposer;
export { VaccineEngine } from '../vaccine/engine.js';
//# sourceMappingURL=vaccine.d.ts.map