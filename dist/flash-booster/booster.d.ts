/**
 * L2 DeepSeek-V4.1-Flash 弱模型战力放大与极端省钱引擎（P2 进阶版）
 * - 零 Token 工具裁剪 / 日志裁切 / 三段式 Prefix Cache 冻结 / 每日预算硬闸门
 * - 外部状态机（task_state.json）钉住长程目标（<= 120 Token）
 * - 僵局熔断检测 + <= 500 Token 压缩诊断微剂量借脑并自动切回 Flash
 */
import { type CacheFriendlyPromptInput, type CacheFriendlyPromptOutput, type FlashBoosterConfig, type StepOutcome, type StuckEscalationResult, type TaskState, type TeacherAdvisor, type ToolDescriptor } from '../types.js';
export declare const DEFAULT_FLASH_BOOSTER_CONFIG: FlashBoosterConfig;
export declare class FlashBooster {
    readonly config: FlashBoosterConfig;
    private readonly budgetPath;
    private readonly stateDir;
    /** 白天所有本地路由/裁切/冻结/状态机/预算统计均严禁额外调用 LLM */
    private _llmCallsMade;
    private _teacherEscalations;
    private readonly failureStates;
    constructor(evoRoot: string, config?: Partial<FlashBoosterConfig>);
    get llmCallsMade(): number;
    get teacherEscalations(): number;
    /**
     * 零 Token 本地路由：动态裁剪每轮暴露给 Flash 的工具集（默认 <= 8 个）
     */
    maskTools(intent: string, allTools: ToolDescriptor[], maxTools?: number): ToolDescriptor[];
    /**
     * 零 Token 本地日志裁切：保留头部 + 报错锚点行 + 尾部，
     * 总行数严格 <= maxLines 且 UTF-8 总字节数严格 <= maxBytes（默认 16384 字节）。
     */
    compactToolOutput(toolName: string, rawOutput: string, maxLines?: number, maxBytes?: number): string;
    /**
     * 三段式冻结布局：staticPrefix 白天冻结不变，最大化 DeepSeek Context Cache 命中
     */
    buildCacheFriendlyPrompt(input: CacheFriendlyPromptInput): CacheFriendlyPromptOutput;
    private taskStatePath;
    /** 保存外部状态机（task_state.json），帮助弱模型在长程任务中不失忆 */
    saveTaskState(state: TaskState): TaskState;
    getTaskState(sessionId: string): TaskState | undefined;
    /** 将外部状态机压缩渲染为严格 <= maxTokens（默认 120）的钉住片段，注入 dynamicTail */
    renderPinnedTaskState(sessionId: string, maxTokens?: number): string;
    /** 记录每步执行结果，供僵局熔断检测使用（零 LLM 成本） */
    recordStepOutcome(sessionId: string, outcome: StepOutcome): void;
    /**
     * 僵局熔断与微剂量借脑：
     * - 连续同类报错 >= stuckRetryThreshold（默认 2）或连续无进展 >= 3 判定为 stuck
     * - 输出 <= 500 Token 的压缩诊断摘要
     * - 若传入 advisor，则仅借脑 1 次拿到决策并立即切回 primaryModel（deepseek-v4.1-flash）
     */
    detectStuckAndEscalate(sessionId: string, opts?: {
        advisor?: TeacherAdvisor;
    }): Promise<StuckEscalationResult>;
    private readLedger;
    /**
     * 每日进化成本预算硬闸门
     */
    consumeEvolutionBudget(tokens: number): {
        allowed: boolean;
        remaining: number;
    };
}
export type SessionBudgetMode = 'qa' | 'coding';
export type BudgetStepDecision = {
    action: 'allow';
    steps: number;
    softCap: number;
    hardCap: number;
} | {
    action: 'warn';
    steps: number;
    softCap: number;
    hardCap: number;
    message: string;
} | {
    action: 'reject';
    steps: number;
    softCap: number;
    hardCap: number;
    reason: string;
};
/**
 * 按会话隔离的回合步数预算跟踪器（qa: 软 4 / 硬 8；coding: 软 16 / 硬 32）。
 * - 区分「显式固定模式 (pinned)」与「默认模式」：未固定的会话在调用编码/命令工具时可自动升级为 coding
 * - 支持显式续期（grantContinuation），并行会话互不干扰。
 */
export declare class TurnBudgetTracker {
    private readonly entries;
    private limitsFor;
    setMode(sessionId: string, mode: SessionBudgetMode, opts?: {
        pinned?: boolean;
    }): void;
    /**
     * 仅当会话未被显式固定（pinned === false）时，允许按工具类型自动升级至 coding（16/32）。
     */
    promoteIfUnpinned(sessionId: string, targetMode: SessionBudgetMode): boolean;
    grantContinuation(sessionId: string, extraSteps?: number): void;
    beforeStep(sessionId: string, defaultMode?: SessionBudgetMode): BudgetStepDecision;
    reset(sessionId: string): void;
    getState(sessionId: string): {
        mode: SessionBudgetMode;
        steps: number;
        softCap: number;
        hardCap: number;
    } | undefined;
}
/**
 * 重复检索熔断器：同一会话连续 3 次相同规范化 (toolName, args) 且返回摘要无变化 → 拦截；
 * 查询词/翻页变化或发生文件编辑/实质进展时立即重置。
 */
export declare class SearchLoopBreaker {
    private readonly states;
    private readonly pendingCalls;
    private readonly maxRepeats;
    constructor(maxRepeats?: number);
    private normalizeCallKey;
    checkBeforeCall(sessionId: string, toolName: string, args: unknown): {
        blocked: boolean;
        reason?: string;
    };
    recordAfterCall(sessionId: string, toolName: string, args: unknown, outputText: string, isError?: boolean): void;
    reset(sessionId: string): void;
}
//# sourceMappingURL=booster.d.ts.map