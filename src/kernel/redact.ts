/**
 * L0 不可变安全内核：强制密钥脱敏管道与 kernel/ 只读守卫
 */

import * as nodePath from 'node:path';

export interface RedactionResult<T> {
  value: T;
  redactedFields: number;
}

interface RedactionRule {
  name: string;
  pattern: RegExp;
  replacement: string | ((match: string, ...groups: string[]) => string);
}

const DEFAULT_REDACTION_RULES: RedactionRule[] = [
  {
    name: 'pem-private-key',
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED:PRIVATE_KEY]',
  },
  {
    name: 'bearer-token',
    pattern: /\b(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi,
    replacement: (_m, prefix: string) => `${prefix}[REDACTED:BEARER_TOKEN]`,
  },
  {
    name: 'github-pat',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/g,
    replacement: '[REDACTED:GITHUB_TOKEN]',
  },
  {
    name: 'github-fine-grained-pat',
    pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    replacement: '[REDACTED:GITHUB_PAT]',
  },
  {
    name: 'aws-access-key',
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
    replacement: '[REDACTED:AWS_ACCESS_KEY]',
  },
  {
    name: 'sk-api-key',
    pattern: /\bsk-[A-Za-z0-9_\-]{12,}\b/g,
    replacement: '[REDACTED:API_KEY]',
  },
  {
    name: 'kv-secret-assignment',
    pattern: /\b((?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|secret[_-]?key|password|passwd|pwd)\s*[:=]\s*["']?)([^"'\s,;}\]]{4,})(["']?)/gi,
    replacement: (_m, prefix: string, _secret: string, suffix: string) => `${prefix}[REDACTED:SECRET]${suffix}`,
  },
];

export class SecretRedactor {
  private readonly rules: RedactionRule[];

  constructor(extraRules: RedactionRule[] = []) {
    this.rules = [...DEFAULT_REDACTION_RULES, ...extraRules];
  }

  /** 对纯文本执行强制脱敏，返回脱敏后文本及命中次数 */
  redactText(text: string): RedactionResult<string> {
    let result = text;
    let count = 0;
    for (const rule of this.rules) {
      rule.pattern.lastIndex = 0;
      const matches = result.match(rule.pattern);
      if (matches && matches.length > 0) {
        count += matches.length;
        result =
          typeof rule.replacement === 'string'
            ? result.replace(rule.pattern, rule.replacement)
            : result.replace(rule.pattern, rule.replacement);
      }
    }
    return { value: result, redactedFields: count };
  }

  /** 对任意可序列化对象执行递归深度脱敏，同时对敏感字段名直接掩码 */
  redactObject<T>(input: T): RedactionResult<T> {
    let redactedFields = 0;

    const sensitiveKeyPattern = /^(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|secret|password|passwd|pwd|private[_-]?key|authorization)$/i;

    const walk = (value: unknown, keyHint?: string): unknown => {
      if (typeof value === 'string') {
        if (keyHint && sensitiveKeyPattern.test(keyHint) && value.length > 0 && !value.startsWith('[REDACTED:')) {
          redactedFields += 1;
          return '[REDACTED:SENSITIVE_FIELD]';
        }
        const res = this.redactText(value);
        redactedFields += res.redactedFields;
        return res.value;
      }
      if (Array.isArray(value)) {
        return value.map((item) => walk(item));
      }
      if (value !== null && typeof value === 'object') {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
          out[k] = walk(v, k);
        }
        return out;
      }
      return value;
    };

    const value = walk(input) as T;
    return { value, redactedFields };
  }
}

export class KernelViolationError extends Error {
  readonly targetPath: string;
  readonly kernelDir: string;

  constructor(targetPath: string, kernelDir: string) {
    super(`L0 不可变安全内核拒绝写入受保护路径: ${targetPath}（受保护目录: ${kernelDir}）`);
    this.name = 'KernelViolationError';
    this.targetPath = targetPath;
    this.kernelDir = kernelDir;
  }
}

/**
 * L0 不可变内核路径守卫：防止任何进化插件/补丁通过直接路径或 `..` 穿越修改 `<evoRoot>/kernel/`
 */
export class ImmutableKernelGuard {
  assertMutableTarget(targetPath: string, evoRoot: string): void {
    const resolvedRoot = nodePath.resolve(evoRoot);
    const kernelDir = nodePath.resolve(resolvedRoot, 'kernel');
    const resolvedTarget = nodePath.resolve(resolvedRoot, targetPath);

    const normKernel = process.platform === 'win32' ? kernelDir.toLowerCase() : kernelDir;
    const normTarget = process.platform === 'win32' ? resolvedTarget.toLowerCase() : resolvedTarget;
    const rel = nodePath.relative(normKernel, normTarget);

    const isInsideKernel =
      rel === '' || (!rel.startsWith('..') && !nodePath.isAbsolute(rel));

    if (isInsideKernel) {
      throw new KernelViolationError(resolvedTarget, kernelDir);
    }
  }
}
