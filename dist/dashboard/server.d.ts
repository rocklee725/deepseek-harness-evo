/**
 * L4 Evolution Lineage 可视化治理看板（零第三方依赖原生 node:http）
 * - 仅绑定本地 127.0.0.1，完整支持 CORS 供 DSH 桌面端左侧栏「进化中心」直连调用
 * - 端口已被占用（EADDRINUSE）时温和复用已运行实例，避免插件启用失败
 * - UI 采用 DSH 桌面端同款哑光深炭黑设计体系（12列 Bento + 滑动开关 + 纯下拉选人 + 三标签页）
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