/**
 * Magpie 统一网关路由桥接器（支持 3 岗位独立上岗开关、自由选人换模型与落盘持久化）
 * - 默认：日常干活/压缩 = group/t2、红队考官 = group/t1、顶级救场 = group/t0
 * - 关掉哪个岗位就彻底不向网关发请求（0 花费），本地安全红队与模拟考底线依然强制生效
 */
import type { CrossModelReviewer, EvolutionProposalLayer, MagpieTierRoutingConfig, RoleAssignment, RoleRosterConfig, TeacherAdvisor } from '../types.js';
export declare const DEFAULT_MAGPIE_ROUTING: MagpieTierRoutingConfig;
export declare const BUILTIN_MAGPIE_MODELS: string[];
export type RosterRoleKey = 'dailyWorker' | 'auditor' | 'escalation';
export interface RoleRosterPatch {
    gatewayBaseUrl?: string;
    dailyWorker?: Partial<RoleAssignment>;
    auditor?: Partial<RoleAssignment>;
    escalation?: Partial<RoleAssignment>;
}
export declare class MagpieTierBridge {
    config: MagpieTierRoutingConfig;
    private roster;
    private readonly rosterPath?;
    private readonly fetchImpl;
    constructor(config?: Partial<MagpieTierRoutingConfig>, opts?: {
        fetchImpl?: typeof fetch;
        evoRoot?: string;
    });
    private createDefaultRoster;
    private loadInitialRoster;
    private syncConfigFromRoster;
    getRoster(): RoleRosterConfig;
    /** 更新 3 岗位上岗开关/模型并持久化到 <evoRoot>/lineage/routing-roster.json */
    updateRoster(patch: RoleRosterPatch): RoleRosterConfig;
    /** 获取某岗位当前生效模型；若已手动关闭则返回 undefined */
    getActiveModelForRole(role: RosterRoleKey): string | undefined;
    /** 合并内置列表与当前已选模型（同步返回，零网络延迟） */
    getKnownModels(): string[];
    /** 按风险层级与岗位开关自动选择考官模型；全部关闭时返回 local-static-redteam */
    pickReviewerModelForLayer(layer: EvolutionProposalLayer): string;
    private buildHeaders;
    /** 通过 OpenAI 兼容协议请求 Magpie 本地网关 */
    chatCompletion(input: {
        model: string;
        systemPrompt?: string;
        userPrompt: string;
        maxTokens?: number;
        timeoutMs?: number;
        reasoningEffort?: 'low' | 'medium' | 'high';
    }): Promise<{
        content: string;
        totalTokens?: number;
        finishReason?: string;
        reasoningTruncated?: boolean;
    }>;
    /**
     * 构造微剂量借脑回调：
     * - 若 escalation 岗位已手动关闭：彻底不发请求，0 花费
     * - 优先调 escalation.model；失败时仅在 auditor.enabled === true 时才降级到 auditor.model
     */
    createTeacherAdvisor(): TeacherAdvisor;
    /**
     * 构造异构红队考官回调：
     * - 若对应外援岗位已手动关闭：彻底不发请求，交由本地静态红队 + 模拟考把关
     */
    createCrossModelReviewer(): CrossModelReviewer;
    /** 从 Magpie 网关发现可用模型并与内置常用列表去重合并 */
    listAvailableModels(): Promise<{
        models: string[];
        gatewayReachable: boolean;
    }>;
    /** 探测本机 Magpie 网关是否在线 */
    checkGatewayHealth(): Promise<{
        reachable: boolean;
        status?: number;
    }>;
}
//# sourceMappingURL=magpie-bridge.d.ts.map