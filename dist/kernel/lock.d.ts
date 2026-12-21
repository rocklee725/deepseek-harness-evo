/**
 * L0 不可变安全内核 SHA-256 锁死与防篡改校验
 */
import type { KernelIntegrityReport, ReplayCase } from '../types.js';
export declare class KernelTamperError extends Error {
    readonly report: KernelIntegrityReport;
    constructor(report: KernelIntegrityReport);
}
interface KernelManifest {
    schemaVersion: number;
    lockedAt: string;
    files: Record<string, string>;
}
export declare class ImmutableKernelLock {
    readonly kernelDir: string;
    readonly policyPath: string;
    readonly redactionMetaPath: string;
    readonly goldenBenchPath: string;
    readonly manifestPath: string;
    constructor(evoRoot: string);
    /**
     * 初始化并锁死默认 L0 内核资产与 SHA-256 校验清单（已存在则不覆盖既有文件）
     */
    initializeLock(): KernelManifest;
    verifyIntegrity(): KernelIntegrityReport;
    assertIntegrity(): void;
    readGoldenBenchmarks(): ReplayCase[];
}
export {};
//# sourceMappingURL=lock.d.ts.map