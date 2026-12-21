/**
 * L3 隐式满意度遥测采集器（零额外 LLM 调用）
 * - 持久化到 <evoRoot>/lineage/metrics.sqlite
 * - 支持连续同类报错自动聚类
 * - 支持本地 git diff 纠错样本脱敏回流至 TrajectoryStore 与 UserModelStore
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SecretRedactor } from '../kernel/redact.js';
import type { UserModelStore } from '../memory/store.js';
import type { TrajectoryStore } from '../trajectory/store.js';
import type { TelemetryRecord, TelemetrySignalKind } from '../types.js';

export const DEFAULT_SIGNAL_WEIGHTS: Record<TelemetrySignalKind, number> = {
  user_interrupt: -1.0,
  tool_failure_cluster: -0.7,
  user_reprompt: -0.6,
  user_git_diff: -0.5,
  accepted_turn: 0.8,
  efficient_turn: 0.4,
};

export interface FailureCluster {
  toolName: string;
  errorSignature: string;
  count: number;
  sessionIds: string[];
  lastSeenAt: string;
}

function normalizeErrorSignature(rawError: string): string {
  return rawError
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
    .replace(/line\s+\d+/gi, 'line <n>')
    .replace(/:\d+:\d+/g, ':<l>:<c>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

export class TelemetryCollector {
  private readonly dbPath: string;
  private readonly db: DatabaseSync;
  private readonly redactor: SecretRedactor;
  private readonly trajectoryStore?: TrajectoryStore;
  private readonly userModelStore?: UserModelStore;
  private readonly recentSessionErrors = new Map<
    string,
    { toolName: string; signature: string; count: number }
  >();

  constructor(
    evoRoot: string,
    opts: {
      redactor?: SecretRedactor;
      trajectoryStore?: TrajectoryStore;
      userModelStore?: UserModelStore;
    } = {}
  ) {
    const lineageDir = nodePath.join(evoRoot, 'lineage');
    fs.mkdirSync(lineageDir, { recursive: true });
    this.dbPath = nodePath.join(lineageDir, 'metrics.sqlite');
    this.db = new DatabaseSync(this.dbPath);
    this.redactor = opts.redactor ?? new SecretRedactor();
    this.trajectoryStore = opts.trajectoryStore;
    this.userModelStore = opts.userModelStore;
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS telemetry_signals (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        signal TEXT NOT NULL,
        weight REAL NOT NULL,
        tool_name TEXT,
        skill_id TEXT,
        details_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_telemetry_session
        ON telemetry_signals(session_id, created_at);
      CREATE TABLE IF NOT EXISTS tool_errors (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        error_signature TEXT NOT NULL,
        raw_error TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tool_errors_cluster
        ON tool_errors(tool_name, error_signature);
    `);
  }

  recordSignal(input: {
    sessionId: string;
    signal: TelemetrySignalKind;
    toolName?: string;
    skillId?: string;
    details?: Record<string, unknown>;
    weight?: number;
  }): TelemetryRecord {
    const id = crypto.randomUUID();
    const weight = input.weight ?? DEFAULT_SIGNAL_WEIGHTS[input.signal];
    const safeDetails = this.redactor.redactObject(input.details ?? {}).value;
    const createdAt = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO telemetry_signals (id, session_id, signal, weight, tool_name, skill_id, details_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.sessionId,
        input.signal,
        weight,
        input.toolName ?? null,
        input.skillId ?? null,
        JSON.stringify(safeDetails),
        createdAt
      );

    return {
      id,
      sessionId: input.sessionId,
      signal: input.signal,
      weight,
      ...(input.toolName ? { toolName: input.toolName } : {}),
      ...(input.skillId ? { skillId: input.skillId } : {}),
      details: safeDetails,
      createdAt,
    };
  }

  /**
   * 记录工具报错；同一会话连续同类报错 >= 2 次时自动触发 tool_failure_cluster 信号
   */
  recordToolError(
    sessionId: string,
    toolName: string,
    errorMessage: string
  ): {
    signature: string;
    consecutiveCount: number;
    clusterTriggered: boolean;
    signal?: TelemetryRecord;
  } {
    const safeError = this.redactor.redactText(errorMessage).value;
    const signature = normalizeErrorSignature(safeError);
    const createdAt = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO tool_errors (id, session_id, tool_name, error_signature, raw_error, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(crypto.randomUUID(), sessionId, toolName, signature, safeError, createdAt);

    const prev = this.recentSessionErrors.get(sessionId);
    const consecutiveCount =
      prev && prev.toolName === toolName && prev.signature === signature ? prev.count + 1 : 1;
    this.recentSessionErrors.set(sessionId, { toolName, signature, count: consecutiveCount });

    if (consecutiveCount >= 2) {
      const signal = this.recordSignal({
        sessionId,
        signal: 'tool_failure_cluster',
        toolName,
        details: { errorSignature: signature, consecutiveCount },
      });
      return { signature, consecutiveCount, clusterTriggered: true, signal };
    }

    return { signature, consecutiveCount, clusterTriggered: false };
  }

  /**
   * 捕获用户手动修改代码产生的 git diff 纠错样本：
   * 1) 强制脱敏
   * 2) 记录 user_git_diff 遥测信号
   * 3) 写入 TrajectoryStore 的 git/diff_captured 事件
   * 4) 回流给 UserModelStore.recordUserCorrection()
   */
  captureGitDiffCorrection(
    sessionId: string,
    rawDiff: string,
    summary?: string
  ): { signal: TelemetryRecord; redactedDiff: string; redactedFields: number } {
    const diffRes = this.redactor.redactText(rawDiff);
    const safeSummary = summary
      ? this.redactor.redactText(summary).value
      : `用户手动修正代码（diff 长度 ${diffRes.value.length} 字符）`;

    const signal = this.recordSignal({
      sessionId,
      signal: 'user_git_diff',
      details: {
        summary: safeSummary,
        diffPreview: diffRes.value.slice(0, 600),
      },
    });

    this.trajectoryStore?.append({
      sessionId,
      kind: 'git/diff_captured',
      payload: {
        summary: safeSummary,
        diff: diffRes.value.slice(0, 4000),
        redactedFields: diffRes.redactedFields,
      },
    });

    this.userModelStore?.recordUserCorrection(safeSummary, {
      sessionId,
      gitDiffSummary: diffRes.value.slice(0, 800),
    });

    return {
      signal,
      redactedDiff: diffRes.value,
      redactedFields: diffRes.redactedFields,
    };
  }

  getSessionScore(sessionId: string): { totalScore: number; count: number; signals: TelemetryRecord[] } {
    const rows = this.db
      .prepare(
        `SELECT id, session_id, signal, weight, tool_name, skill_id, details_json, created_at
         FROM telemetry_signals
         WHERE session_id = ?
         ORDER BY created_at ASC`
      )
      .all(sessionId) as Array<{
      id: string;
      session_id: string;
      signal: TelemetrySignalKind;
      weight: number;
      tool_name: string | null;
      skill_id: string | null;
      details_json: string;
      created_at: string;
    }>;

    const signals: TelemetryRecord[] = rows.map((row) => ({
      id: row.id,
      sessionId: row.session_id,
      signal: row.signal,
      weight: row.weight,
      ...(row.tool_name ? { toolName: row.tool_name } : {}),
      ...(row.skill_id ? { skillId: row.skill_id } : {}),
      details: JSON.parse(row.details_json) as Record<string, unknown>,
      createdAt: row.created_at,
    }));

    const totalScore = signals.reduce((acc, s) => acc + s.weight, 0);
    return {
      totalScore: Number(totalScore.toFixed(4)),
      count: signals.length,
      signals,
    };
  }

  getFailureClusters(minCount = 2): FailureCluster[] {
    const rows = this.db
      .prepare(
        `SELECT tool_name, error_signature, COUNT(*) AS cnt,
                GROUP_CONCAT(DISTINCT session_id) AS sessions,
                MAX(created_at) AS last_seen
         FROM tool_errors
         GROUP BY tool_name, error_signature
         HAVING COUNT(*) >= ?
         ORDER BY cnt DESC, last_seen DESC`
      )
      .all(minCount) as Array<{
      tool_name: string;
      error_signature: string;
      cnt: number;
      sessions: string | null;
      last_seen: string;
    }>;

    return rows.map((row) => ({
      toolName: row.tool_name,
      errorSignature: row.error_signature,
      count: Number(row.cnt),
      sessionIds: row.sessions ? row.sessions.split(',') : [],
      lastSeenAt: row.last_seen,
    }));
  }

  close(): void {
    this.db.close();
  }
}
