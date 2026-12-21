/**
 * Cordis 插件：L2 分层记忆（SQLite FTS5 情景检索 + 脱敏长期事实）
 */
import { type CordisLikeContext, type Disposer, type EvoRootConfig } from '../types.js';
export declare const name = "evo-memory-tiers";
export declare const inject: string[];
export interface MemoryPluginConfig extends EvoRootConfig {
    backend?: 'sqlite-fts5';
    autoRedact?: boolean;
}
export declare function apply(ctx: CordisLikeContext, config?: MemoryPluginConfig): Disposer;
export { EvoNotebookStore } from '../memory/notebook.js';
export { MemoryStore } from '../memory/store.js';
//# sourceMappingURL=memory.d.ts.map