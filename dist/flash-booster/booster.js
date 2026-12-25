/**
 * L2 DeepSeek-V4.1-Flash 弱模型战力放大与极端省钱引擎（P2 进阶版）
 * - 零 Token 工具裁剪 / 日志裁切 / 三段式 Prefix Cache 冻结 / 每日预算硬闸门
 * - 外部状态机（task_state.json）钉住长程目标（<= 120 Token）
 * - 僵局熔断检测 + <= 500 Token 压缩诊断微剂量借脑并自动切回 Flash
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { estimateTokens, } from '../types.js';
export const DEFAULT_FLASH_BOOSTER_CONFIG = {
    primaryModel: 'deepseek-v4.1-flash',
    maxExposedTools: 8,
    prefixCacheFreeze: true,
    toolOutputMaxLines: 60,
    stuckRetryThreshold: 2,
    dailyEvoTokenBudget: 200000,
};
const ERROR_ANCHOR_PATTERN = /\b(error|exception|failed|failure|fatal|traceback|syntaxerror|typeerror|referenceerror|exit code|enoent|eaccess|panic)\b|错误|失败|异常/i;
function extractKeywords(text) {
    const lower = text.toLowerCase();
    const asciiWords = lower.match(/[a-z0-9_]{2,}/g) ?? [];
    const cjkBlocks = lower.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
    const cjkBigrams = [];
    for (const block of cjkBlocks) {
        cjkBigrams.push(block);
        for (let i = 0; i < block.length - 1; i++) {
            cjkBigrams.push(block.slice(i, i + 2));
        }
    }
    return Array.from(new Set([...asciiWords, ...cjkBigrams]));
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
function sanitizeSessionId(sessionId) {
    return sessionId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'default';
}
export class FlashBooster {
    config;
    budgetPath;
    stateDir;
    /** 白天所有本地路由/裁切/冻结/状态机/预算统计均严禁额外调用 LLM */
    _llmCallsMade = 0;
    _teacherEscalations = 0;
    failureStates = new Map();
    constructor(evoRoot, config = {}) {
        this.config = { ...DEFAULT_FLASH_BOOSTER_CONFIG, ...config };
        const lineageDir = nodePath.join(evoRoot, 'lineage');
        this.stateDir = nodePath.join(evoRoot, 'state');
        fs.mkdirSync(lineageDir, { recursive: true });
        fs.mkdirSync(this.stateDir, { recursive: true });
        this.budgetPath = nodePath.join(lineageDir, 'evo-budget.json');
    }
    get llmCallsMade() {
        return this._llmCallsMade;
    }
    get teacherEscalations() {
        return this._teacherEscalations;
    }
    /**
     * 零 Token 本地路由：动态裁剪每轮暴露给 Flash 的工具集（默认 <= 8 个）
     */
    maskTools(intent, allTools, maxTools = this.config.maxExposedTools) {
        if (allTools.length <= maxTools) {
            return [...allTools];
        }
        const keywords = extractKeywords(intent);
        const scored = allTools.map((tool, index) => {
            let score = tool.core ? 10 : 0;
            const haystack = [tool.name, tool.description ?? '', ...(tool.tags ?? [])]
                .join(' ')
                .toLowerCase();
            for (const kw of keywords) {
                if (tool.name.toLowerCase().includes(kw)) {
                    score += 6;
                }
                else if (haystack.includes(kw)) {
                    score += 2;
                }
            }
            return { tool, score, index };
        });
        scored.sort((a, b) => b.score - a.score || a.index - b.index);
        return scored.slice(0, maxTools).map((s) => s.tool);
    }
    /**
     * 零 Token 本地日志裁切：保留头部 + 报错锚点行 + 尾部，
     * 总行数严格 <= maxLines 且 UTF-8 总字节数严格 <= maxBytes（默认 16384 字节）。
     */
    compactToolOutput(toolName, rawOutput, maxLines = this.config.toolOutputMaxLines, maxBytes = 16384) {
        const rawBytes = Buffer.byteLength(rawOutput, 'utf8');
        const lines = rawOutput.split(/\r?\n/);
        if (lines.length <= maxLines && rawBytes <= maxBytes) {
            return rawOutput;
        }
        let compacted = rawOutput;
        if (lines.length > maxLines) {
            const headBudget = Math.max(4, Math.floor(maxLines * 0.25));
            const tailBudget = Math.max(4, Math.floor(maxLines * 0.25));
            const middleBudget = Math.max(0, maxLines - headBudget - tailBudget - 2);
            const headIndices = new Set();
            for (let i = 0; i < headBudget && i < lines.length; i++)
                headIndices.add(i);
            const tailIndices = new Set();
            for (let i = Math.max(0, lines.length - tailBudget); i < lines.length; i++) {
                tailIndices.add(i);
            }
            const anchorIndices = [];
            for (let i = headBudget; i < lines.length - tailBudget; i++) {
                const line = lines[i] ?? '';
                if (ERROR_ANCHOR_PATTERN.test(line)) {
                    anchorIndices.push(i);
                    if (anchorIndices.length >= middleBudget)
                        break;
                }
            }
            const result = [];
            for (const idx of Array.from(headIndices).sort((a, b) => a - b)) {
                result.push(lines[idx] ?? '');
            }
            const omittedCount = lines.length - headIndices.size - tailIndices.size - anchorIndices.length;
            if (anchorIndices.length > 0) {
                result.push(`... [${toolName} 已裁切 ${Math.max(0, omittedCount)} 行无关日志，保留报错锚点] ...`);
                for (const idx of anchorIndices) {
                    result.push(lines[idx] ?? '');
                }
            }
            else {
                result.push(`... [${toolName} 已裁切 ${Math.max(0, omittedCount)} 行中间日志] ...`);
            }
            const tailList = Array.from(tailIndices).sort((a, b) => a - b);
            const remaining = maxLines - result.length;
            const clippedTail = remaining > 0 ? tailList.slice(-remaining) : [];
            for (const idx of clippedTail) {
                result.push(lines[idx] ?? '');
            }
            compacted = result.slice(0, maxLines).join('\n');
        }
        if (Buffer.byteLength(compacted, 'utf8') > maxBytes) {
            const marker = `\n... [${toolName} 单行/输出超 ${maxBytes} 字节已安全截断，保留首尾] ...\n`;
            const markerBytes = Buffer.byteLength(marker, 'utf8');
            const avail = Math.max(128, maxBytes - markerBytes);
            const headBudgetBytes = Math.floor(avail * 0.5);
            const tailBudgetBytes = avail - headBudgetBytes;
            const sliceUtf8Head = (text, limit) => {
                const buf = Buffer.from(text, 'utf8');
                if (buf.length <= limit)
                    return text;
                let end = limit;
                // 回退至合法 UTF-8 字符边界
                while (end > 0 && (buf[end] & 0xc0) === 0x80)
                    end--;
                return buf.subarray(0, end).toString('utf8');
            };
            const sliceUtf8Tail = (text, limit) => {
                const buf = Buffer.from(text, 'utf8');
                if (buf.length <= limit)
                    return text;
                let start = buf.length - limit;
                while (start < buf.length && (buf[start] & 0xc0) === 0x80)
                    start++;
                return buf.subarray(start).toString('utf8');
            };
            const head = sliceUtf8Head(compacted, headBudgetBytes);
            const tail = sliceUtf8Tail(compacted, tailBudgetBytes);
            compacted = `${head}${marker}${tail}`;
            // 极端小 maxBytes 兜底
            if (Buffer.byteLength(compacted, 'utf8') > maxBytes) {
                compacted = sliceUtf8Head(compacted, maxBytes);
            }
        }
        return compacted;
    }
    /**
     * 三段式冻结布局：staticPrefix 白天冻结不变，最大化 DeepSeek Context Cache 命中
     */
    buildCacheFriendlyPrompt(input) {
        const cacheKeyHash = crypto
            .createHash('sha256')
            .update(input.staticPrefix, 'utf8')
            .digest('hex');
        const messages = [
            {
                role: 'system',
                content: input.staticPrefix,
                ...(this.config.prefixCacheFreeze ? { cacheControl: 'ephemeral' } : {}),
            },
        ];
        if (input.sessionContext.trim().length > 0) {
            messages.push({
                role: 'user',
                content: input.sessionContext,
            });
        }
        messages.push({
            role: 'user',
            content: input.dynamicTail,
        });
        return { messages, cacheKeyHash };
    }
    taskStatePath(sessionId) {
        return nodePath.join(this.stateDir, `${sanitizeSessionId(sessionId)}.task_state.json`);
    }
    /** 保存外部状态机（task_state.json），帮助弱模型在长程任务中不失忆 */
    saveTaskState(state) {
        const normalized = {
            ...state,
            updatedAt: new Date().toISOString(),
        };
        fs.writeFileSync(this.taskStatePath(state.sessionId), JSON.stringify(normalized, null, 2), 'utf8');
        return normalized;
    }
    getTaskState(sessionId) {
        const p = this.taskStatePath(sessionId);
        if (!fs.existsSync(p))
            return undefined;
        return JSON.parse(fs.readFileSync(p, 'utf8'));
    }
    /** 将外部状态机压缩渲染为严格 <= maxTokens（默认 120）的钉住片段，注入 dynamicTail */
    renderPinnedTaskState(sessionId, maxTokens = 120) {
        const state = this.getTaskState(sessionId);
        if (!state)
            return '';
        const compact = [
            `[TASK_STATE] goal=${state.goal}`,
            `step=${state.currentStep}`,
            `done=${state.completedSteps.length}`,
            ...(state.verifyCmd ? [`verify=${state.verifyCmd}`] : []),
            `budget=${state.remainingBudget}`,
        ].join(' | ');
        return truncateToTokenBudget(compact, maxTokens);
    }
    /** 记录每步执行结果，供僵局熔断检测使用（零 LLM 成本） */
    recordStepOutcome(sessionId, outcome) {
        const current = this.failureStates.get(sessionId) ?? {
            consecutiveSameError: 0,
            consecutiveNoProgress: 0,
            recentActions: [],
        };
        if (outcome.errorSignature) {
            if (current.lastErrorSignature === outcome.errorSignature) {
                current.consecutiveSameError += 1;
            }
            else {
                current.lastErrorSignature = outcome.errorSignature;
                current.consecutiveSameError = 1;
            }
            current.recentActions.push(`${outcome.toolName ?? 'step'}:ERR(${outcome.errorSignature.slice(0, 60)})`);
        }
        else if (outcome.stateProgressed) {
            current.lastErrorSignature = undefined;
            current.consecutiveSameError = 0;
            current.recentActions.push(`${outcome.toolName ?? 'step'}:OK`);
        }
        else {
            current.recentActions.push(`${outcome.toolName ?? 'step'}:NO_PROGRESS`);
        }
        if (outcome.stateProgressed) {
            current.consecutiveNoProgress = 0;
        }
        else {
            current.consecutiveNoProgress += 1;
        }
        if (current.recentActions.length > 6) {
            current.recentActions = current.recentActions.slice(-6);
        }
        this.failureStates.set(sessionId, current);
    }
    /**
     * 僵局熔断与微剂量借脑：
     * - 连续同类报错 >= stuckRetryThreshold（默认 2）或连续无进展 >= 3 判定为 stuck
     * - 输出 <= 500 Token 的压缩诊断摘要
     * - 若传入 advisor，则仅借脑 1 次拿到决策并立即切回 primaryModel（deepseek-v4.1-flash）
     */
    async detectStuckAndEscalate(sessionId, opts = {}) {
        const state = this.failureStates.get(sessionId);
        if (!state) {
            return { stuck: false, suggestedTier: 'flash', activeModel: this.config.primaryModel };
        }
        const hitErrorLoop = state.consecutiveSameError >= this.config.stuckRetryThreshold;
        const hitNoProgress = state.consecutiveNoProgress >= 3;
        if (!hitErrorLoop && !hitNoProgress) {
            return { stuck: false, suggestedTier: 'flash', activeModel: this.config.primaryModel };
        }
        const reason = hitErrorLoop
            ? `连续 ${state.consecutiveSameError} 次同类报错: ${state.lastErrorSignature}`
            : `连续 ${state.consecutiveNoProgress} 轮无实质状态推进`;
        const taskState = this.getTaskState(sessionId);
        const rawDiagnostic = [
            `[STUCK_DIAGNOSTIC]`,
            `goal: ${taskState?.goal ?? '未设置'}`,
            `currentStep: ${taskState?.currentStep ?? '未知'}`,
            `reason: ${reason}`,
            `recentActions: ${state.recentActions.join(' -> ')}`,
            `请用不超过 2 句话给出下一步确定性破局动作。`,
        ].join('\n');
        const escalateSummary = truncateToTokenBudget(rawDiagnostic, 500);
        if (opts.advisor) {
            const estTokens = estimateTokens(escalateSummary) + 120;
            const budget = this.consumeEvolutionBudget(estTokens);
            if (!budget.allowed) {
                return {
                    stuck: true,
                    reason: `${reason}（今日进化/借脑预算已耗尽，保持等待人工介入）`,
                    escalateSummary,
                    suggestedTier: 'teacher',
                    activeModel: this.config.primaryModel,
                };
            }
            const reply = await opts.advisor(escalateSummary);
            this._teacherEscalations += 1;
            // 拿到破局决策后重置连续失败计数，立即切回廉价主力 Flash 模型
            this.failureStates.set(sessionId, {
                lastErrorSignature: undefined,
                consecutiveSameError: 0,
                consecutiveNoProgress: 0,
                recentActions: ['teacher:UNBLOCKED'],
            });
            return {
                stuck: true,
                reason,
                escalateSummary,
                teacherDecision: reply.decision,
                suggestedTier: 'flash',
                activeModel: this.config.primaryModel,
            };
        }
        return {
            stuck: true,
            reason,
            escalateSummary,
            suggestedTier: 'teacher',
            activeModel: this.config.primaryModel,
        };
    }
    readLedger() {
        const today = new Date().toISOString().slice(0, 10);
        if (!fs.existsSync(this.budgetPath)) {
            return { date: today, usedTokens: 0 };
        }
        const ledger = JSON.parse(fs.readFileSync(this.budgetPath, 'utf8'));
        if (ledger.date !== today) {
            return { date: today, usedTokens: 0 };
        }
        return ledger;
    }
    /**
     * 每日进化成本预算硬闸门
     */
    consumeEvolutionBudget(tokens) {
        if (tokens < 0) {
            throw new Error('tokens 不能为负数');
        }
        const ledger = this.readLedger();
        const limit = this.config.dailyEvoTokenBudget;
        if (ledger.usedTokens + tokens > limit) {
            return { allowed: false, remaining: Math.max(0, limit - ledger.usedTokens) };
        }
        const nextLedger = {
            date: ledger.date,
            usedTokens: ledger.usedTokens + tokens,
        };
        fs.writeFileSync(this.budgetPath, JSON.stringify(nextLedger, null, 2), 'utf8');
        return { allowed: true, remaining: Math.max(0, limit - nextLedger.usedTokens) };
    }
}
/**
 * 按会话隔离的回合步数预算跟踪器（qa: 软 4 / 硬 8；coding: 软 16 / 硬 32）。
 * - 区分「显式固定模式 (pinned)」与「默认模式」：未固定的会话在调用编码/命令工具时可自动升级为 coding
 * - 支持显式续期（grantContinuation），并行会话互不干扰。
 */
