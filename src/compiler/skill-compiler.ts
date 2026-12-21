/**
 * L3 Skill-to-Code 编译器
 * 将高频且步骤高度确定的 strict_steps SKILL.md 编译为可独立动态加载/卸载的 Cordis 插件包：
 *   - plugin.toml
 *   - index.ts
 *   - index.mjs（可被 Node import() 直接加载运行）
 *   - test.spec.ts
 */

import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { ImmutableKernelGuard } from '../kernel/redact.js';
import type { SkillLoopManager } from '../skill-loop/manager.js';
import type { CompiledPluginArtifact, SkillDocument } from '../types.js';

interface ParsedStep {
  order: number;
  toolName: string;
  actionSummary: string;
}

function parseStrictSteps(body: string): ParsedStep[] {
  const steps: ParsedStep[] = [];
  const linePattern = /^\s*(\d+)\.\s*调用\s*`([^`]+)`\s*[：:]\s*(.+)\s*$/;
  for (const line of body.split(/\r?\n/)) {
    const m = linePattern.exec(line);
    if (m) {
      steps.push({
        order: Number.parseInt(m[1] ?? '0', 10),
        toolName: (m[2] ?? '').trim(),
        actionSummary: (m[3] ?? '').trim(),
      });
    }
  }
  return steps;
}

function sanitizePluginId(skillId: string): string {
  const cleaned = skillId
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `compiled-${cleaned || 'skill'}`;
}

export class SkillCompiler {
  private readonly evoRoot: string;
  private readonly skillManager: SkillLoopManager;
  private readonly guard: ImmutableKernelGuard;

  constructor(
    evoRoot: string,
    skillManager: SkillLoopManager,
    guard: ImmutableKernelGuard = new ImmutableKernelGuard()
  ) {
    this.evoRoot = evoRoot;
    this.skillManager = skillManager;
    this.guard = guard;
  }

  compileSkill(
    skillId: string,
    opts: { force?: boolean; outputBaseDir?: string } = {}
  ): CompiledPluginArtifact {
    const skill = this.skillManager.listAllActive().find((s) => s.id === skillId);
    if (!skill) {
      throw new Error(`未找到可编译的 active 技能: ${skillId}`);
    }
    if (skill.sopMode !== 'strict_steps' && !opts.force) {
      throw new Error(`技能 ${skillId} 不是 strict_steps 模式，暂不允许自动编译`);
    }
    if (!skill.compileCandidate && skill.hitCount < 5 && !opts.force) {
      throw new Error(`技能 ${skillId} 尚未达到编译门槛（hitCount >= 5 或 compileCandidate = true）`);
    }

    const steps = parseStrictSteps(skill.body);
    if (steps.length === 0) {
      throw new Error(`技能 ${skillId} 正文中未解析出标准 strict_steps 步骤列表`);
    }

    const pluginId = sanitizePluginId(skill.id);
    const baseDir = opts.outputBaseDir
      ? nodePath.resolve(opts.outputBaseDir)
      : nodePath.join(this.evoRoot, 'plugins', 'compiled');
    const outputDir = nodePath.join(baseDir, pluginId);

    // 强制 L0 安全校验：禁止任何编译输出触碰 <evoRoot>/kernel/
    this.guard.assertMutableTarget(outputDir, this.evoRoot);

    fs.mkdirSync(outputDir, { recursive: true });

    const manifestPath = nodePath.join(outputDir, 'plugin.toml');
    const sourceTsPath = nodePath.join(outputDir, 'index.ts');
    const entryMjsPath = nodePath.join(outputDir, 'index.mjs');
    const testSpecPath = nodePath.join(outputDir, 'test.spec.ts');

    const manifest = [
      '[plugin]',
      `id = "${pluginId}"`,
      `name = "Compiled SOP: ${skill.name.replace(/"/g, '\\"')}"`,
      `version = "${skill.version}"`,
      'layer = "L2"',
      'origin = "compiled"',
      'reversible = true',
      `source_skill = "${skill.id}"`,
      '',
      '[runtime]',
      'entry_ts = "./index.ts"',
      'entry_js = "./index.mjs"',
      'cordis_api = "^4.0"',
      '',
      '[permissions]',
      'network = false',
      'shell_exec = false',
      'kernel_write = false',
      '',
      '[lifecycle]',
      'on_disable = "dispose_all_effects"',
      'hot_reload = true',
      '',
    ].join('\n');

    const stepsLiteral = JSON.stringify(steps, null, 2);

    const sourceTs = `/**
 * 自动由 SkillCompiler 从技能 "${skill.id}" 编译生成（请勿手改）
 */
export const name = ${JSON.stringify(pluginId)};
export const inject: string[] = [];

export interface CompiledStep {
  order: number;
  toolName: string;
  actionSummary: string;
}

export const COMPILED_STEPS: CompiledStep[] = ${stepsLiteral};

export async function executeDeterministic(
  input: Record<string, unknown>,
  runner: (toolName: string, payload: Record<string, unknown>) => Promise<unknown> | unknown
): Promise<{ ok: true; pluginId: string; results: Array<{ order: number; toolName: string; output: unknown }> }> {
  const results: Array<{ order: number; toolName: string; output: unknown }> = [];
  for (const step of COMPILED_STEPS) {
    const output = await runner(step.toolName, { ...input, stepOrder: step.order, actionSummary: step.actionSummary });
    results.push({ order: step.order, toolName: step.toolName, output });
  }
  return { ok: true, pluginId: name, results };
}
`;

    const entryMjs = `/**
 * 自动由 SkillCompiler 生成的可动态加载 ESM Cordis 插件
 * 来源技能: ${skill.id} (v${skill.version})
 */
export const name = ${JSON.stringify(pluginId)};
export const inject = [];
export const COMPILED_STEPS = ${stepsLiteral};

export async function executeDeterministic(input, runner) {
  const results = [];
  for (const step of COMPILED_STEPS) {
    const output = await runner(step.toolName, {
      ...(input ?? {}),
      stepOrder: step.order,
      actionSummary: step.actionSummary,
    });
    results.push({ order: step.order, toolName: step.toolName, output });
  }
  return { ok: true, pluginId: name, results };
}

export function apply(ctx) {
  const toolEntry = {
    name,
    description: ${JSON.stringify(`确定性编译插件（替代 ${steps.length} 步 LLM 摸索）: ${skill.summary}`)},
    execute: executeDeterministic,
  };
  return ctx.effect(() => {
    const registry = (typeof ctx.get === 'function' ? ctx.get('compiledTools') : ctx.compiledTools) ?? new Map();
    registry.set(name, toolEntry);
    if (typeof ctx.set === 'function') ctx.set('compiledTools', registry);
    else ctx.compiledTools = registry;

    return () => {
      registry.delete(name);
    };
  });
}
`;

    const testSpec = `import { describe, expect, it } from 'vitest';
import { COMPILED_STEPS, executeDeterministic, name } from './index.mjs';

describe(\`\${name} deterministic compiled plugin\`, () => {
  it('executes all compiled steps in exact order', async () => {
    const called: string[] = [];
    const res = await executeDeterministic({ target: 'demo' }, async (toolName) => {
      called.push(toolName);
      return { done: toolName };
    });
    expect(res.ok).toBe(true);
    expect(called).toEqual(COMPILED_STEPS.map((s) => s.toolName));
  });
});
`;

    fs.writeFileSync(manifestPath, manifest, 'utf8');
    fs.writeFileSync(sourceTsPath, sourceTs, 'utf8');
    fs.writeFileSync(entryMjsPath, entryMjs, 'utf8');
    fs.writeFileSync(testSpecPath, testSpec, 'utf8');

    // 估算 Token 降幅：纯 LLM 多步摸索每步约 1400 Token（含系统+历史+思考+schema），确定性插件单次调用约 350 Token
    const llmExplorationTokens = Math.max(1, steps.length) * 1400;
    const compiledCallTokens = 350;
    const estimatedTokensSavedPct = Math.round(
      ((llmExplorationTokens - compiledCallTokens) / llmExplorationTokens) * 100
    );

    const updatedSkill: SkillDocument = {
      ...skill,
      compileCandidate: true,
      compiledPluginId: pluginId,
    };
    this.skillManager.saveSkill(updatedSkill);

    return {
      pluginId,
      skillId: skill.id,
      version: skill.version,
      outputDir,
      manifestPath,
      sourceTsPath,
      entryMjsPath,
      testSpecPath,
      stepsCount: steps.length,
      estimatedTokensSavedPct,
    };
  }
}
