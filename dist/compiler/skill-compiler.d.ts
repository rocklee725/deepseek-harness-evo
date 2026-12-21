/**
 * L3 Skill-to-Code 编译器
 * 将高频且步骤高度确定的 strict_steps SKILL.md 编译为可独立动态加载/卸载的 Cordis 插件包：
 *   - plugin.toml
 *   - index.ts
 *   - index.mjs（可被 Node import() 直接加载运行）
 *   - test.spec.ts
 */
import { ImmutableKernelGuard } from '../kernel/redact.js';
import type { SkillLoopManager } from '../skill-loop/manager.js';
import type { CompiledPluginArtifact } from '../types.js';
export declare class SkillCompiler {
    private readonly evoRoot;
    private readonly skillManager;
    private readonly guard;
    constructor(evoRoot: string, skillManager: SkillLoopManager, guard?: ImmutableKernelGuard);
    compileSkill(skillId: string, opts?: {
        force?: boolean;
        outputBaseDir?: string;
    }): CompiledPluginArtifact;
}
//# sourceMappingURL=skill-compiler.d.ts.map