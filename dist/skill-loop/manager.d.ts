/**
 * L2 Hermes 渐进披露技能闭环（agentskills.io 兼容 + 最小增量 Patch + 零 LLM 聚类沉淀）
 */
import { SecretRedactor } from '../kernel/redact.js';
import type { TrajectoryStore } from '../trajectory/store.js';
import { type DistillCandidateSession, type SkillDocument, type SkillMinimalPatch, type SkillSummary } from '../types.js';
export declare class SkillLoopManager {
    readonly candidatesDir: string;
    readonly activeDir: string;
    readonly canaryDir: string;
    readonly archiveDir: string;
    private readonly trajectoryStore;
    private readonly redactor;
    constructor(evoRoot: string, trajectoryStore: TrajectoryStore, redactor?: SecretRedactor);
    private skillFilePath;
    /** 写入/保存合规 SKILL.md（自动脱敏 name、summary、triggers 与 body） */
    saveSkill(doc: SkillDocument): SkillDocument;
    listCandidates(): SkillDocument[];
    /**
     * 仅当具备独立验收结果（verified === true）时，才允许将 candidate 晋升为 active。
     */
    promoteCandidate(skillId: string, opts: {
        verified: boolean;
        successRate?: number;
    }): SkillDocument;
    listAllActive(): SkillDocument[];
    /**
     * 渐进式披露：仅返回 id / name / summary / triggers，
     * 并严格按 tokenBudget（默认 600 Token）截断，防止撑爆 Flash 上下文。
     */
    listSummaries(tokenBudget?: number): SkillSummary[];
    /** 按需加载完整 SKILL.md，递增命中计数并自动记录 skill/loaded 轨迹事件 */
    loadSkill(skillId: string, sessionId: string): SkillDocument;
    /**
     * 仅接受最小增量 Patch（拒绝找不到的目标片段，避免整文件覆写破坏既有可用细节）
     */
    applyMinimalPatch(skillId: string, patch: SkillMinimalPatch): SkillDocument;
    /**
     * 零 LLM 成本确定性模式聚类：
     * 识别 >= minMatches 次成功且工具链签名相同的相似会话。
     * - live-bridge 必须传 `{ targetStatus: 'candidate', verified: false }`：
     *   仅允许进入 candidate，successRate 置 0，且不会进入 listAllActive()/listSummaries()！
     */
    distillFromTrajectories(sessions: DistillCandidateSession[], minMatches?: number, opts?: {
        targetStatus?: 'candidate' | 'active';
        verified?: boolean;
    }): SkillDocument[];
}
//# sourceMappingURL=manager.d.ts.map