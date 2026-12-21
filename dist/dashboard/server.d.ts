/**
 * L4 Evolution Lineage 可视化治理看板（零第三方依赖原生 node:http）
 * 仅绑定本地 127.0.0.1，支持查看内核封条、技能血缘、省 Token 统计、一键审批/驳回/回滚与手动巩固。
 */
import type { EvoDreamer } from '../dreamer/dreamer.js';
import type { FlashBooster } from '../flash-booster/booster.js';
import type { EvolutionGatekeeper } from '../gatekeeper/gatekeeper.js';
import type { ImmutableKernelLock } from '../kernel/lock.js';
import { MagpieTierBridge } from '../routing/magpie-bridge.js';
import type { SkillLoopManager } from '../skill-loop/manager.js';
import type { VaccineEngine } from '../vaccine/engine.js';
import type { DashboardOverview } from '../types.js';
export declare class EvolutionDashboardServer {
    private readonly evoRoot;
    private readonly kernelLock;
    private readonly skillManager;
    private readonly vaccine;
    private readonly flashBooster;
    private readonly gatekeeper;
    private readonly dreamer?;
    private readonly magpieBridge;
    private server?;
    constructor(evoRoot: string, opts: {
        kernelLock: ImmutableKernelLock;
        skillManager: SkillLoopManager;
        vaccine: VaccineEngine;
        flashBooster: FlashBooster;
        gatekeeper: EvolutionGatekeeper;
        dreamer?: EvoDreamer;
        magpieBridge?: MagpieTierBridge;
    });
    buildOverview(): DashboardOverview;
    private sendJson;
    start(port?: number): Promise<{
        url: string;
        port: number;
    }>;
    stop(): Promise<void>;
}
//# sourceMappingURL=server.d.ts.map