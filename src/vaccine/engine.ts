/**
 * L2 失败疫苗引擎（Pre-Tool Hook 防呆拦截器：支持 warn / block / rewrite 三级处理）
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { SecretRedactor } from '../kernel/redact.js';
import type { TrajectoryStore } from '../trajectory/store.js';
import type {
  FailureVaccineRule,
  FailureVaccineSeverity,
  VaccineInspectResult,
} from '../types.js';

interface VaccineStats {
  totalBlocked: number;
  totalRewritten: number;
  totalWarned: number;
  totalFalsePositives: number;
}

function wildcardToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i');
}

function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesArgPredicate(args: unknown, predicate: Record<string, unknown>): boolean {
  if (args === null || typeof args !== 'object') return false;
  const obj = args as Record<string, unknown>;
  for (const [key, expected] of Object.entries(predicate)) {
    if (obj[key] !== expected) return false;
  }
  return true;
}

function applyRewriteRecursive(value: unknown, findRegex: RegExp, replaceWith: string): unknown {
  if (typeof value === 'string') {
    return value.replace(findRegex, replaceWith);
  }
  if (Array.isArray(value)) {
    return value.map((item) => applyRewriteRecursive(item, findRegex, replaceWith));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = applyRewriteRecursive(v, findRegex, replaceWith);
    }
    return out;
  }
  return value;
}

export class VaccineEngine {
  readonly rulesPath: string;
  readonly statsPath: string;
  private readonly trajectoryStore?: TrajectoryStore;
  private readonly redactor: SecretRedactor;
  private rules: FailureVaccineRule[] = [];
  private stats: VaccineStats = {
    totalBlocked: 0,
    totalRewritten: 0,
    totalWarned: 0,
    totalFalsePositives: 0,
  };

  constructor(
    evoRoot: string,
    opts: { trajectoryStore?: TrajectoryStore; redactor?: SecretRedactor } = {}
  ) {
    const vaccinesDir = nodePath.join(evoRoot, 'vaccines');
    fs.mkdirSync(vaccinesDir, { recursive: true });
    this.rulesPath = nodePath.join(vaccinesDir, 'rules.json');
    this.statsPath = nodePath.join(vaccinesDir, 'stats.json');
    this.trajectoryStore = opts.trajectoryStore;
    this.redactor = opts.redactor ?? new SecretRedactor();
    this.load();
  }

  private load(): void {
    if (fs.existsSync(this.rulesPath)) {
      this.rules = JSON.parse(fs.readFileSync(this.rulesPath, 'utf8')) as FailureVaccineRule[];
    }
    if (fs.existsSync(this.statsPath)) {
      this.stats = JSON.parse(fs.readFileSync(this.statsPath, 'utf8')) as VaccineStats;
    }
  }

  private save(): void {
    fs.writeFileSync(this.rulesPath, JSON.stringify(this.rules, null, 2), 'utf8');
    fs.writeFileSync(this.statsPath, JSON.stringify(this.stats, null, 2), 'utf8');
  }

  listRules(): FailureVaccineRule[] {
    return this.rules.map((r) => ({ ...r }));
  }

  getStats(): VaccineStats {
    return { ...this.stats };
  }

  addRule(
    input: Omit<
      FailureVaccineRule,
      'id' | 'version' | 'enabled' | 'blockedCount' | 'falsePositiveCount' | 'createdAt' | 'updatedAt'
    > & { id?: string; version?: string; enabled?: boolean }
  ): FailureVaccineRule {
    const now = new Date().toISOString();
    const rule: FailureVaccineRule = {
      id: input.id ?? `vac-${crypto.randomUUID().slice(0, 8)}`,
      version: input.version ?? '1.0.0',
      enabled: input.enabled ?? true,
      toolName: input.toolName,
      matchPattern: input.matchPattern,
      antiPatternReason: this.redactor.redactText(input.antiPatternReason).value,
      correctiveHint: this.redactor.redactText(input.correctiveHint).value,
      severity: input.severity,
      ...(input.autoRewrite ? { autoRewrite: input.autoRewrite } : {}),
      sourceTrajectoryIds: [...input.sourceTrajectoryIds],
      blockedCount: 0,
      falsePositiveCount: 0,
      createdAt: now,
      updatedAt: now,
    };

    const existingIdx = this.rules.findIndex((r) => r.id === rule.id);
    if (existingIdx >= 0) {
      this.rules[existingIdx] = rule;
    } else {
      this.rules.push(rule);
    }
    this.save();
    return rule;
  }

  /**
   * 从工具报错聚类自动提炼防呆规则
   */
  distillRuleFromCluster(input: {
    toolName: string;
    errorSignature: string;
    sampleArgs: string;
    correctiveHint: string;
    severity?: FailureVaccineSeverity;
    autoRewrite?: { findRegex: string; replaceWith: string };
    sourceTrajectoryIds: string[];
  }): FailureVaccineRule {
    const severity = input.severity ?? (input.autoRewrite ? 'rewrite' : 'block');
    return this.addRule({
      toolName: input.toolName,
      matchPattern: {
        regex: input.autoRewrite ? input.autoRewrite.findRegex : escapeRegexLiteral(input.sampleArgs),
      },
      antiPatternReason: `历史报错聚类命中：${input.errorSignature}`,
      correctiveHint: input.correctiveHint,
      severity,
      ...(input.autoRewrite ? { autoRewrite: input.autoRewrite } : {}),
      sourceTrajectoryIds: input.sourceTrajectoryIds,
    });
  }

  /**
   * 在 tool/before 阶段执行防呆检查
   */
  inspectToolCall(
    toolName: string,
    args: unknown,
    cwd: string,
    sessionId?: string
  ): VaccineInspectResult {
    const serializedArgs = typeof args === 'string' ? args : JSON.stringify(args ?? {});

    for (const rule of this.rules) {
      if (!rule.enabled) continue;
      if (!wildcardToRegex(rule.toolName).test(toolName)) continue;

      if (rule.matchPattern.cwdGlob) {
        if (!wildcardToRegex(rule.matchPattern.cwdGlob).test(cwd)) continue;
      }
      if (rule.matchPattern.argPredicate) {
        if (!matchesArgPredicate(args, rule.matchPattern.argPredicate)) continue;
      }
      if (rule.matchPattern.regex) {
        const rx = new RegExp(rule.matchPattern.regex, 'i');
        if (!rx.test(serializedArgs)) continue;
      }

      if (rule.severity === 'rewrite' && rule.autoRewrite) {
        const rewriteRx = new RegExp(rule.autoRewrite.findRegex, 'g');
        const rewrittenArgs = applyRewriteRecursive(args, rewriteRx, rule.autoRewrite.replaceWith);
        rule.blockedCount += 1;
        rule.updatedAt = new Date().toISOString();
        this.stats.totalRewritten += 1;
        this.save();

        if (sessionId) {
          this.trajectoryStore?.append({
            sessionId,
            kind: 'tool/blocked_by_vaccine',
            payload: {
              action: 'rewrite',
              ruleId: rule.id,
              toolName,
              hint: rule.correctiveHint,
            },
          });
        }

        return {
          action: 'rewrite',
          ruleId: rule.id,
          rewrittenArgs,
          hint: rule.correctiveHint,
        };
      }

      if (rule.severity === 'block') {
        rule.blockedCount += 1;
        rule.updatedAt = new Date().toISOString();
        this.stats.totalBlocked += 1;
        this.save();

        if (sessionId) {
          this.trajectoryStore?.append({
            sessionId,
            kind: 'tool/blocked_by_vaccine',
            payload: {
              action: 'block',
              ruleId: rule.id,
              toolName,
              reason: rule.antiPatternReason,
              hint: rule.correctiveHint,
            },
          });
        }

        return {
          action: 'block',
          ruleId: rule.id,
          reason: rule.antiPatternReason,
          hint: rule.correctiveHint,
        };
      }

      // warn 级别
      this.stats.totalWarned += 1;
      rule.updatedAt = new Date().toISOString();
      this.save();
      return {
        action: 'warn',
        ruleId: rule.id,
        hint: rule.correctiveHint,
      };
    }

    return { action: 'allow' };
  }

  /**
   * 误报反馈：累计 >= 3 次误报时自动禁用规则，防止错误拦截拖垮主流程
   */
  reportFalsePositive(ruleId: string, trajectoryId: string): { disabled: boolean; falsePositiveCount: number } {
    const rule = this.rules.find((r) => r.id === ruleId);
    if (!rule) {
      throw new Error(`未找到失败疫苗规则: ${ruleId}`);
    }
    rule.falsePositiveCount += 1;
    if (!rule.sourceTrajectoryIds.includes(trajectoryId)) {
      rule.sourceTrajectoryIds.push(trajectoryId);
    }
    const disabled = rule.falsePositiveCount >= 3;
    if (disabled) {
      rule.enabled = false;
    }
    rule.updatedAt = new Date().toISOString();
    this.stats.totalFalsePositives += 1;
    this.save();
    return { disabled, falsePositiveCount: rule.falsePositiveCount };
  }
}
