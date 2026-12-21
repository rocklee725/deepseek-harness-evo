/**
 * L3 隐式满意度遥测采集器（零额外 LLM 调用）
 * - 持久化到 <evoRoot>/lineage/metrics.sqlite
 * - 支持连续同类报错自动聚类
 * - 支持本地 git diff 纠错样本脱敏回流至 TrajectoryStore 与 UserModelStore
 */
import { SecretRedactor } from '../kernel/redact.js';
import type { UserModelStore } from '../memory/store.js';
import type { TrajectoryStore } from '../trajectory/store.js';
import type { TelemetryRecord, TelemetrySignalKind } from '../types.js';
export declare const DEFAULT_SIGNAL_WEIGHTS: Record<TelemetrySignalKind, number>;
export interface FailureCluster {
    toolName: string;
    errorSignature: string;
    count: number;
    sessionIds: string[];
    lastSeenAt: string;
}
export declare class TelemetryCollector {
    private readonly dbPath;
    private readonly db;
    private readonly redactor;
    private readonly trajectoryStore?;
    private readonly userModelStore?;
    private readonly recentSessionErrors;
    constructor(evoRoot: string, opts?: {
        redactor?: SecretRedactor;
        trajectoryStore?: TrajectoryStore;
        userModelStore?: UserModelStore;
    });
    private initSchema;
    recordSignal(input: {
        sessionId: string;
        signal: TelemetrySignalKind;
        toolName?: string;
        skillId?: string;
        details?: Record<string, unknown>;
        weight?: number;
    }): TelemetryRecord;
    /**
     * 记录工具报错；同一会话连续同类报错 >= 2 次时自动触发 tool_failure_cluster 信号
     */
    recordToolError(sessionId: string, toolName: string, errorMessage: string): {
        signature: string;
        consecutiveCount: number;
        clusterTriggered: boolean;
        signal?: TelemetryRecord;
    };
    /**
     * 捕获用户手动修改代码产生的 git diff 纠错样本：
     * 1) 强制脱敏
     * 2) 记录 user_git_diff 遥测信号
     * 3) 写入 TrajectoryStore 的 git/diff_captured 事件
     * 4) 回流给 UserModelStore.recordUserCorrection()
     */
    captureGitDiffCorrection(sessionId: string, rawDiff: string, summary?: string): {
        signal: TelemetryRecord;
        redactedDiff: string;
        redactedFields: number;
    };
    getSessionScore(sessionId: string): {
        totalScore: number;
        count: number;
        signals: TelemetryRecord[];
    };
    getFailureClusters(minCount?: number): FailureCluster[];
    close(): void;
}
//# sourceMappingURL=collector.d.ts.map