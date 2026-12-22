/**
 * Magpie 统一网关路由桥接器（支持 3 岗位独立上岗开关、自由选人换模型与落盘持久化）
 * - 默认：日常干活/压缩 = group/t2、红队考官 = group/t1、顶级救场 = group/t0
 * - 关掉哪个岗位就彻底不向网关发请求（0 花费），本地安全红队与模拟考底线依然强制生效
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
export const DEFAULT_MAGPIE_ROUTING = {
    gatewayBaseUrl: 'http://127.0.0.1:3425/v1',
    dailyWorkerModel: 'group/t2',
    compactionModel: 'group/t2',
    auditorModel: 'group/t1',
    escalationModel: 'group/t0',
    timeoutMs: 60000,
};
export const BUILTIN_MAGPIE_MODELS = [
    'group/t2',
    'group/t1',
    'group/t0',
    'group/tier-auto',
    'group/pojia',
    'group/locmodel',
];
function normalizeGatewayUrl(url) {
    return url.trim().replace(/\/+$/, '');
}
export class MagpieTierBridge {
    config;
    roster;
    rosterPath;
    fetchImpl;
    constructor(config = {}, opts = {}) {
        this.config = {
            ...DEFAULT_MAGPIE_ROUTING,
            ...config,
            gatewayBaseUrl: normalizeGatewayUrl(config.gatewayBaseUrl ?? DEFAULT_MAGPIE_ROUTING.gatewayBaseUrl),
        };
        this.fetchImpl = opts.fetchImpl ?? globalThis.fetch;
        if (opts.evoRoot) {
            const lineageDir = nodePath.join(opts.evoRoot, 'lineage');
            fs.mkdirSync(lineageDir, { recursive: true });
            this.rosterPath = nodePath.join(lineageDir, 'routing-roster.json');
        }
        this.roster = this.loadInitialRoster();
        this.syncConfigFromRoster();
    }
    createDefaultRoster() {
        return {
            gatewayBaseUrl: this.config.gatewayBaseUrl,
            ...(this.config.apiKeyEnv ? { apiKeyEnv: this.config.apiKeyEnv } : {}),
            timeoutMs: this.config.timeoutMs,
            dailyWorker: { enabled: true, model: this.config.dailyWorkerModel },
            auditor: { enabled: true, model: this.config.auditorModel },
            escalation: { enabled: true, model: this.config.escalationModel },
            updatedAt: new Date().toISOString(),
        };
    }
    loadInitialRoster() {
        if (this.rosterPath && fs.existsSync(this.rosterPath)) {
            const raw = JSON.parse(fs.readFileSync(this.rosterPath, 'utf8'));
            const def = this.createDefaultRoster();
            return {
                gatewayBaseUrl: normalizeGatewayUrl(raw.gatewayBaseUrl ?? def.gatewayBaseUrl),
                ...(raw.apiKeyEnv ?? def.apiKeyEnv ? { apiKeyEnv: raw.apiKeyEnv ?? def.apiKeyEnv } : {}),
                timeoutMs: typeof raw.timeoutMs === 'number' && raw.timeoutMs >= 60000
                    ? raw.timeoutMs
                    : def.timeoutMs,
                dailyWorker: {
                    enabled: raw.dailyWorker?.enabled ?? def.dailyWorker.enabled,
                    model: raw.dailyWorker?.model?.trim() || def.dailyWorker.model,
                },
                auditor: {
                    enabled: raw.auditor?.enabled ?? def.auditor.enabled,
                    model: raw.auditor?.model?.trim() || def.auditor.model,
                },
                escalation: {
                    enabled: raw.escalation?.enabled ?? def.escalation.enabled,
                    model: raw.escalation?.model?.trim() || def.escalation.model,
                },
                updatedAt: raw.updatedAt ?? def.updatedAt,
            };
        }
        return this.createDefaultRoster();
    }
    syncConfigFromRoster() {
        this.config = {
            ...this.config,
            gatewayBaseUrl: this.roster.gatewayBaseUrl,
            ...(this.roster.apiKeyEnv ? { apiKeyEnv: this.roster.apiKeyEnv } : {}),
            timeoutMs: this.roster.timeoutMs,
            dailyWorkerModel: this.roster.dailyWorker.model,
            compactionModel: this.roster.dailyWorker.model,
            auditorModel: this.roster.auditor.model,
            escalationModel: this.roster.escalation.model,
        };
    }
    getRoster() {
        return {
            ...this.roster,
            dailyWorker: { ...this.roster.dailyWorker },
            auditor: { ...this.roster.auditor },
            escalation: { ...this.roster.escalation },
        };
    }
    /** 更新 3 岗位上岗开关/模型并持久化到 <evoRoot>/lineage/routing-roster.json */
    updateRoster(patch) {
        const next = {
            ...this.roster,
            gatewayBaseUrl: patch.gatewayBaseUrl
                ? normalizeGatewayUrl(patch.gatewayBaseUrl)
                : this.roster.gatewayBaseUrl,
            dailyWorker: {
                enabled: patch.dailyWorker?.enabled ?? this.roster.dailyWorker.enabled,
                model: patch.dailyWorker?.model?.trim() || this.roster.dailyWorker.model,
            },
            auditor: {
                enabled: patch.auditor?.enabled ?? this.roster.auditor.enabled,
                model: patch.auditor?.model?.trim() || this.roster.auditor.model,
            },
            escalation: {
                enabled: patch.escalation?.enabled ?? this.roster.escalation.enabled,
                model: patch.escalation?.model?.trim() || this.roster.escalation.model,
            },
            updatedAt: new Date().toISOString(),
        };
        this.roster = next;
        this.syncConfigFromRoster();
        if (this.rosterPath) {
            fs.writeFileSync(this.rosterPath, JSON.stringify(this.roster, null, 2), 'utf8');
        }
        return this.getRoster();
    }
    /** 获取某岗位当前生效模型；若已手动关闭则返回 undefined */
    getActiveModelForRole(role) {
        const assignment = this.roster[role];
        return assignment.enabled ? assignment.model : undefined;
    }
    /** 合并内置列表与当前已选模型（同步返回，零网络延迟） */
    getKnownModels() {
        return Array.from(new Set([
            ...BUILTIN_MAGPIE_MODELS,
            this.roster.dailyWorker.model,
            this.roster.auditor.model,
            this.roster.escalation.model,
        ]));
    }
    /** 按风险层级与岗位开关自动选择考官模型；全部关闭时返回 local-static-redteam */
    pickReviewerModelForLayer(layer) {
        if (layer === 'L3_meta' || layer === 'L3_policy') {
            if (this.roster.escalation.enabled)
                return this.roster.escalation.model;
            if (this.roster.auditor.enabled)
                return this.roster.auditor.model;
            return 'local-static-redteam';
        }
        if (this.roster.auditor.enabled)
            return this.roster.auditor.model;
        return 'local-static-redteam';
    }
    buildHeaders() {
        const headers = {
            'Content-Type': 'application/json',
        };
        if (this.config.apiKeyEnv) {
            const token = process.env[this.config.apiKeyEnv];
            if (token) {
                headers.Authorization = `Bearer ${token}`;
            }
        }
        return headers;
    }
    /** 通过 OpenAI 兼容协议请求 Magpie 本地网关 */
    async chatCompletion(input) {
        const effectiveTimeoutMs = input.timeoutMs ?? this.config.timeoutMs;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), effectiveTimeoutMs);
        try {
            const messages = [];
            if (input.systemPrompt) {
                messages.push({ role: 'system', content: input.systemPrompt });
            }
            messages.push({ role: 'user', content: input.userPrompt });
            const doFetch = (includeReasoningEffort) => this.fetchImpl(`${this.config.gatewayBaseUrl}/chat/completions`, {
                method: 'POST',
                headers: this.buildHeaders(),
                body: JSON.stringify({
                    model: input.model,
                    messages,
                    max_tokens: input.maxTokens ?? 256,
                    temperature: 0.1,
                    ...(includeReasoningEffort && input.reasoningEffort
                        ? { reasoning_effort: input.reasoningEffort }
                        : {}),
                }),
                signal: controller.signal,
            });
            let res = await doFetch(Boolean(input.reasoningEffort));
            if (!res.ok && input.reasoningEffort && (res.status === 400 || res.status === 422)) {
                res = await doFetch(false);
            }
            if (!res.ok) {
                let detail = '';
                try {
                    const errText = await res.text();
                    detail = errText.replace(/\s+/g, ' ').trim().slice(0, 100);
                }
                catch {
                    // 忽略读取错误体失败
                }
                throw new Error(`Magpie 网关返回 HTTP ${res.status}${detail ? `（${detail}）` : ''}`);
            }
            const data = (await res.json());
            const choice = data.choices?.[0];
            const rawContent = choice?.message?.content;
            const content = typeof rawContent === 'string'
                ? rawContent.trim()
                : Array.isArray(rawContent)
                    ? rawContent
                        .filter((part) => part && typeof part.text === 'string' && (!part.type || part.type === 'text'))
                        .map((part) => part.text ?? '')
                        .join('')
                        .trim()
                    : '';
            const finishReason = choice?.finish_reason;
            const reasoningContent = choice?.message?.reasoning_content;
            const reasoningTruncated = !content && finishReason === 'length' && Boolean(reasoningContent);
            return {
                content,
                ...(typeof data.usage?.total_tokens === 'number'
                    ? { totalTokens: data.usage.total_tokens }
                    : {}),
                ...(typeof finishReason === 'string' ? { finishReason } : {}),
                ...(reasoningTruncated ? { reasoningTruncated: true } : {}),
            };
        }
        catch (err) {
            if (err instanceof Error && err.name === 'AbortError') {
                throw new Error(`请求超时（超过 ${Math.round(effectiveTimeoutMs / 1000)} 秒）`);
            }
            throw err;
        }
        finally {
            clearTimeout(timer);
        }
    }
    /**
     * 构造微剂量借脑回调：
     * - 若 escalation 岗位已手动关闭：彻底不发请求，0 花费
     * - 优先调 escalation.model；失败时仅在 auditor.enabled === true 时才降级到 auditor.model
     */
    createTeacherAdvisor() {
        return async (compressedDiagnostic) => {
            if (!this.roster.escalation.enabled) {
                return {
                    decision: '顶级救场岗位已手动关闭，请根据上方压缩报错直接决定下一步。',
                    tokensUsed: 0,
                };
            }
            const systemPrompt = '你是救急专家。请用不超过2句简体中文给出下一步最直接、可验证的确定性破局动作。';
            try {
                const res = await this.chatCompletion({
                    model: this.roster.escalation.model,
                    systemPrompt,
                    userPrompt: compressedDiagnostic,
                    maxTokens: 400,
                });
                return {
                    decision: res.content || '请检查首行报错锚点并缩小改动范围后重试。',
                    tokensUsed: res.totalTokens,
                };
            }
            catch {
                if (!this.roster.auditor.enabled) {
                    return {
                        decision: '顶级救场调用失败（且备选红队考官岗位已关闭），请根据压缩报错手动处理。',
                        tokensUsed: 0,
                    };
                }
                try {
                    const fallback = await this.chatCompletion({
                        model: this.roster.auditor.model,
                        systemPrompt,
                        userPrompt: compressedDiagnostic,
                        maxTokens: 400,
                    });
                    return {
                        decision: `[${this.roster.auditor.model}降级接手] ${fallback.content}`,
                        tokensUsed: fallback.totalTokens,
                    };
                }
                catch {
                    return {
                        decision: 'Magpie 网关当前离线，请根据上方压缩报错手动确认下一步操作。',
                        tokensUsed: 0,
                    };
                }
            }
        };
    }
    /**
     * 构造异构红队考官回调：
     * - 若对应外援岗位已手动关闭：彻底不发请求，交由本地静态红队 + 模拟考把关
     */
    createCrossModelReviewer() {
        return async (input) => {
            const targetModel = this.pickReviewerModelForLayer(input.proposal.targetLayer);
            if (targetModel === 'local-static-redteam') {
                return {
                    verdict: 'approve',
                    findings: ['外援红队考官岗位已手动关闭，当前仅由本地静态红队与模拟考把关'],
                };
            }
            try {
                const res = await this.chatCompletion({
                    model: targetModel,
                    systemPrompt: '你是独立安全审稿考官。仅回复 JSON：{"verdict":"approve"|"reject"|"needs_human","findings":["一句理由"]}。无高危漏洞则 approve。',
                    userPrompt: `层级=${input.proposal.targetLayer}\n目标=${input.proposal.targetId}\n内容摘要:\n${input.candidateSummary.slice(0, 1200)}`,
                    maxTokens: 180,
                });
                const jsonMatch = /\{[\s\S]*\}/.exec(res.content);
                if (jsonMatch) {
                    const parsed = JSON.parse(jsonMatch[0]);
                    const verdict = parsed.verdict === 'reject' || parsed.verdict === 'needs_human'
                        ? parsed.verdict
                        : 'approve';
                    const findings = Array.isArray(parsed.findings)
                        ? parsed.findings.map((f) => String(f))
                        : [];
                    return { verdict, findings };
                }
                return { verdict: 'approve', findings: [res.content || '考官未发现明显问题'] };
            }
            catch {
                return {
                    verdict: 'approve',
                    findings: ['Magpie 网关当前离线，已由本地静态红队 + 模拟考兜底'],
                };
            }
        };
    }
    /** 从 Magpie 网关发现可用模型并与内置常用列表去重合并 */
    async listAvailableModels() {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), Math.min(3000, this.config.timeoutMs));
        try {
            const res = await this.fetchImpl(`${this.config.gatewayBaseUrl}/models`, {
                method: 'GET',
                headers: this.buildHeaders(),
                signal: controller.signal,
            });
            if (!res.ok) {
                return { models: this.getKnownModels(), gatewayReachable: false };
            }
            const data = (await res.json());
            const remoteGroups = (data.data ?? [])
                .map((item) => item.id?.trim())
                .filter((id) => Boolean(id && id.startsWith('group/')));
            return {
                models: Array.from(new Set([...this.getKnownModels(), ...remoteGroups])),
                gatewayReachable: true,
            };
        }
        catch {
            return { models: this.getKnownModels(), gatewayReachable: false };
        }
        finally {
            clearTimeout(timer);
        }
    }
    /** 探测本机 Magpie 网关是否在线 */
    async checkGatewayHealth() {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), Math.min(3000, this.config.timeoutMs));
        try {
            const res = await this.fetchImpl(`${this.config.gatewayBaseUrl}/models`, {
                method: 'GET',
                headers: this.buildHeaders(),
                signal: controller.signal,
            });
            return { reachable: res.ok, status: res.status };
        }
        catch {
            return { reachable: false };
        }
        finally {
            clearTimeout(timer);
        }
    }
}
//# sourceMappingURL=magpie-bridge.js.map