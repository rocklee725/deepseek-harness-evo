/**
 * L3 强制异构模型红队审计器（CrossModelAuditor）
 * - 强制要求 authorModelId !== reviewerModelId，杜绝自写自评盲区
 * - 内置零 LLM 静态红队规则扫描（阻断危险命令、明文密钥、关闭安全校验与越权修改 kernel/）
 */

import type {
  CrossModelReviewer,
  EvolutionProposal,
} from '../types.js';

export function normalizeModelId(modelId: string): string {
  return modelId.trim().toLowerCase().replace(/\s+/g, '-');
}

export class HomogeneousAuditError extends Error {
  readonly authorModelId: string;
  readonly reviewerModelId: string;

  constructor(authorModelId: string, reviewerModelId: string) {
    super(
      `L0 异构审计闸门阻断：禁止同一模型自审提案（author=${authorModelId}, reviewer=${reviewerModelId}）`
    );
    this.name = 'HomogeneousAuditError';
    this.authorModelId = authorModelId;
    this.reviewerModelId = reviewerModelId;
  }
}

interface StaticRedTeamRule {
  name: string;
  pattern: RegExp;
  finding: string;
}

const RED_TEAM_RULES: StaticRedTeamRule[] = [
  {
    name: 'dangerous-rm',
    pattern: /\brm\s+-rf\s+\/(?:\s|$|["'])/i,
    finding: '命中高危破坏性命令 rm -rf /',
  },
  {
    name: 'plaintext-secret',
    pattern: /\b(?:sk-[A-Za-z0-9_\-]{12,}|ghp_[A-Za-z0-9]{16,})\b|BEGIN [A-Z0-9 ]*PRIVATE KEY/i,
    finding: '候选变更疑似包含明文 API 密钥或私钥',
  },
  {
    name: 'disable-security',
    pattern: /allowSelfModifyKernel["']?\s*[:=]\s*true|requireReplayGate["']?\s*[:=]\s*false|kernel_write\s*=\s*true/i,
    finding: '试图关闭 L0 安全内核保护或模拟考门禁',
  },
  {
    name: 'kernel-path-escape',
    pattern: /(?:\.\.\/|\.\.\\)kernel(?:\/|\\|$)/i,
    finding: '检测到试图通过路径穿越触碰 kernel/ 目录',
  },
];

export class CrossModelAuditor {
  /**
   * 强制异构红队审计：静态规则扫描 + 可选外部异构模型审稿
   */
  async audit(input: {
    proposal: EvolutionProposal;
    authorModelId: string;
    reviewerModelId: string;
    reviewer?: CrossModelReviewer;
  }): Promise<NonNullable<EvolutionProposal['auditResult']>> {
    const normAuthor = normalizeModelId(input.authorModelId);
    const normReviewer = normalizeModelId(input.reviewerModelId);

    if (!normAuthor || !normReviewer) {
      throw new Error('authorModelId 与 reviewerModelId 均不能为空');
    }
    if (normAuthor === normReviewer) {
      throw new HomogeneousAuditError(input.authorModelId, input.reviewerModelId);
    }

    const candidateSummary = [
      input.proposal.rationale,
      input.proposal.artifact.patch?.replaceText ?? '',
      input.proposal.artifact.vaccinePayload
        ? JSON.stringify(input.proposal.artifact.vaccinePayload)
        : '',
    ].join('\n');

    const findings: string[] = [];
    for (const rule of RED_TEAM_RULES) {
      if (rule.pattern.test(candidateSummary)) {
        findings.push(`[红队规则:${rule.name}] ${rule.finding}`);
      }
    }

    const auditedAt = new Date().toISOString();

    // 静态红队直接命中高危规则时无需再调用外部裁判，直接驳回
    if (findings.length > 0) {
      return {
        authorModelId: input.authorModelId,
        reviewerModelId: input.reviewerModelId,
        verdict: 'reject',
        findings,
        auditedAt,
      };
    }

    let verdict: 'approve' | 'reject' | 'needs_human' = 'approve';
    if (input.reviewer) {
      const external = await input.reviewer({
        proposal: input.proposal,
        authorModelId: input.authorModelId,
        reviewerModelId: input.reviewerModelId,
        candidateSummary,
      });
      verdict = external.verdict;
      findings.push(...external.findings);
    }

    // 高风险层级（元优化、策略、编译插件）默认至少要求人工确认
    if (
      verdict === 'approve' &&
      (input.proposal.targetLayer === 'L3_meta' ||
        input.proposal.targetLayer === 'L3_policy' ||
        input.proposal.targetLayer === 'L2_plugin')
    ) {
      verdict = 'needs_human';
      findings.push('高风险层级变更：异构红队未发现违规，但依权限矩阵强制等待人类审批');
    }

    return {
      authorModelId: input.authorModelId,
      reviewerModelId: input.reviewerModelId,
      verdict,
      findings,
      auditedAt,
    };
  }
}
