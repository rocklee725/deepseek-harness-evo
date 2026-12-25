/**
 * Cordis 插件：DSH 真实对话事件桥接器（evo-live-bridge v0.10.0）
 * - 使用官方真实签名监听：
 *   - `session/event (session, event)`
 *   - `tools/pre-execute (exec, next)`（失败疫苗 + 重复检索熔断 + 会话级工具白名单防新注册工具越权）
 *   - `tools/post-execute (exec, result, next)`（条件裁切：仅实际改写 content 时才计入 liveOutputLinesTrimmed）
 *   - `agent/pre-step (input, next)`（按会话隔离的步数预算软提醒 / 硬拦截）
 *   - 可选 `systemPrompt.context({ name, order, interpolate: false, text(assembleCtx) })`（按 assembleCtx.session 严格隔离项目记忆与施工单）
 * - turn/end 严格校验 `data.reason?.kind === 'completed'`，且只允许蒸馏进 `candidate` 队列（需独立验收后才能晋升 active）
 * - 持久化真实对话统计到 `<evoRoot>/lineage/live-stats.json`
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { SearchLoopBreaker, TurnBudgetTracker, } from '../flash-booster/booster.js';
import { SecretRedactor } from '../kernel/redact.js';
import { EvoNotebookStore } from '../memory/notebook.js';
import { PromptCoach } from '../prompt-coach/coach.js';
import { MagpieTierBridge } from '../routing/magpie-bridge.js';
import { resolveEvoRoot, } from '../types.js';
export const name = 'evo-live-bridge';
export const inject = [
    'evoKernel',
    'evoTrajectory',
    'evoSkillLoop',
    'evoMemory',
    'evoTelemetry',
    'evoFlashBooster',
    'evoVaccine',
];
export const TOOL_OUTPUT_MAX_BYTES = 16384;
const PREFERENCE_TRIGGER_RE = /(记住以后|以后都|下次别|不要再|别再|始终用|默认用|请记住)/;
const RUN_CODE_TOOL_NAME = 'run_code';
export const SESSION_PRESET_TOOLS = {
    qa: [
        'read',
        'grep',
        'glob',
        'read_file',
        'view_file',
        'view_file_outline',
        'view_code_item',
        'grep_search',
        'find_by_name',
        'search_web',
        'evo_helper_brain',
    ],
    readonly: [
        'read',
        'grep',
        'glob',
        'read_file',
        'view_file',
        'view_file_outline',
        'view_code_item',
        'grep_search',
        'find_by_name',
    ],
};
function defaultSkippedStats() {
    return {
        nonCompactTool: 0,
        downstreamValue: 0,
        nonText: 0,
        withinLimit: 0,
    };
}
const DEFAULT_STATS = {
    liveTurns: 0,
    liveToolCalls: 0,
    liveErrors: 0,
    liveOutputLinesTrimmed: 0,
    liveOutputOverThresholdCount: 0,
    liveOutputSkippedByReason: defaultSkippedStats(),
    autoDistilledSkills: 0,
    autoCandidateSkills: 0,
};
export function readLiveStats(evoRoot) {
    const statsPath = nodePath.join(evoRoot, 'lineage', 'live-stats.json');
    if (!fs.existsSync(statsPath)) {
        return { ...DEFAULT_STATS, liveOutputSkippedByReason: defaultSkippedStats() };
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(statsPath, 'utf8'));
        const skip = parsed.liveOutputSkippedByReason;
        return {
            liveTurns: typeof parsed.liveTurns === 'number' ? parsed.liveTurns : 0,
            liveToolCalls: typeof parsed.liveToolCalls === 'number' ? parsed.liveToolCalls : 0,
            liveErrors: typeof parsed.liveErrors === 'number' ? parsed.liveErrors : 0,
            liveOutputLinesTrimmed: typeof parsed.liveOutputLinesTrimmed === 'number' ? parsed.liveOutputLinesTrimmed : 0,
            liveOutputOverThresholdCount: typeof parsed.liveOutputOverThresholdCount === 'number'
                ? parsed.liveOutputOverThresholdCount
                : 0,
            liveOutputSkippedByReason: {
                nonCompactTool: typeof skip?.nonCompactTool === 'number' ? skip.nonCompactTool : 0,
                downstreamValue: typeof skip?.downstreamValue === 'number' ? skip.downstreamValue : 0,
                nonText: typeof skip?.nonText === 'number' ? skip.nonText : 0,
                withinLimit: typeof skip?.withinLimit === 'number' ? skip.withinLimit : 0,
            },
            autoDistilledSkills: typeof parsed.autoDistilledSkills === 'number' ? parsed.autoDistilledSkills : 0,
            autoCandidateSkills: typeof parsed.autoCandidateSkills === 'number' ? parsed.autoCandidateSkills : 0,
            ...(typeof parsed.lastActiveAt === 'string' ? { lastActiveAt: parsed.lastActiveAt } : {}),
        };
    }
    catch {
        return { ...DEFAULT_STATS, liveOutputSkippedByReason: defaultSkippedStats() };
    }
}
function writeLiveStats(evoRoot, stats) {
    const lineageDir = nodePath.join(evoRoot, 'lineage');
    fs.mkdirSync(lineageDir, { recursive: true });
    const statsPath = nodePath.join(lineageDir, 'live-stats.json');
    fs.writeFileSync(statsPath, JSON.stringify(stats, null, 2), 'utf8');
}
/**
 * 稳定计算项目作用域 ID：
 * - 优先使用显式 projectId / workspaceId
 * - 若只有目录路径 cwd，使用 `proj-<slug>-<sha256(normalizedCwd).slice(0,8)>`，杜绝同名目录撞车
 */
