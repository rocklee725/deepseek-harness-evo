/**
 * Cordis 插件：DSH 真实对话事件桥接器（evo-live-bridge）
 * - 使用官方真实签名监听：
 *   - `session/event (session, event)`
 *   - `tools/post-execute (exec, result, next)`（纯旁路观察，永远透传 next()）
 *   - `agent/pre-step ({ agent, messages }, next)`（纯透传）
 *   - 可选 `systemPrompt.context({ name, order, interpolate: false, text })`（无则回退 .section()）
 * - 持久化真实对话统计到 `<evoRoot>/lineage/live-stats.json`
 * - 零额外 LLM 成本：自动沉淀用户偏好到 USER.md、聚类报错信号、3 次相似工具链自动沉淀 SKILL.md
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { EvoNotebookStore } from '../memory/notebook.js';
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
const PREFERENCE_TRIGGER_RE = /(记住以后|以后都|下次别|不要再|别再|始终用|默认用|请记住)/;
const DEFAULT_STATS = {
    liveTurns: 0,
    liveToolCalls: 0,
    liveErrors: 0,
    liveOutputLinesTrimmed: 0,
    autoDistilledSkills: 0,
};
export function readLiveStats(evoRoot) {
    const statsPath = nodePath.join(evoRoot, 'lineage', 'live-stats.json');
    if (!fs.existsSync(statsPath)) {
        return { ...DEFAULT_STATS };
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(statsPath, 'utf8'));
        return {
            liveTurns: typeof parsed.liveTurns === 'number' ? parsed.liveTurns : 0,
            liveToolCalls: typeof parsed.liveToolCalls === 'number' ? parsed.liveToolCalls : 0,
            liveErrors: typeof parsed.liveErrors === 'number' ? parsed.liveErrors : 0,
            liveOutputLinesTrimmed: typeof parsed.liveOutputLinesTrimmed === 'number' ? parsed.liveOutputLinesTrimmed : 0,
            autoDistilledSkills: typeof parsed.autoDistilledSkills === 'number' ? parsed.autoDistilledSkills : 0,
            ...(typeof parsed.lastActiveAt === 'string' ? { lastActiveAt: parsed.lastActiveAt } : {}),
        };
    }
    catch {
        return { ...DEFAULT_STATS };
    }
}
function writeLiveStats(evoRoot, stats) {
    const lineageDir = nodePath.join(evoRoot, 'lineage');
    fs.mkdirSync(lineageDir, { recursive: true });
    const statsPath = nodePath.join(lineageDir, 'live-stats.json');
    fs.writeFileSync(statsPath, JSON.stringify(stats, null, 2), 'utf8');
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
        if (typeof s.id === 'string' && s.id)
            return s.id;
        if (typeof s.sessionId === 'string' && s.sessionId)
            return s.sessionId;
    }
    if (event && typeof event === 'object') {
        const e = event;
        if (typeof e.sessionId === 'string' && e.sessionId)
            return e.sessionId;
    }
    return 'default-session';
}
function extractProjectId(session, event) {
    for (const obj of [session, event]) {
        if (!obj || typeof obj !== 'object')
            continue;
        const rec = obj;
        if (typeof rec.projectId === 'string' && rec.projectId.trim())
            return rec.projectId.trim();
        if (typeof rec.workspace === 'string' && rec.workspace.trim()) {
            return nodePath.basename(rec.workspace.trim());
        }
        if (typeof rec.cwd === 'string' && rec.cwd.trim()) {
            return nodePath.basename(rec.cwd.trim());
        }
        const data = rec.data;
        if (data && typeof data === 'object') {
            const d = data;
            if (typeof d.projectId === 'string' && d.projectId.trim())
                return d.projectId.trim();
            if (typeof d.cwd === 'string' && d.cwd.trim())
                return nodePath.basename(d.cwd.trim());
        }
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
export function apply(ctx, config = {}) {
    const kernel = getService(ctx, 'evoKernel');
    const trajectory = getService(ctx, 'evoTrajectory');
    const skillLoop = getService(ctx, 'evoSkillLoop');
    const memory = getService(ctx, 'evoMemory');
    const telemetry = getService(ctx, 'evoTelemetry');
    const flashBooster = getService(ctx, 'evoFlashBooster');
    const existingNotebook = getService(ctx, 'evoNotebook');
    const evoRoot = resolveEvoRoot(config.evoRoot ?? kernel?.evoRoot);
    const notebook = existingNotebook ?? new EvoNotebookStore(evoRoot, kernel?.redactor);
    const stats = readLiveStats(evoRoot);
    const maxLines = flashBooster?.config.toolOutputMaxLines ?? 60;
    let activeProjectId;
    const turnToolBuffers = new Map();
    const completedCandidates = [];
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
    return ctx.effect(() => {
        const offSessionEvent = ctx.on('session/event', (sessionOrPayload, maybeEvent) => {
            try {
                const isTwoArg = maybeEvent !== undefined;
                const session = isTwoArg ? sessionOrPayload : undefined;
                const eventObj = (isTwoArg ? maybeEvent : sessionOrPayload);
                if (!eventObj || typeof eventObj !== 'object')
                    return;
                const sessionId = extractSessionId(session, eventObj);
                const proj = extractProjectId(session, eventObj);
                if (proj)
                    activeProjectId = proj;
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
                    // 仅处理真实用户发言（若无 source 字段也兼容单参数/测试数据）
                    if (sourceKind && sourceKind !== 'user')
                        return;
                    const text = extractTextFromContent(data.content ?? data.text ?? data.message).trim();
                    if (!text)
                        return;
                    const buf = getTurnBuffer(sessionId);
                    buf.taskTitle = text.slice(0, 36);
                    memory?.indexEpisode(sessionId, text, activeProjectId);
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
                    if (buf && !buf.hadError && buf.toolSequence.length >= 2 && skillLoop) {
                        const signature = buf.toolSequence
                            .map((s) => s.toolName.trim().toLowerCase())
                            .join(' -> ');
                        completedCandidates.push({
                            sessionId: `${sessionId}-t${stats.liveTurns}`,
                            taskTitle: buf.taskTitle || `自动沉淀工作流`,
                            toolSequence: buf.toolSequence,
                            success: true,
                            tags: ['live-bridge'],
                        });
                        // 只保留最近 60 条候选避免内存增长
                        if (completedCandidates.length > 60) {
                            completedCandidates.splice(0, completedCandidates.length - 60);
                        }
                        if (!distilledSignatures.has(signature)) {
                            const matching = completedCandidates.filter((c) => c.toolSequence.map((s) => s.toolName.trim().toLowerCase()).join(' -> ') ===
                                signature);
                            if (matching.length >= 3) {
                                const created = skillLoop.distillFromTrajectories(matching, 3);
                                if (created.length > 0) {
                                    distilledSignatures.add(signature);
                                    stats.autoDistilledSkills += created.length;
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
        const offPostExecute = ctx.on('tools/post-execute', async (exec, result, next) => {
            try {
                const execObj = (exec && typeof exec === 'object' ? exec : {});
                const resObj = (result && typeof result === 'object' ? result : {});
                const sessionId = extractExecSessionId(execObj);
                const toolName = typeof execObj.name === 'string'
                    ? execObj.name
                    : typeof execObj.toolName === 'string'
                        ? execObj.toolName
                        : 'unknown_tool';
                const isError = Boolean(resObj.isError);
                stats.liveToolCalls += 1;
                const outputText = extractTextFromContent(resObj.content) ||
                    extractTextFromContent(resObj.value) ||
                    (isError ? extractToolErrorMessage(resObj) : '');
                const lineCount = outputText ? outputText.split(/\r?\n/).length : 0;
                if (lineCount > maxLines) {
                    stats.liveOutputLinesTrimmed += lineCount - maxLines;
                }
                trajectory?.append({
                    sessionId,
                    kind: 'tool/after',
                    payload: {
                        toolName,
                        isError,
                        lineCount,
                        preview: outputText.slice(0, 400),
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
                persistStats();
            }
            catch {
                // 旁路观测异常吞掉，确保永远调用并透传 next()
            }
            if (typeof next === 'function') {
                const downstream = await next();
                return downstream;
            }
            return result;
        });
        const offPreStep = ctx.on('agent/pre-step', async (_input, next) => {
            if (typeof next === 'function') {
                return next();
            }
            return undefined;
        });
        // 可选接入 DSH 系统提示词动态上下文（缓存安全、interpolate: false）
        let disposePrompt;
        try {
            const promptSvc = getService(ctx, 'systemPrompt');
            const renderText = () => {
                const summaries = skillLoop?.listSummaries(450) ?? [];
                const skillText = summaries
                    .map((s) => `- [${s.id}] ${s.name}: ${s.summary}`)
                    .join('\n');
                return notebook.renderCompactPromptContext({
                    projectId: activeProjectId,
                    skillSummariesText: skillText,
                    maxTokens: 1200,
                });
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
            offPostExecute();
            offPreStep();
            disposePrompt?.();
        };
    });
}
export { EvoNotebookStore } from '../memory/notebook.js';
//# sourceMappingURL=live-bridge.js.map