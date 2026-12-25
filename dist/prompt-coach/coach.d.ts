/**
 * L4 提示词 / 需求助手（Prompt & Requirement Coach）
 * - 支持用户自由下拉选择任意 Magpie group/* 路由组（选择持久化在 <evoRoot>/lineage/prompt-coach.json）
 * - 自动附带精简后的全局记忆 USER.md 与可选项目记忆 MEMORY.md
 * - 两种模式：
 *   1) clarify：先用大白话出 3 个关键选择题（迷你版 /grill-me）帮用户理清需求
 *   2) rewrite：直接把大白话草稿（含选择题答案与记忆本约定）合成可执行的专业提示词
 * - 网关离线或返回异常时自动降级为本地模板，绝不报错中断
 */
import { SecretRedactor } from '../kernel/redact.js';
import type { EvoNotebookStore } from '../memory/notebook.js';
import type { MagpieTierBridge } from '../routing/magpie-bridge.js';
import { type Disposer, type ExecutionPlanDocument, type ExecutionPlanStepStatus, type PromptCoachConfig, type PromptCoachRequest, type PromptCoachResult } from '../types.js';
export declare function detectModelRefusal(text: string): boolean;
export declare class PromptCoach {
    private readonly rootKey;
    private readonly configPath;
    private readonly plansDir;
    private readonly activePlanPath;
    private readonly magpieBridge;
    private readonly notebook;
    private readonly redactor;
    private config;
    static subscribe(evoRoot: string, listener: (cfg: PromptCoachConfig) => void): Disposer;
    constructor(evoRoot: string, opts: {
        magpieBridge: MagpieTierBridge;
        notebook: EvoNotebookStore;
        redactor?: SecretRedactor;
    });
    private resolvePlanPath;
    getActivePlan(scopeKey?: string): ExecutionPlanDocument | undefined;
    saveActivePlan(plan: ExecutionPlanDocument, scopeKey?: string): ExecutionPlanDocument;
    updateStepStatus(stepId: string, status: ExecutionPlanStepStatus, scopeKey?: string): ExecutionPlanDocument;
    clearActivePlan(scopeKey?: string): void;
    renderCompactActivePlan(maxTokens?: number, scopeKey?: string): string;
    private loadConfig;
    getConfig(): PromptCoachConfig;
    isEnabled(): boolean;
    getSelectedModel(): string;
    updateConfig(patch: {
        enabled?: boolean;
        model?: string;
        fallbackModel?: string;
    }): PromptCoachConfig;
    setEnabled(enabled: boolean): PromptCoachConfig;
    setSelectedModel(model: string): string;
    assist(req: PromptCoachRequest): Promise<PromptCoachResult>;
}
//# sourceMappingURL=coach.d.ts.map