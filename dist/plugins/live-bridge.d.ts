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
import { type SessionBudgetMode } from '../flash-booster/booster.js';
import { type CordisLikeContext, type Disposer, type EvoRootConfig, type LiveActivityStats } from '../types.js';
export declare const name = "evo-live-bridge";
export declare const inject: string[];
export declare const TOOL_OUTPUT_MAX_BYTES = 16384;
export declare const SESSION_PRESET_TOOLS: Record<'qa' | 'readonly', string[]>;
export declare function readLiveStats(evoRoot: string): LiveActivityStats;
/**
 * 稳定计算项目作用域 ID：
 * - 优先使用显式 projectId / workspaceId
 * - 若只有目录路径 cwd，使用 `proj-<slug>-<sha256(normalizedCwd).slice(0,8)>`，杜绝同名目录撞车
 */
export declare function computeProjectId(input: {
    projectId?: string;
    workspaceId?: string;
    cwd?: string;
}): string | undefined;
export interface ToolsRestrictLike {
    list?(): Array<{
        name?: string;
    } | string>;
    restrict?(spec: {
        allow?: string[];
        deny?: string[];
    }): Disposer | void;
    register?(definition: Record<string, unknown>): Disposer | void;
}
/**
 * 计算会话预设允许的工具交集：
 * - 严格与当前已注册工具取交集（避免 `ctx.tools.restrict({ allow })` 因未知工具名抛异常）
 * - 永远排除 `run_code`
 */
export declare function resolvePresetAllowlist(desiredAllow: readonly string[], knownTools: readonly string[]): string[];
/**
 * 将预设应用到单个会话：
 * 1) 如果宿主 `tools.restrict` 可用，用交集后的 `allow` 收紧当前已知工具
 * 2) 同时把允许集合写入 `sessionAllowlists`，确保后续**动态新注册**的工具也会被 `tools/pre-execute` 拦截
 */
export declare function applySessionToolPreset(sessionId: string, toolsSvc: ToolsRestrictLike | undefined, desiredAllow: readonly string[], sessionAllowlists: Map<string, Set<string>>): {
    allow: string[];
    dispose?: Disposer;
};
export interface LiveBridgeConfig extends EvoRootConfig {
    defaultBudgetMode?: SessionBudgetMode;
    enableBudgetGate?: boolean;
    maxRepeatedSearches?: number;
}
export declare function apply(ctx: CordisLikeContext, config?: LiveBridgeConfig): Disposer;
export { EvoNotebookStore } from '../memory/notebook.js';
//# sourceMappingURL=live-bridge.d.ts.map