/**
 * L1 Append-Only 轨迹存储与 node:sqlite FTS5 元数据索引
 */
import { SecretRedactor } from '../kernel/redact.js';
import type { AppendTrajectoryInput, TrajectoryEvent, TrajectoryQueryFilter } from '../types.js';
export declare class TrajectoryStore {
    readonly trajectoriesDir: string;
    private readonly dbPath;
    private readonly db;
    private readonly redactor;
    private readonly sessionSeq;
    constructor(evoRoot: string, redactor?: SecretRedactor);
    private initSchema;
    private loadSessionSequences;
    private dateShardFileName;
    /** 追加一条轨迹事件：写入前强制经 L0 SecretRedactor 脱敏 */
    append(input: AppendTrajectoryInput): TrajectoryEvent;
    /** 按会话、事件类型、起始时间查询轨迹 */
    query(filter?: TrajectoryQueryFilter): TrajectoryEvent[];
    /** 从指定事件点分叉一条新会话，用于后续 Shadow Replay 与离线实验 */
    fork(sessionId: string, upToEventId: string): {
        forkedSessionId: string;
        copiedEvents: number;
    };
    close(): void;
}
//# sourceMappingURL=store.d.ts.map