export class TurnBudgetTracker {
    entries = new Map();
    limitsFor(mode) {
        return mode === 'coding' ? { softCap: 16, hardCap: 32 } : { softCap: 4, hardCap: 8 };
    }
    setMode(sessionId, mode, opts = {}) {
        const pinned = opts.pinned !== false;
        const limits = this.limitsFor(mode);
        const cur = this.entries.get(sessionId);
        if (cur) {
            cur.mode = mode;
            cur.pinned = pinned;
            cur.softCap = limits.softCap;
            cur.hardCap = limits.hardCap;
            return;
        }
        this.entries.set(sessionId, {
            mode,
            pinned,
            steps: 0,
            softCap: limits.softCap,
            hardCap: limits.hardCap,
            softWarned: false,
        });
    }
    /**
     * 仅当会话未被显式固定（pinned === false）时，允许按工具类型自动升级至 coding（16/32）。
     */
    promoteIfUnpinned(sessionId, targetMode) {
        const cur = this.entries.get(sessionId);
        if (cur?.pinned)
            return false;
        if (cur && cur.mode === targetMode)
            return false;
        const limits = this.limitsFor(targetMode);
        if (cur) {
            cur.mode = targetMode;
            cur.softCap = Math.max(cur.softCap, limits.softCap);
            cur.hardCap = Math.max(cur.hardCap, limits.hardCap);
            if (cur.steps < cur.softCap)
                cur.softWarned = false;
            return true;
        }
        this.entries.set(sessionId, {
            mode: targetMode,
            pinned: false,
            steps: 0,
            softCap: limits.softCap,
            hardCap: limits.hardCap,
            softWarned: false,
        });
        return true;
    }
    grantContinuation(sessionId, extraSteps = 4) {
        const cur = this.entries.get(sessionId) ?? {
            mode: 'qa',
            pinned: false,
            steps: 0,
            ...this.limitsFor('qa'),
            softWarned: false,
        };
        const delta = Math.max(1, Math.round(extraSteps));
        cur.hardCap += delta;
        cur.softCap = Math.max(cur.softCap, cur.steps + Math.ceil(delta / 2));
        cur.softWarned = false;
        this.entries.set(sessionId, cur);
    }
    beforeStep(sessionId, defaultMode = 'qa') {
        let entry = this.entries.get(sessionId);
        if (!entry) {
            const limits = this.limitsFor(defaultMode);
            entry = {
                mode: defaultMode,
                pinned: false,
                steps: 0,
                softCap: limits.softCap,
                hardCap: limits.hardCap,
                softWarned: false,
            };
            this.entries.set(sessionId, entry);
        }
        entry.steps += 1;
        if (entry.steps > entry.hardCap) {
            return {
                action: 'reject',
                steps: entry.steps,
                softCap: entry.softCap,
                hardCap: entry.hardCap,
                reason: `[预算硬上限] 会话 ${sessionId} 当前模式 ${entry.mode} 已超出单轮 ${entry.hardCap} 步上限，请先总结已有结论或显式续期后再继续。`,
            };
        }
        if (entry.steps >= entry.softCap && !entry.softWarned) {
            entry.softWarned = true;
            return {
                action: 'warn',
                steps: entry.steps,
                softCap: entry.softCap,
                hardCap: entry.hardCap,
                message: `[预算提醒] 本轮已执行 ${entry.steps}/${entry.hardCap} 步（${entry.mode} 模式）。请收敛结论、避免重复检索；若确需继续请简述下一步理由。`,
            };
        }
        return {
            action: 'allow',
            steps: entry.steps,
            softCap: entry.softCap,
            hardCap: entry.hardCap,
        };
    }
    reset(sessionId) {
        this.entries.delete(sessionId);
    }
    getState(sessionId) {
        const entry = this.entries.get(sessionId);
        if (!entry)
            return undefined;
        return {
            mode: entry.mode,
            steps: entry.steps,
            softCap: entry.softCap,
            hardCap: entry.hardCap,
        };
    }
}
const MUTATING_PROGRESS_TOOLS_RE = /(edit|write|create|patch|update|delete|rename|move)_file|apply_patch/i;
function stableNormalizeArgs(args) {
    if (args === null || args === undefined)
        return '';
    if (typeof args === 'string')
        return args.trim().replace(/\s+/g, ' ');
    if (typeof args !== 'object')
        return String(args);
    if (Array.isArray(args))
        return `[${args.map(stableNormalizeArgs).join(',')}]`;
    const rec = args;
    const keys = Object.keys(rec).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableNormalizeArgs(rec[k])}`).join(',')}}`;
}
/**
 * 重复检索熔断器：同一会话连续 3 次相同规范化 (toolName, args) 且返回摘要无变化 → 拦截；
 * 查询词/翻页变化或发生文件编辑/实质进展时立即重置。
 */
