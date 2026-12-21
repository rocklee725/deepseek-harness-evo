/**
 * L2 人类可读分层记忆本（Hermes 风格 USER.md + 按项目隔离 MEMORY.md）
 * - 全局记忆：<evoRoot>/memory/USER.md（硬上限 1500 字符）
 * - 项目记忆：<evoRoot>/memory/projects/<projectSlug>/MEMORY.md（硬上限 2400 字符）
 * - 每次写入强制经过 L0 SecretRedactor 脱敏与长度截断，保护 Token 预算
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { SecretRedactor } from '../kernel/redact.js';
import { estimateTokens, } from '../types.js';
export const USER_MEMORY_CHAR_LIMIT = 1500;
export const PROJECT_MEMORY_CHAR_LIMIT = 2400;
export function slugifyProjectId(raw) {
    const cleaned = raw
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fff._-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 64);
    return cleaned || 'default';
}
function truncateToTokenBudget(text, maxTokens) {
    if (estimateTokens(text) <= maxTokens)
        return text;
    let low = 0;
    let high = text.length;
    while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (estimateTokens(text.slice(0, mid)) <= maxTokens) {
            low = mid;
        }
        else {
            high = mid - 1;
        }
    }
    return text.slice(0, Math.max(0, low - 1)) + '…';
}
function normalizeNoteLine(line) {
    return line
        .trim()
        .replace(/^[-*•]\s+/, '')
        .replace(/\s+/g, ' ');
}
export class EvoNotebookStore {
    memoryDir;
    userMemoryPath;
    projectsDir;
    userLimit;
    projectLimit;
    redactor;
    constructor(evoRoot, redactor = new SecretRedactor(), opts = {}) {
        this.memoryDir = nodePath.join(evoRoot, 'memory');
        this.userMemoryPath = nodePath.join(this.memoryDir, 'USER.md');
        this.projectsDir = nodePath.join(this.memoryDir, 'projects');
        this.userLimit = opts.userLimit ?? USER_MEMORY_CHAR_LIMIT;
        this.projectLimit = opts.projectLimit ?? PROJECT_MEMORY_CHAR_LIMIT;
        this.redactor = redactor;
        fs.mkdirSync(this.memoryDir, { recursive: true });
        fs.mkdirSync(this.projectsDir, { recursive: true });
    }
    projectFilePath(projectId) {
        const slug = slugifyProjectId(projectId);
        return {
            slug,
            filePath: nodePath.join(this.projectsDir, slug, 'MEMORY.md'),
        };
    }
    sanitizeAndCap(raw, limit) {
        const redacted = this.redactor.redactText(String(raw ?? ''));
        const normalized = redacted.value.replace(/\r\n/g, '\n');
        const truncated = normalized.length > limit;
        const content = truncated ? normalized.slice(0, limit) : normalized;
        return {
            content,
            redactedFields: redacted.redactedFields,
            truncated,
            chars: content.length,
            limit,
        };
    }
    safeStatMtime(filePath) {
        try {
            return fs.statSync(filePath).mtime.toISOString();
        }
        catch {
            return undefined;
        }
    }
    readUserMemory() {
        if (!fs.existsSync(this.userMemoryPath))
            return '';
        return fs.readFileSync(this.userMemoryPath, 'utf8');
    }
    writeUserMemory(content) {
        const result = this.sanitizeAndCap(content, this.userLimit);
        fs.mkdirSync(this.memoryDir, { recursive: true });
        fs.writeFileSync(this.userMemoryPath, result.content, 'utf8');
        return result;
    }
    appendUserNote(note) {
        const redactedNote = this.redactor.redactText(normalizeNoteLine(note));
        const cleanLine = redactedNote.value.trim();
        if (!cleanLine) {
            const existing = this.readUserMemory();
            return {
                content: existing,
                redactedFields: redactedNote.redactedFields,
                truncated: false,
                chars: existing.length,
                limit: this.userLimit,
                deduplicated: true,
            };
        }
        const existing = this.readUserMemory();
        const existingLines = new Set(existing
            .split(/\r?\n/)
            .map((line) => normalizeNoteLine(line))
            .filter(Boolean));
        if (existingLines.has(cleanLine)) {
            return {
                content: existing,
                redactedFields: redactedNote.redactedFields,
                truncated: false,
                chars: existing.length,
                limit: this.userLimit,
                deduplicated: true,
            };
        }
        const entry = `- ${cleanLine}`;
        const merged = existing.trim().length > 0 ? `${existing.trimEnd()}\n${entry}\n` : `${entry}\n`;
        const written = this.writeUserMemory(merged);
        return {
            ...written,
            redactedFields: written.redactedFields + redactedNote.redactedFields,
            deduplicated: false,
        };
    }
    listProjects() {
        if (!fs.existsSync(this.projectsDir))
            return [];
        const entries = fs.readdirSync(this.projectsDir, { withFileTypes: true });
        const out = [];
        for (const entry of entries) {
            if (!entry.isDirectory())
                continue;
            const mdPath = nodePath.join(this.projectsDir, entry.name, 'MEMORY.md');
            if (!fs.existsSync(mdPath))
                continue;
            const content = fs.readFileSync(mdPath, 'utf8');
            out.push({
                projectId: entry.name,
                chars: content.length,
                limit: this.projectLimit,
                updatedAt: this.safeStatMtime(mdPath) ?? new Date().toISOString(),
            });
        }
        return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.projectId.localeCompare(b.projectId));
    }
    readProjectMemory(projectId) {
        const { filePath } = this.projectFilePath(projectId);
        if (!fs.existsSync(filePath))
            return '';
        return fs.readFileSync(filePath, 'utf8');
    }
    writeProjectMemory(projectId, content) {
        const { slug, filePath } = this.projectFilePath(projectId);
        const result = this.sanitizeAndCap(content, this.projectLimit);
        fs.mkdirSync(nodePath.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, result.content, 'utf8');
        return {
            projectId: slug,
            ...result,
        };
    }
    appendProjectNote(projectId, note) {
        const { slug } = this.projectFilePath(projectId);
        const redactedNote = this.redactor.redactText(normalizeNoteLine(note));
        const cleanLine = redactedNote.value.trim();
        if (!cleanLine) {
            const existing = this.readProjectMemory(slug);
            return {
                projectId: slug,
                content: existing,
                redactedFields: redactedNote.redactedFields,
                truncated: false,
                chars: existing.length,
                limit: this.projectLimit,
                deduplicated: true,
            };
        }
        const existing = this.readProjectMemory(slug);
        const existingLines = new Set(existing
            .split(/\r?\n/)
            .map((line) => normalizeNoteLine(line))
            .filter(Boolean));
        if (existingLines.has(cleanLine)) {
            return {
                projectId: slug,
                content: existing,
                redactedFields: redactedNote.redactedFields,
                truncated: false,
                chars: existing.length,
                limit: this.projectLimit,
                deduplicated: true,
            };
        }
        const entry = `- ${cleanLine}`;
        const merged = existing.trim().length > 0 ? `${existing.trimEnd()}\n${entry}\n` : `${entry}\n`;
        const written = this.writeProjectMemory(slug, merged);
        return {
            ...written,
            redactedFields: written.redactedFields + redactedNote.redactedFields,
            deduplicated: false,
        };
    }
    getSnapshot(projectId) {
        const userMemory = this.readUserMemory();
        const projects = this.listProjects();
        const activeProjectId = projectId ? slugifyProjectId(projectId) : projects[0]?.projectId;
        const projectMemory = activeProjectId ? this.readProjectMemory(activeProjectId) : '';
        const projectUpdatedAt = activeProjectId
            ? this.safeStatMtime(this.projectFilePath(activeProjectId).filePath)
            : undefined;
        return {
            userMemory,
            userChars: userMemory.length,
            userLimit: this.userLimit,
            userUpdatedAt: this.safeStatMtime(this.userMemoryPath),
            projects,
            ...(activeProjectId ? { activeProjectId } : {}),
            projectMemory,
            projectChars: projectMemory.length,
            projectLimit: this.projectLimit,
            ...(projectUpdatedAt ? { projectUpdatedAt } : {}),
        };
    }
    /**
     * 渲染缓存安全的精简上下文（严格 <= maxTokens，默认 1200 Token）
     */
    renderCompactPromptContext(opts = {}) {
        const sections = [];
        const user = this.readUserMemory().trim();
        if (user) {
            sections.push(`## 用户全局记忆（USER.md）\n${user}`);
        }
        if (opts.projectId) {
            const slug = slugifyProjectId(opts.projectId);
            const proj = this.readProjectMemory(slug).trim();
            if (proj) {
                sections.push(`## 当前项目记忆（${slug}/MEMORY.md）\n${proj}`);
            }
        }
        const skills = opts.skillSummariesText?.trim();
        if (skills) {
            sections.push(`## 可按需展开的技能目录\n${skills}`);
        }
        if (sections.length === 0)
            return '';
        const combined = `[DSH-Evo 精简记忆与技能]\n${sections.join('\n\n')}`;
        return truncateToTokenBudget(combined, opts.maxTokens ?? 1200);
    }
}
//# sourceMappingURL=notebook.js.map