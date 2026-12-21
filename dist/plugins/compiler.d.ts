/**
 * Cordis 插件：L3 Skill-to-Code 确定性插件编译器
 */
import { type CordisLikeContext, type Disposer, type EvoRootConfig } from '../types.js';
export declare const name = "evo-compiler";
export declare const inject: string[];
export declare function apply(ctx: CordisLikeContext, config?: EvoRootConfig): Disposer;
export { SkillCompiler } from '../compiler/skill-compiler.js';
//# sourceMappingURL=compiler.d.ts.map