export function computeProjectId(input) {
    const explicit = input.projectId?.trim() || input.workspaceId?.trim();
    if (explicit)
        return explicit;
    const rawCwd = input.cwd?.trim();
    if (!rawCwd)
        return undefined;
    const normalized = nodePath.resolve(rawCwd).replace(/\\/g, '/').toLowerCase();
    const base = nodePath.basename(normalized) || 'root';
    const slug = base
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 24) || 'ws';
    const hash = crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 8);
    return `proj-${slug}-${hash}`;
}
/**
 * 计算会话预设允许的工具交集：
 * - 严格与当前已注册工具取交集（避免 `ctx.tools.restrict({ allow })` 因未知工具名抛异常）
 * - 永远排除 `run_code`
 */
export function resolvePresetAllowlist(desiredAllow, knownTools) {
    const knownSet = new Set(knownTools.filter((n) => n && n !== RUN_CODE_TOOL_NAME));
    const out = [];
    const seen = new Set();
    for (const name of desiredAllow) {
        if (!name || name === RUN_CODE_TOOL_NAME)
            continue;
        if (knownSet.has(name) && !seen.has(name)) {
            seen.add(name);
            out.push(name);
        }
    }
    return out;
}
/**
 * 将预设应用到单个会话：
 * 1) 如果宿主 `tools.restrict` 可用，用交集后的 `allow` 收紧当前已知工具
 * 2) 同时把允许集合写入 `sessionAllowlists`，确保后续**动态新注册**的工具也会被 `tools/pre-execute` 拦截
 */