export class SearchLoopBreaker {
    states = new Map();
    pendingCalls = new Map();
    maxRepeats;
    constructor(maxRepeats = 3) {
        this.maxRepeats = Math.max(2, maxRepeats);
    }
    normalizeCallKey(toolName, args) {
        return `${toolName.trim().toLowerCase()}|${stableNormalizeArgs(args)}`;
    }
    checkBeforeCall(sessionId, toolName, args) {
        const key = this.normalizeCallKey(toolName, args);
        if (MUTATING_PROGRESS_TOOLS_RE.test(toolName)) {
            this.states.delete(sessionId);
            this.pendingCalls.set(sessionId, key);
            return { blocked: false };
        }
        this.pendingCalls.set(sessionId, key);
        const st = this.states.get(sessionId);
        if (st && st.lastCallKey === key && st.repeatCount >= this.maxRepeats) {
            return {
                blocked: true,
                reason: `[重复检索熔断] 工具 ${toolName} 相同参数已连续重复 ${st.repeatCount} 次且结果无变化，请更换关键词、翻页或直接给出当前结论。`,
            };
        }
        return { blocked: false };
    }
    recordAfterCall(sessionId, toolName, args, outputText, isError = false) {
        if (!isError && MUTATING_PROGRESS_TOOLS_RE.test(toolName)) {
            this.states.delete(sessionId);
            return;
        }
        const callKey = this.normalizeCallKey(toolName, args);
        const digest = crypto.createHash('sha256').update(outputText, 'utf8').digest('hex').slice(0, 16);
        const cur = this.states.get(sessionId);
        if (cur && cur.lastCallKey === callKey && cur.lastDigest === digest) {
            cur.repeatCount += 1;
            return;
        }
        this.states.set(sessionId, {
            lastCallKey: callKey,
            lastDigest: digest,
            repeatCount: 1,
        });
    }
    reset(sessionId) {
        this.states.delete(sessionId);
        this.pendingCalls.delete(sessionId);
    }
}
//# sourceMappingURL=booster.js.map