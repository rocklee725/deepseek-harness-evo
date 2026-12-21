/**
 * L2 失败疫苗引擎（Pre-Tool Hook 防呆拦截器：支持 warn / block / rewrite 三级处理）
 */
import { SecretRedactor } from '../kernel/redact.js';
import type { TrajectoryStore } from '../trajectory/store.js';
import type { FailureVaccineRule, FailureVaccineSeverity, VaccineInspectResult } from '../types.js';
interface VaccineStats {
    totalBlocked: number;
    totalRewritten: number;
    totalWarned: number;
    totalFalsePositives: number;
}
export declare class VaccineEngine {
    readonly rulesPath: string;
    readonly statsPath: string;
    private readonly trajectoryStore?;
    private readonly redactor;
    private rules;
    private stats;
    constructor(evoRoot: string, opts?: {
        trajectoryStore?: TrajectoryStore;
        redactor?: SecretRedactor;
    });
    private load;
    private save;
    listRules(): FailureVaccineRule[];
    getStats(): VaccineStats;
    addRule(input: Omit<FailureVaccineRule, 'id' | 'version' | 'enabled' | 'blockedCount' | 'falsePositiveCount' | 'createdAt' | 'updatedAt'> & {
        id?: string;
        version?: string;
        enabled?: boolean;
    }): FailureVaccineRule;
    /**
     * 从工具报错聚类自动提炼防呆规则
     */
    distillRuleFromCluster(input: {
        toolName: string;
        errorSignature: string;
        sampleArgs: string;
        correctiveHint: string;
        severity?: FailureVaccineSeverity;
        autoRewrite?: {
            findRegex: string;
            replaceWith: string;
        };
        sourceTrajectoryIds: string[];
    }): FailureVaccineRule;
    /**
     * 在 tool/before 阶段执行防呆检查
     */
    inspectToolCall(toolName: string, args: unknown, cwd: string, sessionId?: string): VaccineInspectResult;
    /**
     * 误报反馈：累计 >= 3 次误报时自动禁用规则，防止错误拦截拖垮主流程
     */
    reportFalsePositive(ruleId: string, trajectoryId: string): {
        disabled: boolean;
        falsePositiveCount: number;
    };
}
export {};
//# sourceMappingURL=engine.d.ts.map