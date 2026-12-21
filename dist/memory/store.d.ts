/**
 * L2 分层记忆（SQLite FTS5 情景检索 + 脱敏长期事实）与用户建模存储
 */
import { SecretRedactor } from '../kernel/redact.js';
import type { EpisodicSearchResult, MemoryFact, UserProfile } from '../types.js';
export declare class MemoryStore {
    readonly memoryDir: string;
    private readonly episodicDbPath;
    private readonly factsPath;
    private readonly db;
    private readonly redactor;
    constructor(evoRoot: string, redactor?: SecretRedactor);
    private initSchema;
    /** 写入情景记忆（先经 L0 SecretRedactor 脱敏） */
    indexEpisode(sessionId: string, content: string, scope?: string): {
        id: string;
        redactedFields: number;
    };
    /**
     * 零 LLM 成本检索情景记忆：
     * 优先走 FTS5 索引；若遇到无空格中文子串查询未命中，自动使用 LIKE 安全回退确保召回。
     */
    searchEpisodic(query: string, opts?: {
        limit?: number;
        scope?: string;
    }): EpisodicSearchResult[];
    /** 写入长期语义事实（写入前强制脱敏） */
    rememberFact(fact: string, tags: string[], sourceTrajectoryId: string): {
        stored: boolean;
        redactedFields: number;
        entry: MemoryFact;
    };
    listFacts(): MemoryFact[];
    close(): void;
}
export declare class UserModelStore {
    private readonly profilePath;
    private readonly redactor;
    constructor(evoRoot: string, redactor?: SecretRedactor);
    getUserProfile(): UserProfile;
    private save;
    setPreference(key: string, value: unknown): UserProfile;
    recordUserCorrection(correction: string, evidence: {
        sessionId: string;
        gitDiffSummary?: string;
    }): UserProfile;
}
//# sourceMappingURL=store.d.ts.map