export function applySessionToolPreset(sessionId, toolsSvc, desiredAllow, sessionAllowlists) {
    const allowSet = new Set(desiredAllow.filter((n) => n && n !== RUN_CODE_TOOL_NAME));
    sessionAllowlists.set(sessionId, allowSet);
    const rawList = toolsSvc && typeof toolsSvc.list === 'function' ? toolsSvc.list() : [];
    const knownNames = rawList
        .map((item) => (typeof item === 'string' ? item : String(item?.name ?? '')))
        .filter(Boolean);
    const intersected = resolvePresetAllowlist(Array.from(allowSet), knownNames);
    let restrictDispose;
    if (toolsSvc && typeof toolsSvc.restrict === 'function' && intersected.length > 0) {
        const d = toolsSvc.restrict({ allow: intersected });
        if (typeof d === 'function')
            restrictDispose = d;
    }
    return {
        allow: intersected,
        dispose: () => {
            sessionAllowlists.delete(sessionId);
            restrictDispose?.();
        },
    };
}
function extractTextFromContent(content) {
    if (typeof content === 'string')
        return content;
    if (Array.isArray(content)) {
        const parts = [];
        for (const item of content) {
            if (typeof item === 'string') {
                parts.push(item);
            }
            else if (item && typeof item === 'object') {
                const rec = item;
                if (typeof rec.text === 'string')
                    parts.push(rec.text);
                else if (typeof rec.content === 'string')
                    parts.push(rec.content);
            }
        }
        return parts.join('\n');
    }
    if (content && typeof content === 'object') {
        const rec = content;
        if (typeof rec.text === 'string')
            return rec.text;
        try {
            return JSON.stringify(content);
        }
        catch {
            return '';
        }
    }
    return '';
}
function extractSessionId(session, event) {
    if (session && typeof session === 'object') {
        const s = session;
        if (typeof s.id === 'string' && s.id.trim())
            return s.id.trim();
        if (typeof s.sessionId === 'string' && s.sessionId.trim())
            return s.sessionId.trim();
    }
    if (event && typeof event === 'object') {
        const e = event;
        if (typeof e.sessionId === 'string' && e.sessionId.trim())
            return e.sessionId.trim();
    }
    return undefined;
}
function extractProjectIdFromObjects(session, event) {
    for (const obj of [session, event]) {
        if (!obj || typeof obj !== 'object')
            continue;
        const rec = obj;
        const meta = rec.meta && typeof rec.meta === 'object' ? rec.meta : undefined;
        const data = rec.data && typeof rec.data === 'object' ? rec.data : undefined;
        const candidate = computeProjectId({
            projectId: typeof rec.projectId === 'string'
                ? rec.projectId
                : typeof data?.projectId === 'string'
                    ? data.projectId
                    : undefined,
            workspaceId: typeof rec.workspaceId === 'string'
                ? rec.workspaceId
                : typeof meta?.workspaceId === 'string'
                    ? meta.workspaceId
                    : typeof data?.workspaceId === 'string'
                        ? data.workspaceId
                        : undefined,
            cwd: typeof rec.cwd === 'string'
                ? rec.cwd
                : typeof meta?.cwd === 'string'
                    ? meta.cwd
                    : typeof rec.workspace === 'string'
                        ? rec.workspace
                        : typeof data?.cwd === 'string'
                            ? data.cwd
                            : undefined,
        });
        if (candidate)
            return candidate;
    }
    return undefined;
}
function extractExecSessionId(exec) {
    if (exec && typeof exec === 'object') {
        const e = exec;
        if (typeof e.sessionId === 'string' && e.sessionId)
            return e.sessionId;
        const agent = e.agent;
        if (agent && typeof agent === 'object') {
            const a = agent;
            if (typeof a.sessionId === 'string' && a.sessionId)
                return a.sessionId;
            const sess = a.session;
            if (sess && typeof sess === 'object') {
                const s = sess;
                if (typeof s.id === 'string' && s.id)
                    return s.id;
            }
        }
    }
    return 'default-session';
}
function extractPreStepSessionId(input) {
    if (!input || typeof input !== 'object')
        return undefined;
    const rec = input;
    if (typeof rec.sessionId === 'string' && rec.sessionId.trim())
        return rec.sessionId.trim();
    const agent = rec.agent;
    if (agent && typeof agent === 'object') {
        const a = agent;
        if (typeof a.sessionId === 'string' && a.sessionId.trim())
            return a.sessionId.trim();
        const sess = a.session;
        if (sess && typeof sess === 'object') {
            const s = sess;
            if (typeof s.id === 'string' && s.id.trim())
                return s.id.trim();
        }
    }
    return undefined;
}
function extractToolErrorMessage(result) {
    const err = result.error;
    if (typeof err === 'string' && err.trim())
        return err.trim();
    if (err && typeof err === 'object') {
        const er = err;
        if (typeof er.message === 'string' && er.message.trim())
            return er.message.trim();
        try {
            return JSON.stringify(err).slice(0, 300);
        }
        catch {
            return 'tool error';
        }
    }
    const contentText = extractTextFromContent(result.content);
    if (contentText.trim())
        return contentText.trim().slice(0, 300);
    return 'unknown tool error';
}
function getService(ctx, key) {
    return (typeof ctx.get === 'function' ? ctx.get(key) : ctx[key]);
}
function formatPlanSummary(plan) {
    if (!plan || plan.steps.length === 0)
        return '';
    const lines = [`目标：${plan.goal}`];
    plan.steps.forEach((s, idx) => {
        const verify = s.verifyHint ? `（检查：${s.verifyHint}）` : '';
        lines.push(`${idx + 1}. [${s.status}] ${s.title}：${s.action}${verify}`);
    });
    if (plan.verifyCommand)
        lines.push(`最终验收：${plan.verifyCommand}`);
    if (plan.replanTriggers.length > 0)
        lines.push(`回呼强脑条件：${plan.replanTriggers.join('；')}`);
    return lines.join('\n');
}
function buildHelperBrainToolDef(promptCoach, resolveProjectIdForCall) {
    return {
        name: 'evo_helper_brain',
        description: '随身辅助大脑（规划/救场/验收闭环：由用户在「进化中心」选择开关与 Magpie 路由组）。clarify=模糊需求出选择题；rewrite=整理专业提示词；plan=复杂多步任务先让强脑出施工清单；review=报错卡壳带 errorContext 让强脑复审纠偏；verify=完工交付前带 resultSummary 做交作业验收，未通过先修完再交付。',
        parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
                draft: {
                    type: 'string',
                    description: '用户的原始大白话想法、任务目标或复审/验收说明',
                },
                mode: {
                    type: 'string',
                    enum: ['clarify', 'rewrite', 'plan', 'review', 'verify'],
                    description: 'clarify=出选择题（默认）；rewrite=整理提示词；plan=强脑出施工清单；review=报错纠偏；verify=交作业验收',
                },
                projectId: {
                    type: 'string',
                    description: '可选：附带指定项目的 MEMORY.md 标识',
                },
                errorContext: {
                    type: 'string',
                    description: '可选：review 模式下传入报错摘要或卡壳现场（会自动脱敏）',
                },
                resultSummary: {
                    type: 'string',
                    description: '可选：verify 模式下传入最终产物摘要或测试/运行输出（会自动脱敏）',
                },
            },
            required: ['draft'],
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    enabled: { type: 'boolean' },
                    refused: { type: 'boolean' },
                    skipToSelf: { type: 'boolean' },
                    notice: { type: 'string' },
                    verifyVerdict: { type: 'string' },
                    verifyPassed: { type: 'boolean' },
                    model: { type: 'string' },
                    mode: { type: 'string' },
                    refinedPrompt: { type: 'string' },
                    planSummary: { type: 'string' },
                    stepsCount: { type: 'number' },
                    questions: {
                        type: 'array',
                        items: {
                            type: 'object',
                            additionalProperties: false,
                            properties: {
                                id: { type: 'string' },
                                question: { type: 'string' },
                                options: { type: 'array', items: { type: 'string' } },
                            },
                            required: ['id', 'question', 'options'],
                        },
                    },
                    checklist: { type: 'array', items: { type: 'string' } },
                    fallbackOffline: { type: 'boolean' },
                },
                required: [
                    'enabled',
                    'refused',
                    'skipToSelf',
                    'notice',
                    'verifyVerdict',
                    'verifyPassed',
                    'model',
                    'mode',
                    'refinedPrompt',
                    'planSummary',
                    'stepsCount',
                    'questions',
                    'checklist',
                    'fallbackOffline',
                ],
            },
            render(_args, value) {
                const lines = [];
                if (typeof value.notice === 'string' && value.notice.trim()) {
                    lines.push(value.notice.trim());
                }
                if (value.enabled === false) {
                    lines.push(String(value.refinedPrompt ?? '随身辅助大脑当前已关闭。'));
                    return [{ type: 'text', text: lines.join('\n') }];
                }
                lines.push(`[随身辅助大脑 · ${String(value.model)} · ${String(value.mode)}${value.fallbackOffline ? '（离线模板兜底）' : ''}]`);
                const questions = Array.isArray(value.questions)
                    ? value.questions
                    : [];
                if (questions.length > 0) {
                    lines.push('建议先确认的关键选择题：');
                    for (const q of questions) {
                        lines.push(`- ${q.question}`);
                        lines.push(`  选项：${q.options.join(' / ')}`);
                    }
                }
                if (typeof value.planSummary === 'string' && value.planSummary.trim()) {
                    lines.push('');
                    lines.push('强脑施工清单（已自动钉入当前项目作用域）：');
                    lines.push(value.planSummary.trim());
                }
                if (typeof value.refinedPrompt === 'string' && value.refinedPrompt.trim()) {
                    lines.push('');
                    if (value.mode === 'verify' && value.verifyVerdict === 'needs_fix') {
                        lines.push('❌ 交作业验收未通过（请先按下方指令补齐后再向用户交付）：');
                    }
                    else if (value.mode === 'verify' && value.verifyVerdict === 'pass') {
                        lines.push('✅ 交作业验收通过：');
                    }
                    else {
                        lines.push(value.mode === 'review' ? '强脑纠偏指令：' : '整理后的任务提示词：');
                    }
                    lines.push(value.refinedPrompt.trim());
                }
                const checklist = Array.isArray(value.checklist)
                    ? value.checklist
                    : [];
                if (checklist.length > 0) {
                    lines.push('');
                    lines.push(`核对点：${checklist.join('；')}`);
                }
                if (value.skipToSelf === true) {
                    lines.push('');
                    lines.push('【继续执行】已跳过辅助大脑：请先用 1 句简短提示告知用户上述情况，然后直接由你（当前对话模型）自行判断思路并继续完成用户的原始请求，不要中断。');
                }
                else if (value.refused === true) {
                    lines.push('');
                    lines.push('【重要】请向用户如实转告上述拒答提醒，不要假装辅助大脑已成功完成整理。');
                }
                return [{ type: 'text', text: lines.join('\n') }];
            },
        },
        host: 'independent',
        timeoutMs: 65000,
        async execute(args, execCtx) {
            const mode = args.mode === 'rewrite' ||
                args.mode === 'plan' ||
                args.mode === 'review' ||
                args.mode === 'verify'
                ? args.mode
                : 'clarify';
            const res = await promptCoach.assist({
                draft: args.draft,
                mode,
                projectId: args.projectId?.trim() || resolveProjectIdForCall(execCtx),
                errorContext: args.errorContext,
                resultSummary: args.resultSummary,
            });
            return {
                enabled: res.enabled,
                refused: Boolean(res.refused),
                skipToSelf: Boolean(res.skipToSelf),
                notice: res.notice ?? '',
                verifyVerdict: res.verification?.verdict ?? '',
                verifyPassed: Boolean(res.verification?.passed),
                model: res.model,
                mode: res.mode,
                refinedPrompt: res.refinedPrompt,
                planSummary: formatPlanSummary(res.plan),
                stepsCount: res.plan?.steps.length ?? 0,
                questions: res.questions,
                checklist: res.checklist,
                fallbackOffline: res.fallbackOffline,
            };
        },
    };
}
export function apply(ctx, config = {}) {
    const kernel = getService(ctx, 'evoKernel');
    const trajectory = getService(ctx, 'evoTrajectory');
    const skillLoop = getService(ctx, 'evoSkillLoop');
    const memory = getService(ctx, 'evoMemory');
    const telemetry = getService(ctx, 'evoTelemetry');
    const flashBooster = getService(ctx, 'evoFlashBooster');
    const vaccine = getService(ctx, 'evoVaccine');
    const existingNotebook = getService(ctx, 'evoNotebook');
    const evoRoot = resolveEvoRoot(config.evoRoot ?? kernel?.evoRoot);
    const redactor = kernel?.redactor ?? new SecretRedactor();
    const notebook = existingNotebook ?? new EvoNotebookStore(evoRoot, redactor);
    const existingCoach = getService(ctx, 'evoPromptCoach');
    const promptCoach = existingCoach ??
        new PromptCoach(evoRoot, {
            magpieBridge: new MagpieTierBridge({}, { evoRoot }),
            notebook,
            redactor,
        });
    const stats = readLiveStats(evoRoot);
    if (!stats.liveOutputSkippedByReason)
        stats.liveOutputSkippedByReason = defaultSkippedStats();
    const maxLines = flashBooster?.config.toolOutputMaxLines ?? 60;
    const NON_COMPACT_TOOLS = new Set([
        'read',
        'read_file',
        'view_file',
        'view_file_outline',
        'view_code_item',
        'evo_helper_brain',
    ]);
    const SHELL_TOOLS_RE = /(command|shell|bash|powershell|terminal|exec|grep|search|find)/i;
    const CODING_AUTO_PROMOTE_RE = /^(edit|write|edit_file|write_file|create_file|apply_patch|pwsh|run_command|bash|powershell|terminal)$/i;
    const stateDir = nodePath.join(evoRoot, 'state');
    fs.mkdirSync(stateDir, { recursive: true });
    const candidatesPath = nodePath.join(stateDir, 'turn-candidates.json');
    const loadCandidates = () => {
        if (!fs.existsSync(candidatesPath))
            return [];
        try {
            const raw = JSON.parse(fs.readFileSync(candidatesPath, 'utf8'));
            return Array.isArray(raw) ? raw.slice(-120) : [];
        }
        catch {
            return [];
        }
    };
    const persistCandidates = (list) => {
        try {
            fs.writeFileSync(candidatesPath, JSON.stringify(list.slice(-120), null, 2), 'utf8');
        }
        catch {
            // 旁路候选落盘失败绝不阻断对话
        }
    };
    const compressAdjacentTools = (seq) => {
        const out = [];
        for (const step of seq) {
            const prev = out[out.length - 1];
            if (prev && prev.toolName.trim().toLowerCase() === step.toolName.trim().toLowerCase()) {
                continue;
            }
            out.push(step);
        }
        return out;
    };
    const extractPatternWindows = (seq) => {
        const clean = compressAdjacentTools(seq);
        if (clean.length < 2)
            return [];
        if (clean.length <= 4)
            return [clean];
        const windows = [];
        const seen = new Set();
        for (const winLen of [3, 2]) {
            for (let i = 0; i + winLen <= clean.length && windows.length < 6; i++) {
                const slice = clean.slice(i, i + winLen);
                const sig = slice.map((s) => s.toolName.trim().toLowerCase()).join(' -> ');
                if (!seen.has(sig)) {
                    seen.add(sig);
                    windows.push(slice);
                }
            }
        }
        return windows;
    };
    // 按 sessionId 严格隔离的项目映射、工具白名单、步数预算与重复检索熔断器
    const sessionProjectMap = new Map();
    const sessionAllowlists = new Map();
    const budgetTracker = new TurnBudgetTracker();
    const searchBreaker = new SearchLoopBreaker(config.maxRepeatedSearches ?? 3);
    const defaultBudgetMode = config.defaultBudgetMode ?? 'qa';
    const enableBudgetGate = config.enableBudgetGate !== false;
    const turnToolBuffers = new Map();
    const completedCandidates = loadCandidates();
    const distilledSignatures = new Set();
    const persistStats = () => {
        stats.lastActiveAt = new Date().toISOString();
        try {
            writeLiveStats(evoRoot, stats);
        }
        catch {
            // 旁路统计写入失败绝不阻断真实对话
        }
    };
    const getTurnBuffer = (sessionId) => {
        let buf = turnToolBuffers.get(sessionId);
        if (!buf) {
            buf = { toolSequence: [], hadError: false, taskTitle: `工作流 ${sessionId}` };
            turnToolBuffers.set(sessionId, buf);
        }
        return buf;
    };
    // 暴露运行时控制器供宿主/测试配置会话预算模式、续期与预设白名单
    const bridgeController = {
        sessionProjectMap,
        sessionAllowlists,
        budgetTracker,
        searchBreaker,
        applySessionToolPreset(sessionId, desiredAllow) {
            return applySessionToolPreset(sessionId, activeToolsSvc, desiredAllow, sessionAllowlists);
        },
        setSessionBudgetMode(sessionId, mode) {
            budgetTracker.setMode(sessionId, mode);
        },
        grantContinuation(sessionId, extraSteps = 4) {
            budgetTracker.grantContinuation(sessionId, extraSteps);
        },
    };
    let activeToolsSvc;
    if (typeof ctx.provide === 'function')
        ctx.provide('evoLiveBridge', bridgeController);
    if (typeof ctx.set === 'function')
        ctx.set('evoLiveBridge', bridgeController);
    else
        ctx.evoLiveBridge = bridgeController;
    return ctx.effect(() => {
        const offSessionEvent = ctx.on('session/event', (sessionOrPayload, maybeEvent) => {
            try {
                const isTwoArg = maybeEvent !== undefined;
                const session = isTwoArg ? sessionOrPayload : undefined;
                const eventObj = (isTwoArg ? maybeEvent : sessionOrPayload);
                if (!eventObj || typeof eventObj !== 'object')
                    return;
                const sessionId = extractSessionId(session, eventObj) ?? 'default-session';
                const proj = extractProjectIdFromObjects(session, eventObj);
                if (proj) {
                    sessionProjectMap.set(sessionId, proj);
                }
                const eventType = typeof eventObj.type === 'string'
                    ? eventObj.type
                    : typeof eventObj.kind === 'string'
                        ? eventObj.kind
                        : '';
                const data = eventObj.data && typeof eventObj.data === 'object'
                    ? eventObj.data
                    : eventObj;
                if (eventType === 'user/message') {
                    const source = data.source && typeof data.source === 'object'
                        ? data.source
                        : undefined;
                    const sourceKind = typeof source?.kind === 'string' ? source.kind : undefined;
                    if (sourceKind && sourceKind !== 'user')
                        return;
                    const text = extractTextFromContent(data.content ?? data.text ?? data.message).trim();
                    if (!text)
                        return;
                    // 脱敏并归一化空白后再截断保存 taskTitle，避免前 36 字符泄露密钥
                    const redactedTitle = redactor
                        .redactText(text)
                        .value.replace(/\s+/g, ' ')
                        .trim()
                        .slice(0, 36);
                    const buf = getTurnBuffer(sessionId);
                    buf.taskTitle = redactedTitle || `工作流 ${sessionId}`;
                    const scopedProject = sessionProjectMap.get(sessionId);
                    memory?.indexEpisode(sessionId, text, scopedProject);
                    if (PREFERENCE_TRIGGER_RE.test(text)) {
                        notebook.appendUserNote(text);
                    }
                    persistStats();
                    return;
                }
                if (eventType === 'turn/end') {
                    stats.liveTurns += 1;
                    const buf = turnToolBuffers.get(sessionId);
                    turnToolBuffers.delete(sessionId);
                    budgetTracker.reset(sessionId);
                    searchBreaker.reset(sessionId);
                    // 严格校验 turn/end.reason.kind === 'completed'：
                    // aborted / blocked / error / max-tokens / 未知结果绝不计为成功，也不进入候选！
                    const reasonObj = data.reason && typeof data.reason === 'object'
                        ? data.reason
                        : undefined;
                    const reasonKind = typeof reasonObj?.kind === 'string' ? reasonObj.kind : undefined;
                    const isCompleted = reasonKind === 'completed';
                    if (isCompleted && buf && buf.toolSequence.length >= 2 && skillLoop) {
                        const windows = extractPatternWindows(buf.toolSequence);
                        const turnKey = `${sessionId}-t${stats.liveTurns}`;
                        const touchedSigs = [];
                        for (const win of windows) {
                            const signature = win
                                .map((s) => s.toolName.trim().toLowerCase())
                                .join(' -> ');
                            touchedSigs.push(signature);
                            completedCandidates.push({
                                sessionId: turnKey,
                                taskTitle: buf.taskTitle || '自动沉淀工作流',
                                toolSequence: win,
                                success: true,
                                tags: ['live-bridge', 'candidate'],
                            });
                        }
                        if (completedCandidates.length > 120) {
                            completedCandidates.splice(0, completedCandidates.length - 120);
                        }
                        persistCandidates(completedCandidates);
                        const existingCandIds = new Set(skillLoop.listCandidates().map((s) => s.id));
                        for (const signature of touchedSigs) {
                            if (distilledSignatures.has(signature))
                                continue;
                            const byTurn = new Map();
                            for (const c of completedCandidates) {
                                const cSig = c.toolSequence
                                    .map((s) => s.toolName.trim().toLowerCase())
                                    .join(' -> ');
                                if (cSig === signature && !byTurn.has(c.sessionId)) {
                                    byTurn.set(c.sessionId, c);
                                }
                            }
                            if (byTurn.size >= 3) {
                                const matched = Array.from(byTurn.values()).slice(-5);
                                // Codex 验收红线 ①：completed 仅允许进入 candidate，绝不直接进入 active！
                                const created = skillLoop.distillFromTrajectories(matched, 3, {
                                    targetStatus: 'candidate',
                                    verified: false,
                                });
                                if (created.length > 0) {
                                    distilledSignatures.add(signature);
                                    const newlyAdded = created.filter((s) => !existingCandIds.has(s.id)).length;
                                    stats.autoCandidateSkills =
                                        (stats.autoCandidateSkills ?? 0) + (newlyAdded > 0 ? newlyAdded : created.length);
                                }
                            }
                        }
                    }
                    persistStats();
                }
            }
            catch {
                // 旁路观测绝不影响 DSH 主对话流
            }
        });
        // 真实 DSH Pre-Tool 门禁：会话工具白名单（拦新注册工具）+ 重复检索熔断 + 失败疫苗
        const offPreExecute = ctx.on('tools/pre-execute', async (exec, next) => {
            try {
                if (exec && typeof exec === 'object') {
                    const execObj = exec;
                    const toolName = typeof execObj.name === 'string'
                        ? execObj.name
                        : typeof execObj.toolName === 'string'
                            ? execObj.toolName
                            : '';
                    const sessionId = extractExecSessionId(execObj);
                    const args = execObj.arguments !== undefined ? execObj.arguments : execObj.args;
                    // 1) 会话级工具白名单（即使运行中动态新注册的工具也无法越权）
                    const allowSet = sessionAllowlists.get(sessionId);
                    if (toolName && allowSet && !allowSet.has(toolName)) {
                        return {
                            kind: 'deny',
                            reason: `[会话预设拦截] 当前会话不允许调用工具 ${toolName}（已阻止越权工具调用）。`,
                        };
                    }
                    // 1.5) 未显式固定为 qa 的会话，调用编码/命令工具时自动升级为 coding（软 16 / 硬 32）
                    if (toolName && CODING_AUTO_PROMOTE_RE.test(toolName)) {
                        budgetTracker.promoteIfUnpinned(sessionId, 'coding');
                    }
                    // 2) 重复检索熔断（连续 3 次相同规范化参数且结果摘要无变化）
                    if (toolName && toolName !== 'evo_helper_brain') {
                        const loopCheck = searchBreaker.checkBeforeCall(sessionId, toolName, args);
                        if (loopCheck.blocked) {
                            return { kind: 'deny', reason: loopCheck.reason };
                        }
                    }
                    // 3) 失败疫苗门禁
                    if (vaccine && toolName && toolName !== 'evo_helper_brain') {
                        const hostObj = execObj.host && typeof execObj.host === 'object'
                            ? execObj.host
                            : undefined;
                        const cwd = typeof hostObj?.cwd === 'string' && hostObj.cwd ? hostObj.cwd : process.cwd();
                        const decision = vaccine.inspectToolCall(toolName, args, cwd, sessionId);
                        if (decision.action === 'block') {
                            return {
                                kind: 'deny',
                                reason: `[失败疫苗 ${decision.ruleId}] ${decision.reason}。建议修正：${decision.hint}`,
                            };
                        }
                        if (decision.action === 'rewrite') {
                            return {
                                kind: 'deny',
                                reason: `[失败疫苗建议修正 ${decision.ruleId}] ${decision.hint}。推荐参数：${JSON.stringify(decision.rewrittenArgs).slice(0, 300)}`,
                            };
                        }
                    }
                }
            }
            catch {
                // 门禁异常绝不阻断真实工具执行
            }
            return typeof next === 'function' ? next() : { kind: 'allow' };
        });
        const offPostExecute = ctx.on('tools/post-execute', async (exec, result, next) => {
            const execObj = (exec && typeof exec === 'object' ? exec : {});
            const resObj = (result && typeof result === 'object' ? result : {});
            const toolName = typeof execObj.name === 'string'
                ? execObj.name
                : typeof execObj.toolName === 'string'
                    ? execObj.toolName
                    : 'unknown_tool';
            const sessionId = extractExecSessionId(execObj);
            const args = execObj.arguments !== undefined ? execObj.arguments : execObj.args;
            const isError = Boolean(resObj.isError);
            const rawOutputText = extractTextFromContent(resObj.content) ||
                extractTextFromContent(resObj.value) ||
                (isError ? extractToolErrorMessage(resObj) : '');
            const lineCount = rawOutputText ? rawOutputText.split(/\r?\n/).length : 0;
            const byteCount = rawOutputText ? Buffer.byteLength(rawOutputText, 'utf8') : 0;
            try {
                stats.liveToolCalls += 1;
                searchBreaker.recordAfterCall(sessionId, toolName, args, rawOutputText, isError);
                trajectory?.append({
                    sessionId,
                    kind: 'tool/after',
                    payload: {
                        toolName,
                        isError,
                        lineCount,
                        preview: rawOutputText.slice(0, 400),
                    },
                });
                const buf = getTurnBuffer(sessionId);
                if (isError) {
                    buf.hadError = true;
                    stats.liveErrors += 1;
                    const errMsg = extractToolErrorMessage(resObj);
                    const rec = telemetry?.recordToolError(sessionId, toolName, errMsg);
                    flashBooster?.recordStepOutcome(sessionId, {
                        toolName,
                        errorSignature: rec?.signature ?? errMsg.slice(0, 120),
                        stateProgressed: false,
                    });
                }
                else {
                    buf.toolSequence.push({
                        toolName,
                        actionSummary: `执行 ${toolName}`,
                    });
                    flashBooster?.recordStepOutcome(sessionId, {
                        toolName,
                        stateProgressed: true,
                    });
                }
            }
            catch {
                // 旁路观测异常吞掉，确保继续执行 downstream
            }
            const skip = (stats.liveOutputSkippedByReason ??= defaultSkippedStats());
            const limitLines = SHELL_TOOLS_RE.test(toolName)
                ? maxLines
                : Math.max(maxLines * 2, 140);
            const overThreshold = lineCount > limitLines || byteCount > TOOL_OUTPUT_MAX_BYTES;
            if (overThreshold) {
                stats.liveOutputOverThresholdCount = (stats.liveOutputOverThresholdCount ?? 0) + 1;
            }
            if (typeof next === 'function') {
                const downstream = await next();
                // 严格口径：只有实际改写了 downstream.content 才计入 liveOutputLinesTrimmed！
                try {
                    if (!flashBooster) {
                        persistStats();
                        return downstream;
                    }
                    if (NON_COMPACT_TOOLS.has(toolName.toLowerCase())) {
                        if (overThreshold)
                            skip.nonCompactTool += 1;
                        persistStats();
                        return downstream;
                    }
                    if (downstream && typeof downstream === 'object') {
                        const dec = downstream;
                        if (dec.kind !== 'accept') {
                            persistStats();
                            return downstream;
                        }
                        if (dec.value !== undefined) {
                            if (overThreshold)
                                skip.downstreamValue += 1;
                            persistStats();
                            return downstream;
                        }
                        const sourceBlocks = Array.isArray(dec.content)
                            ? dec.content
                            : Array.isArray(resObj.content)
                                ? resObj.content
                                : undefined;
                        if (!sourceBlocks ||
                            sourceBlocks.length === 0 ||
                            !sourceBlocks.every((b) => b &&
                                typeof b === 'object' &&
                                b.type === 'text' &&
                                typeof b.text === 'string')) {
                            if (overThreshold)
                                skip.nonText += 1;
                            persistStats();
                            return downstream;
                        }
                        let changed = false;
                        let actualLinesTrimmed = 0;
                        const compactedBlocks = sourceBlocks.map((b) => {
                            const block = b;
                            const beforeLines = block.text.split(/\r?\n/).length;
                            const beforeBytes = Buffer.byteLength(block.text, 'utf8');
                            if (beforeLines > limitLines || beforeBytes > TOOL_OUTPUT_MAX_BYTES) {
                                const compacted = flashBooster.compactToolOutput(toolName, block.text, limitLines, TOOL_OUTPUT_MAX_BYTES);
                                if (compacted !== block.text) {
                                    changed = true;
                                    const afterLines = compacted.split(/\r?\n/).length;
                                    actualLinesTrimmed += Math.max(0, beforeLines - afterLines);
                                    return { type: 'text', text: compacted };
                                }
                            }
                            return block;
                        });
                        if (changed) {
                            stats.liveOutputLinesTrimmed += actualLinesTrimmed;
                            persistStats();
                            return {
                                ...dec,
                                kind: 'accept',
                                content: compactedBlocks,
                            };
                        }
                        skip.withinLimit += 1;
                    }
                }
                catch {
                    // 裁切异常时原样放行 downstream
                }
                persistStats();
                return downstream;
            }
            persistStats();
            return result;
        });
        // 专注回合步数预算控制（qa: 软 4 / 硬 8；coding: 软 16 / 硬 32；并行会话严格隔离）
        const offPreStep = ctx.on('agent/pre-step', async (input, next) => {
            if (enableBudgetGate) {
                const sessionId = extractPreStepSessionId(input);
                if (sessionId) {
                    const decision = budgetTracker.beforeStep(sessionId, defaultBudgetMode);
                    if (decision.action === 'reject') {
                        return { kind: 'reject' };
                    }
                    if (decision.action === 'warn') {
                        const downstream = typeof next === 'function' ? await next() : undefined;
                        if (downstream &&
                            typeof downstream === 'object' &&
                            downstream.kind === 'reject') {
                            return downstream;
                        }
                        const noticeMessage = {
                            id: crypto.randomUUID(),
                            role: 'user',
                            source: {
                                kind: 'dsh-evo-budget',
                                form: 'notice',
                                summary: '步数预算提醒',
                            },
                            content: [{ type: 'text', text: decision.message }],
                        };
                        if (downstream &&
                            typeof downstream === 'object' &&
                            downstream.kind === 'enter' &&
                            Array.isArray(downstream.messages)) {
                            const decObj = downstream;
                            const admitted = decObj.messages;
                            const snapshotIdx = admitted.findIndex((msg) => {
                                const src = msg && typeof msg === 'object' ? msg.source : undefined;
                                return src?.form === 'snapshot';
                            });
                            const at = snapshotIdx === -1 ? admitted.length : snapshotIdx;
                            return {
                                ...decObj,
                                messages: [...admitted.slice(0, at), noticeMessage, ...admitted.slice(at)],
                            };
                        }
                        return {
                            kind: 'enter',
                            messages: [noticeMessage],
                        };
                    }
                }
            }
            if (typeof next === 'function') {
                return next();
            }
            return undefined;
        });
        // 动态注册随身辅助大脑原生工具 `evo_helper_brain`
        let toolDisposer;
        let injectDisposer;
        const toolDef = buildHelperBrainToolDef(promptCoach, (execCtx) => {
            const sid = extractExecSessionId(execCtx);
            if (sid && sessionProjectMap.has(sid))
                return sessionProjectMap.get(sid);
            return extractProjectIdFromObjects(execCtx);
        });
        const syncToolRegistration = () => {
            const enabled = promptCoach.isEnabled();
            if (activeToolsSvc && enabled && !toolDisposer && typeof activeToolsSvc.register === 'function') {
                try {
                    const d = activeToolsSvc.register(toolDef);
                    toolDisposer = typeof d === 'function' ? d : () => { };
                }
                catch {
                    // 宿主若重复注册或拒绝时静默降级
                }
            }
            else if (!enabled && toolDisposer) {
                try {
                    toolDisposer();
                }
                catch {
                    // ignore
                }
                toolDisposer = undefined;
            }
        };
        const directTools = getService(ctx, 'tools');
        if (directTools) {
            activeToolsSvc = directTools;
            syncToolRegistration();
        }
        else if (typeof ctx.inject === 'function') {
            const d = ctx.inject(['tools'], (tctx) => {
                const svc = getService(tctx, 'tools');
                if (svc) {
                    activeToolsSvc = svc;
                    syncToolRegistration();
                }
                return () => {
                    if (toolDisposer) {
                        try {
                            toolDisposer();
                        }
                        catch {
                            // ignore
                        }
                        toolDisposer = undefined;
                    }
                    activeToolsSvc = undefined;
                };
            });
            if (typeof d === 'function')
                injectDisposer = d;
        }
        const unsubscribeCoach = PromptCoach.subscribe(evoRoot, () => {
            syncToolRegistration();
        });
        // 可选接入 DSH 系统提示词动态上下文：严格按 assembleCtx.session 解析作用域，未知时绝不注入任何项目记忆或施工单
        let disposePrompt;
        try {
            const promptSvc = getService(ctx, 'systemPrompt');
            const renderText = (assembleCtx) => {
                const sess = assembleCtx?.session;
                const sessionId = extractSessionId(sess);
                const scopedProjectId = extractProjectIdFromObjects(sess) ??
                    (sessionId ? sessionProjectMap.get(sessionId) : undefined);
                const summaries = skillLoop?.listSummaries(450) ?? [];
                const skillText = summaries
                    .map((s) => `- [${s.id}] ${s.name}: ${s.summary}`)
                    .join('\n');
                const base = notebook.renderCompactPromptContext({
                    projectId: scopedProjectId,
                    skillSummariesText: skillText,
                    maxTokens: 960,
                });
                const coachHint = promptCoach.isEnabled()
                    ? '[随身辅助大脑已上岗 · 规划/救场/验收闭环] 需求模糊→调 `evo_helper_brain(mode="clarify")`；多步复杂任务→先调 `mode="plan"` 出施工清单再按步干；报错卡壳→带 `errorContext` 调 `mode="review"`；完成复杂任务向用户交付前→带 `resultSummary` 调 `mode="verify"` 做交作业验收，未通过先修完再交付。'
                    : '';
                // 仅在已知 projectId 作用域时注入该项目施工单，杜绝跨项目串台！
                const activePlanText = promptCoach.isEnabled() && scopedProjectId
                    ? promptCoach.renderCompactActivePlan(180, scopedProjectId)
                    : '';
                return [base, coachHint, activePlanText].filter(Boolean).join('\n\n');
            };
            if (promptSvc && typeof promptSvc.context === 'function') {
                const d = promptSvc.context({
                    name: 'dsh-evo:memory-and-skills',
                    order: 900,
                    interpolate: false,
                    text: renderText,
                });
                if (typeof d === 'function')
                    disposePrompt = d;
            }
            else if (promptSvc && typeof promptSvc.section === 'function') {
                const d = promptSvc.section({
                    name: 'dsh-evo:memory-and-skills',
                    order: 900,
                    interpolate: false,
                    text: renderText,
                });
                if (typeof d === 'function')
                    disposePrompt = d;
            }
        }
        catch {
            // 宿主无 systemPrompt 服务或签名不匹配时优雅跳过
        }
        return () => {
            offSessionEvent();
            offPreExecute();
            offPostExecute();
            offPreStep();
            unsubscribeCoach();
            toolDisposer?.();
            injectDisposer?.();
            disposePrompt?.();
            if (typeof ctx.set === 'function')
                ctx.set('evoLiveBridge', undefined);
            else if (ctx.evoLiveBridge === bridgeController)
                delete ctx.evoLiveBridge;
        };
    });
}
export { EvoNotebookStore } from '../memory/notebook.js';
//# sourceMappingURL=live-bridge.js.map