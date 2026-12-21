/**
 * Cordis 插件：L0 不可变安全内核（强制脱敏与 kernel/ 只读守卫）
 */
import { ImmutableKernelGuard, SecretRedactor } from '../kernel/redact.js';
import { type CordisLikeContext, type Disposer, type EvoRootConfig } from '../types.js';
export declare const name = "evo-kernel";
export declare const inject: string[];
export interface EvoKernelService {
    readonly evoRoot: string;
    readonly redactor: SecretRedactor;
    readonly guard: ImmutableKernelGuard;
    assertMutableTarget(targetPath: string): void;
}
export declare function apply(ctx: CordisLikeContext, config?: EvoRootConfig): Disposer;
export { ImmutableKernelGuard, KernelViolationError, SecretRedactor } from '../kernel/redact.js';
//# sourceMappingURL=kernel.d.ts.map