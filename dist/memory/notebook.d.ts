/**
 * L2 人类可读分层记忆本（Hermes 风格 USER.md + 按项目隔离 MEMORY.md）
 * - 全局记忆：<evoRoot>/memory/USER.md（硬上限 1500 字符）
 * - 项目记忆：<evoRoot>/memory/projects/<projectSlug>/MEMORY.md（硬上限 2400 字符）
 * - 每次写入强制经过 L0 SecretRedactor 脱敏与长度截断，保护 Token 预算
 */
import { SecretRedactor } from '../kernel/redact.js';
import { type NotebookSnapshot, type ProjectMemorySummary } from '../types.js';
export declare const USER_MEMORY_CHAR_LIMIT = 1500;
export declare const PROJECT_MEMORY_CHAR_LIMIT = 2400;
export interface NotebookWriteResult {
    content: string;
    redactedFields: number;
    truncated: boolean;
    chars: number;
    limit: number;
}
export declare function slugifyProjectId(raw: string): string;
export declare class EvoNotebookStore {
    readonly memoryDir: string;
    readonly userMemoryPath: string;
    readonly projectsDir: string;
    readonly userLimit: number;
    readonly projectLimit: number;
    private readonly redactor;
    constructor(evoRoot: string, redactor?: SecretRedactor, opts?: {
        userLimit?: number;
        projectLimit?: number;
    });
    private projectFilePath;
    private sanitizeAndCap;
    private safeStatMtime;
    readUserMemory(): string;
    writeUserMemory(content: string): NotebookWriteResult;
    appendUserNote(note: string): NotebookWriteResult & {
        deduplicated: boolean;
    };
    listProjects(): ProjectMemorySummary[];
    readProjectMemory(projectId: string): string;
    writeProjectMemory(projectId: string, content: string): NotebookWriteResult & {
        projectId: string;
    };
    appendProjectNote(projectId: string, note: string): NotebookWriteResult & {
        projectId: string;
        deduplicated: boolean;
    };
    getSnapshot(projectId?: string): NotebookSnapshot;
    /**
     * 渲染缓存安全的精简上下文（严格 <= maxTokens，默认 1200 Token）
     */
    renderCompactPromptContext(opts?: {
        projectId?: string;
        skillSummariesText?: string;
        maxTokens?: number;
    }): string;
}
//# sourceMappingURL=notebook.d.ts.map