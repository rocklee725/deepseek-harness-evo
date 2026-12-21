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
import { type CordisLikeContext, type Disposer, type EvoRootConfig, type LiveActivityStats } from '../types.js';
export declare const name = "evo-live-bridge";
export declare const inject: string[];
export declare function readLiveStats(evoRoot: string): LiveActivityStats;
export declare function apply(ctx: CordisLikeContext, config?: EvoRootConfig): Disposer;
export { EvoNotebookStore } from '../memory/notebook.js';
//# sourceMappingURL=live-bridge.d.ts.map