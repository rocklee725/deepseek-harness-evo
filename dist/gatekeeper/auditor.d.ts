/**
 * L3 强制异构模型红队审计器（CrossModelAuditor）
 * - 强制要求 authorModelId !== reviewerModelId，杜绝自写自评盲区
 * - 内置零 LLM 静态红队规则扫描（阻断危险命令、明文密钥、关闭安全校验与越权修改 kernel/）
 */
import type { CrossModelReviewer, EvolutionProposal } from '../types.js';
export declare function normalizeModelId(modelId: string): string;
export declare class HomogeneousAuditError extends Error {
    readonly authorModelId: string;
    readonly reviewerModelId: string;
    constructor(authorModelId: string, reviewerModelId: string);
}
export declare class CrossModelAuditor {
    /**
     * 强制异构红队审计：静态规则扫描 + 可选外部异构模型审稿
     */
    audit(input: {
        proposal: EvolutionProposal;
        authorModelId: string;
        reviewerModelId: string;
        reviewer?: CrossModelReviewer;
    }): Promise<NonNullable<EvolutionProposal['auditResult']>>;
}
//# sourceMappingURL=auditor.d.ts.map