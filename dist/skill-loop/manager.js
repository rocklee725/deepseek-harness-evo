/**
 * L2 Hermes 渐进披露技能闭环（agentskills.io 兼容 + 最小增量 Patch + 零 LLM 聚类沉淀）
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { SecretRedactor } from '../kernel/redact.js';
import { estimateTokens, } from '../types.js';
function bumpPatchVersion(version) {
    const parts = version.split('.').map((n) => Number.parseInt(n, 10));
    if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) {
        return '0.1.1';
    }
    const [major = 0, minor = 1, patch = 0] = parts;
    return `${major}.${minor}.${patch + 1}`;
}
function slugifyId(raw) {
    const ascii = raw
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48);
    return ascii || `skill-${Date.now()}`;
}
function parseSkillMarkdown(raw, fallbackId) {
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
    if (!match) {
        throw new Error(`SKILL.md 缺少合法 YAML Frontmatter: ${fallbackId}`);
    }
    const frontmatter = (parseYaml(match[1] ?? '') ?? {});
    const body = (match[2] ?? '').trim();
    const sopMode = frontmatter.sopMode === 'guide' ? 'guide' : 'strict_steps';
    const status = frontmatter.status === 'candidate' ||
        frontmatter.status === 'canary' ||
        frontmatter.status === 'archived'
        ? frontmatter.status
        : 'active';
    return {
        id: typeof frontmatter.id === 'string' ? frontmatter.id : fallbackId,
        name: typeof frontmatter.name === 'string' ? frontmatter.name : fallbackId,
        version: typeof frontmatter.version === 'string' ? frontmatter.version : '0.1.0',
        summary: typeof frontmatter.summary === 'string' ? frontmatter.summary : '',
        sopMode,
        triggers: Array.isArray(frontmatter.triggers)
            ? frontmatter.triggers.filter((t) => typeof t === 'string')
            : [],
        tags: Array.isArray(frontmatter.tags)
            ? frontmatter.tags.filter((t) => typeof t === 'string')
            : [],
        status,
        hitCount: typeof frontmatter.hitCount === 'number' ? frontmatter.hitCount : 0,
        successRate: typeof frontmatter.successRate === 'number' ? frontmatter.successRate : 1.0,
        avgStepSavings: typeof frontmatter.avgStepSavings === 'number' ? frontmatter.avgStepSavings : 0,
        decayScore: typeof frontmatter.decayScore === 'number' ? frontmatter.decayScore : 1.0,
        lineageTrajectoryIds: Array.isArray(frontmatter.lineageTrajectoryIds)
            ? frontmatter.lineageTrajectoryIds.filter((x) => typeof x === 'string')
            : [],
        ...(typeof frontmatter.lastUsedAt === 'string' ? { lastUsedAt: frontmatter.lastUsedAt } : {}),
        updatedAt: typeof frontmatter.updatedAt === 'string'
            ? frontmatter.updatedAt
            : new Date().toISOString(),
        compileCandidate: Boolean(frontmatter.compileCandidate),
        ...(typeof frontmatter.compiledPluginId === 'string'
            ? { compiledPluginId: frontmatter.compiledPluginId }
            : {}),
        body,
    };
}
function serializeSkillMarkdown(doc) {
    const { body, ...frontmatter } = doc;
    const yamlText = stringifyYaml(frontmatter, { lineWidth: 120 }).trim();
    return `---\n${yamlText}\n---\n\n${body.trim()}\n`;
}
export class SkillLoopManager {
    candidatesDir;
    activeDir;
    canaryDir;
    archiveDir;
    trajectoryStore;
    redactor;
    constructor(evoRoot, trajectoryStore, redactor = new SecretRedactor()) {
        this.candidatesDir = nodePath.join(evoRoot, 'skills', 'candidates');
        this.activeDir = nodePath.join(evoRoot, 'skills', 'active');
        this.canaryDir = nodePath.join(evoRoot, 'skills', 'canary');
        this.archiveDir = nodePath.join(evoRoot, 'skills', 'archive');
        fs.mkdirSync(this.candidatesDir, { recursive: true });
        fs.mkdirSync(this.activeDir, { recursive: true });
        fs.mkdirSync(this.canaryDir, { recursive: true });
        fs.mkdirSync(this.archiveDir, { recursive: true });
        this.trajectoryStore = trajectoryStore;
        this.redactor = redactor;
    }
    skillFilePath(skillId, bucket = 'active') {
        const dir = bucket === 'candidate'
            ? this.candidatesDir
            : bucket === 'canary'
                ? this.canaryDir
                : bucket === 'archived'
                    ? this.archiveDir
                    : this.activeDir;
        return nodePath.join(dir, skillId, 'SKILL.md');
    }
    /** 写入/保存合规 SKILL.md（自动脱敏 name、summary、triggers 与 body） */
    saveSkill(doc) {
        const sanitizedName = this.redactor.redactText(doc.name).value;
        const sanitizedSummary = this.redactor.redactText(doc.summary).value;
        const sanitizedTriggers = doc.triggers.map((t) => this.redactor.redactText(t).value);
        const sanitizedBody = this.redactor.redactText(doc.body).value;
        const normalized = {
            ...doc,
            name: sanitizedName,
            summary: sanitizedSummary,
            triggers: sanitizedTriggers,
            body: sanitizedBody,
            updatedAt: new Date().toISOString(),
        };
        const filePath = this.skillFilePath(normalized.id, normalized.status);
        fs.mkdirSync(nodePath.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, serializeSkillMarkdown(normalized), 'utf8');
        return normalized;
    }
    listCandidates() {
        if (!fs.existsSync(this.candidatesDir))
            return [];
        const entries = fs.readdirSync(this.candidatesDir, { withFileTypes: true });
        const docs = [];
        for (const entry of entries) {
            if (!entry.isDirectory())
                continue;
            const mdPath = nodePath.join(this.candidatesDir, entry.name, 'SKILL.md');
            if (!fs.existsSync(mdPath))
                continue;
            docs.push(parseSkillMarkdown(fs.readFileSync(mdPath, 'utf8'), entry.name));
        }
        return docs.sort((a, b) => b.hitCount - a.hitCount || a.id.localeCompare(b.id));
    }
    /**
     * 仅当具备独立验收结果（verified === true）时，才允许将 candidate 晋升为 active。
     */
    promoteCandidate(skillId, opts) {
        if (opts.verified !== true) {
            throw new Error(`拒绝将未通过独立验收的候选技能晋升为 active: ${skillId}`);
        }
        const candPath = this.skillFilePath(skillId, 'candidate');
        if (!fs.existsSync(candPath)) {
            throw new Error(`未找到候选技能: ${skillId}`);
        }
        const doc = parseSkillMarkdown(fs.readFileSync(candPath, 'utf8'), skillId);
        const promoted = this.saveSkill({
            ...doc,
            status: 'active',
            successRate: typeof opts.successRate === 'number' ? opts.successRate : 1.0,
        });
        fs.rmSync(nodePath.dirname(candPath), { recursive: true, force: true });
        return promoted;
    }
    listAllActive() {
        if (!fs.existsSync(this.activeDir))
            return [];
        const entries = fs.readdirSync(this.activeDir, { withFileTypes: true });
        const docs = [];
        for (const entry of entries) {
            if (!entry.isDirectory())
                continue;
            const mdPath = nodePath.join(this.activeDir, entry.name, 'SKILL.md');
            if (!fs.existsSync(mdPath))
                continue;
            docs.push(parseSkillMarkdown(fs.readFileSync(mdPath, 'utf8'), entry.name));
        }
        // 优先展示高频命中、衰减分高的技能
        return docs.sort((a, b) => b.hitCount - a.hitCount || b.decayScore - a.decayScore || a.id.localeCompare(b.id));
    }
    /**
     * 渐进式披露：仅返回 id / name / summary / triggers，
     * 并严格按 tokenBudget（默认 600 Token）截断，防止撑爆 Flash 上下文。
     */
    listSummaries(tokenBudget = 600) {
        const all = this.listAllActive();
        const out = [];
        let usedTokens = 0;
        for (const doc of all) {
            const candidate = {
                id: doc.id,
                name: doc.name,
                summary: doc.summary,
                triggers: doc.triggers,
            };
            const lineCost = estimateTokens(`- [${candidate.id}] ${candidate.name}: ${candidate.summary} (triggers: ${candidate.triggers.join(', ')})\n`);
            if (usedTokens + lineCost > tokenBudget) {
                break;
            }
            out.push(candidate);
            usedTokens += lineCost;
        }
        return out;
    }
    /** 按需加载完整 SKILL.md，递增命中计数并自动记录 skill/loaded 轨迹事件 */
    loadSkill(skillId, sessionId) {
        const filePath = this.skillFilePath(skillId, 'active');
        if (!fs.existsSync(filePath)) {
            throw new Error(`未找到 active 技能: ${skillId}`);
        }
        const doc = parseSkillMarkdown(fs.readFileSync(filePath, 'utf8'), skillId);
        const updated = {
            ...doc,
            hitCount: doc.hitCount + 1,
            lastUsedAt: new Date().toISOString(),
            compileCandidate: doc.compileCandidate || doc.hitCount + 1 >= 5,
        };
        const saved = this.saveSkill(updated);
        this.trajectoryStore.append({
            sessionId,
            kind: 'skill/loaded',
            payload: {
                skillId: saved.id,
                version: saved.version,
                sopMode: saved.sopMode,
                hitCount: saved.hitCount,
            },
        });
        return saved;
    }
    /**
     * 仅接受最小增量 Patch（拒绝找不到的目标片段，避免整文件覆写破坏既有可用细节）
     */
    applyMinimalPatch(skillId, patch) {
        const filePath = this.skillFilePath(skillId, 'active');
        if (!fs.existsSync(filePath)) {
            throw new Error(`无法应用 Patch，未找到技能: ${skillId}`);
        }
        const doc = parseSkillMarkdown(fs.readFileSync(filePath, 'utf8'), skillId);
        const cleanFind = patch.findText;
        if (!cleanFind || !doc.body.includes(cleanFind)) {
            throw new Error(`最小增量 Patch 失败：技能 ${skillId} 正文中未找到匹配片段`);
        }
        const updatedBody = doc.body.replace(cleanFind, patch.replaceText);
        const lineage = doc.lineageTrajectoryIds.includes(patch.sourceTrajectoryId)
            ? doc.lineageTrajectoryIds
            : [...doc.lineageTrajectoryIds, patch.sourceTrajectoryId];
        const updated = {
            ...doc,
            version: bumpPatchVersion(doc.version),
            body: updatedBody,
            lineageTrajectoryIds: lineage,
        };
        return this.saveSkill(updated);
    }
    /**
     * 零 LLM 成本确定性模式聚类：
     * 识别 >= minMatches 次成功且工具链签名相同的相似会话。
     * - live-bridge 必须传 `{ targetStatus: 'candidate', verified: false }`：
     *   仅允许进入 candidate，successRate 置 0，且不会进入 listAllActive()/listSummaries()！
     */
    distillFromTrajectories(sessions, minMatches = 3, opts) {
        const requestedStatus = opts?.targetStatus ?? 'active';
        const targetStatus = requestedStatus === 'candidate' || opts?.verified === false ? 'candidate' : 'active';
        const groups = new Map();
        for (const s of sessions) {
            if (!s.success || s.toolSequence.length === 0)
                continue;
            const signature = s.toolSequence.map((step) => step.toolName.trim().toLowerCase()).join(' -> ');
            const list = groups.get(signature) ?? [];
            list.push(s);
            groups.set(signature, list);
        }
        const created = [];
        for (const [signature, matched] of groups.entries()) {
            if (matched.length < minMatches)
                continue;
            const sample = matched[0];
            const safeTitle = this.redactor.redactText(sample.taskTitle).value.replace(/\s+/g, ' ').trim();
            const id = slugifyId(`sop-${sample.toolSequence.map((s) => s.toolName).join('-')}`);
            const triggers = Array.from(new Set([
                ...sample.toolSequence.map((s) => s.toolName),
                ...matched.flatMap((m) => m.triggers ?? []),
            ])).slice(0, 8);
            const tags = Array.from(new Set(['auto-distilled', 'strict-sop', ...matched.flatMap((m) => m.tags ?? [])]));
            const stepsMarkdown = sample.toolSequence
                .map((step, idx) => `${idx + 1}. 调用 \`${step.toolName}\`：${step.actionSummary}`)
                .join('\n');
            const body = [
                `# ${safeTitle}`,
                '',
                '## 严格执行步骤（strict_steps）',
                stepsMarkdown,
                '',
                '## 工具链签名',
                `\`${signature}\``,
                '',
                '## 确定性验收标准',
                '- 按上述顺序执行，严禁跳过验证步骤。',
                '- 遇到同类报错 >= 2 次时停止重试并上报压缩诊断。',
            ].join('\n');
            const isCandidate = targetStatus === 'candidate';
            const doc = {
                id,
                name: `${safeTitle} SOP`,
                version: '0.1.0',
                summary: `高频工作流（${signature}），命中 ${matched.length} 次相似任务${isCandidate ? '（候选待独立验收）' : '自动沉淀'}`,
                sopMode: 'strict_steps',
                triggers,
                tags,
                status: targetStatus,
                hitCount: matched.length,
                successRate: isCandidate ? 0 : 1.0,
                avgStepSavings: isCandidate ? 0 : 1,
                decayScore: 1.0,
                lineageTrajectoryIds: matched.map((m) => m.sessionId),
                updatedAt: new Date().toISOString(),
                compileCandidate: !isCandidate && matched.length >= 5,
                body,
            };
            created.push(this.saveSkill(doc));
        }
        return created;
    }
}
//# sourceMappingURL=manager.js.map