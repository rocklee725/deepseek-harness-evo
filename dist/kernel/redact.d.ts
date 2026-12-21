/**
 * L0 不可变安全内核：强制密钥脱敏管道与 kernel/ 只读守卫
 */
export interface RedactionResult<T> {
    value: T;
    redactedFields: number;
}
interface RedactionRule {
    name: string;
    pattern: RegExp;
    replacement: string | ((match: string, ...groups: string[]) => string);
}
export declare class SecretRedactor {
    private readonly rules;
    constructor(extraRules?: RedactionRule[]);
    /** 对纯文本执行强制脱敏，返回脱敏后文本及命中次数 */
    redactText(text: string): RedactionResult<string>;
    /** 对任意可序列化对象执行递归深度脱敏，同时对敏感字段名直接掩码 */
    redactObject<T>(input: T): RedactionResult<T>;
}
export declare class KernelViolationError extends Error {
    readonly targetPath: string;
    readonly kernelDir: string;
    constructor(targetPath: string, kernelDir: string);
}
/**
 * L0 不可变内核路径守卫：防止任何进化插件/补丁通过直接路径或 `..` 穿越修改 `<evoRoot>/kernel/`
 */
export declare class ImmutableKernelGuard {
    assertMutableTarget(targetPath: string, evoRoot: string): void;
}
export {};
//# sourceMappingURL=redact.d.ts.map