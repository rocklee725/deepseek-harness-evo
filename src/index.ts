/**
 * dsh-evo-bundle 统一导出入口与组合运行时工厂（P1 + P2 + P3 + P4）
 */

export * from './types.js';
export { ImmutableKernelGuard, KernelViolationError, SecretRedactor } from './kernel/redact.js';
export { ImmutableKernelLock, KernelTamperError } from './kernel/lock.js';
export { TrajectoryStore } from './trajectory/store.js';
export { SkillLoopManager } from './skill-loop/manager.js';
export { EvoNotebookStore, PROJECT_MEMORY_CHAR_LIMIT, USER_MEMORY_CHAR_LIMIT, slugifyProjectId } from './memory/notebook.js';
export { MemoryStore, UserModelStore } from './memory/store.js';
export { DEFAULT_FLASH_BOOSTER_CONFIG, FlashBooster, SearchLoopBreaker, TurnBudgetTracker } from './flash-booster/booster.js';
export { applySessionToolPreset, computeProjectId, resolvePresetAllowlist, readLiveStats } from './plugins/live-bridge.js';
export { DEFAULT_SIGNAL_WEIGHTS, TelemetryCollector } from './telemetry/collector.js';
export { VaccineEngine } from './vaccine/engine.js';
export { SkillCompiler } from './compiler/skill-compiler.js';
export { CrossModelAuditor, HomogeneousAuditError, normalizeModelId } from './gatekeeper/auditor.js';
export { EvolutionGatekeeper } from './gatekeeper/gatekeeper.js';
export { EvoDreamer } from './dreamer/dreamer.js';
export { DEFAULT_META_CONFIG, MetaOptimizer } from './meta/optimizer.js';
export {
  BUILTIN_MAGPIE_MODELS,
  DEFAULT_MAGPIE_ROUTING,
  MagpieTierBridge,
} from './routing/magpie-bridge.js';
export { PromptCoach } from './prompt-coach/coach.js';
export { EvolutionDashboardServer } from './dashboard/server.js';

export * as kernelPlugin from './plugins/kernel.js';
export * as trajectoryPlugin from './plugins/trajectory.js';
export * as skillLoopPlugin from './plugins/skill-loop.js';
export * as memoryPlugin from './plugins/memory.js';
export * as userModelPlugin from './plugins/user-model.js';
export * as flashBoosterPlugin from './plugins/flash-booster.js';
export * as telemetryPlugin from './plugins/telemetry.js';
export * as vaccinePlugin from './plugins/vaccine.js';
export * as compilerPlugin from './plugins/compiler.js';
export * as gatekeeperPlugin from './plugins/gatekeeper.js';
export * as dreamerPlugin from './plugins/dreamer.js';
export * as metaOptimizerPlugin from './plugins/meta-optimizer.js';
export * as dashboardPlugin from './plugins/dashboard.js';
export * as liveBridgePlugin from './plugins/live-bridge.js';

import { ImmutableKernelGuard, SecretRedactor } from './kernel/redact.js';
import { ImmutableKernelLock } from './kernel/lock.js';
import { TrajectoryStore } from './trajectory/store.js';
import { SkillLoopManager } from './skill-loop/manager.js';
import { EvoNotebookStore } from './memory/notebook.js';
import { MemoryStore, UserModelStore } from './memory/store.js';
import { FlashBooster } from './flash-booster/booster.js';
import { TelemetryCollector } from './telemetry/collector.js';
import { VaccineEngine } from './vaccine/engine.js';
import { SkillCompiler } from './compiler/skill-compiler.js';
import { CrossModelAuditor } from './gatekeeper/auditor.js';
import { EvolutionGatekeeper } from './gatekeeper/gatekeeper.js';
import { EvoDreamer } from './dreamer/dreamer.js';
import { MetaOptimizer } from './meta/optimizer.js';
import { MagpieTierBridge } from './routing/magpie-bridge.js';
import { PromptCoach } from './prompt-coach/coach.js';
import { EvolutionDashboardServer } from './dashboard/server.js';
import {
  resolveEvoRoot,
  type CordisLikeContext,
  type Disposer,
  type FlashBoosterConfig,
  type MagpieTierRoutingConfig,
} from './types.js';

