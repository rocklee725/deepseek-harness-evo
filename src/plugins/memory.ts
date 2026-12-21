/**
 * Cordis 插件：L2 分层记忆（SQLite FTS5 情景检索 + 脱敏长期事实）
 */

import { EvoNotebookStore } from '../memory/notebook.js';
import { MemoryStore } from '../memory/store.js';
import { resolveEvoRoot, type CordisLikeContext, type Disposer, type EvoRootConfig } from '../types.js';
import type { EvoKernelService } from './kernel.js';

export const name = 'evo-memory-tiers';
export const inject = ['evoKernel'];

export interface MemoryPluginConfig extends EvoRootConfig {
  backend?: 'sqlite-fts5';
  autoRedact?: boolean;
}

export function apply(ctx: CordisLikeContext, config: MemoryPluginConfig = {}): Disposer {
  const kernel = (typeof ctx.get === 'function' ? ctx.get('evoKernel') : ctx.evoKernel) as
    | EvoKernelService
    | undefined;
  const evoRoot = resolveEvoRoot(config.evoRoot ?? kernel?.evoRoot);
  const store = new MemoryStore(evoRoot, kernel?.redactor);
  const notebook = new EvoNotebookStore(evoRoot, kernel?.redactor);

  return ctx.effect(() => {
    if (typeof ctx.provide === 'function') {
      ctx.provide('evoMemory', store);
      ctx.provide('evoNotebook', notebook);
    }
    if (typeof ctx.set === 'function') {
      ctx.set('evoMemory', store);
      ctx.set('evoNotebook', notebook);
    } else {
      ctx.evoMemory = store;
      ctx.evoNotebook = notebook;
    }

    return () => {
      store.close();
      if (typeof ctx.set === 'function') {
        ctx.set('evoMemory', undefined);
        ctx.set('evoNotebook', undefined);
      } else {
        if (ctx.evoMemory === store) delete ctx.evoMemory;
        if (ctx.evoNotebook === notebook) delete ctx.evoNotebook;
      }
    };
  });
}

export { EvoNotebookStore } from '../memory/notebook.js';
export { MemoryStore } from '../memory/store.js';