/**
 * 根 Cordis 插件入口：满足 DSH `dsh-client-modules` 规则，
 * 让浏览器半侧 `./client`（client.js）能够可靠挂载到模块名等于包名的行上。
 */
export const name = 'dsh-evo-bundle';
export const inject: string[] = [];

export function apply(ctx: CordisLikeContext): Disposer {
  return ctx.effect(() => {
    return () => {};
  });
}

export interface EvoRuntime {
  evoRoot: string;
  redactor: SecretRedactor;
  guard: ImmutableKernelGuard;
  kernelLock: ImmutableKernelLock;
  trajectory: TrajectoryStore;
  skills: SkillLoopManager;
  memory: MemoryStore;
  notebook: EvoNotebookStore;
  userModel: UserModelStore;
  flashBooster: FlashBooster;
  telemetry: TelemetryCollector;
  vaccine: VaccineEngine;
  compiler: SkillCompiler;
  auditor: CrossModelAuditor;
  gatekeeper: EvolutionGatekeeper;
  dreamer: EvoDreamer;
  metaOptimizer: MetaOptimizer;
  magpieBridge: MagpieTierBridge;
  promptCoach: PromptCoach;
  dashboard: EvolutionDashboardServer;
  close(): void;
}

/** 一键创建完整 P1–P4 运行时实例（默认对接本机 Magpie t2/t1/t0 路由组与 2 档顺手托管） */
export function createEvoRuntime(
  evoRoot?: string,
  flashConfig: Partial<FlashBoosterConfig> = {},
  magpieConfig: Partial<MagpieTierRoutingConfig> = {}
): EvoRuntime {
  const root = resolveEvoRoot(evoRoot);
  const redactor = new SecretRedactor();
  const guard = new ImmutableKernelGuard();
  const kernelLock = new ImmutableKernelLock(root);
  kernelLock.initializeLock();
  const trajectory = new TrajectoryStore(root, redactor);
  const skills = new SkillLoopManager(root, trajectory, redactor);
  const memory = new MemoryStore(root, redactor);
  const notebook = new EvoNotebookStore(root, redactor);
  const userModel = new UserModelStore(root, redactor);
  const flashBooster = new FlashBooster(root, flashConfig);
  const telemetry = new TelemetryCollector(root, {
    redactor,
    trajectoryStore: trajectory,
    userModelStore: userModel,
  });
  const vaccine = new VaccineEngine(root, {
    trajectoryStore: trajectory,
    redactor,
  });
  const compiler = new SkillCompiler(root, skills, guard);
  const auditor = new CrossModelAuditor();
  const gatekeeper = new EvolutionGatekeeper(root, {
    kernelLock,
    skillManager: skills,
    guard,
    auditor,
  });
  const dreamer = new EvoDreamer(root, {
    skillManager: skills,
    telemetry,
    flashBooster,
    gatekeeper,
  });
  const metaOptimizer = new MetaOptimizer(root, {
    skillManager: skills,
    vaccine,
    flashBooster,
    gatekeeper,
  });
  const magpieBridge = new MagpieTierBridge(magpieConfig, { evoRoot: root });
  const promptCoach = new PromptCoach(root, {
    magpieBridge,
    notebook,
    redactor,
  });
  const dashboard = new EvolutionDashboardServer(root, {
    kernelLock,
    skillManager: skills,
    vaccine,
    flashBooster,
    gatekeeper,
    dreamer,
    magpieBridge,
    notebook,
    promptCoach,
  });

  return {
    evoRoot: root,
    redactor,
    guard,
    kernelLock,
    trajectory,
    skills,
    memory,
    notebook,
    userModel,
    flashBooster,
    telemetry,
    vaccine,
    compiler,
    auditor,
    gatekeeper,
    dreamer,
    metaOptimizer,
    magpieBridge,
    promptCoach,
    dashboard,
    close() {
      trajectory.close();
      memory.close();
      telemetry.close();
    },
  };
}
