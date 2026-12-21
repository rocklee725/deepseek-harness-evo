/**
 * L1 Append-Only 轨迹存储与 node:sqlite FTS5 元数据索引
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SecretRedactor } from '../kernel/redact.js';
import type {
  AppendTrajectoryInput,
  TrajectoryEvent,
  TrajectoryQueryFilter,
} from '../types.js';

interface TrajectoryIndexRow {
  event_id: string;
  session_id: string;
  parent_event_id: string | null;
  fork_from_session_id: string | null;
  fork_from_event_id: string | null;
  seq: number;
  kind: string;
  timestamp: string;
  file_name: string;
  event_json: string;
}

export class TrajectoryStore {
  readonly trajectoriesDir: string;
  private readonly dbPath: string;
  private readonly db: DatabaseSync;
  private readonly redactor: SecretRedactor;
  private readonly sessionSeq = new Map<string, number>();

  constructor(evoRoot: string, redactor: SecretRedactor = new SecretRedactor()) {
    this.trajectoriesDir = nodePath.join(evoRoot, 'trajectories');
    fs.mkdirSync(this.trajectoriesDir, { recursive: true });
    this.dbPath = nodePath.join(this.trajectoriesDir, 'index.sqlite');
    this.db = new DatabaseSync(this.dbPath);
    this.redactor = redactor;
    this.initSchema();
    this.loadSessionSequences();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS trajectory_events (
        event_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        parent_event_id TEXT,
        fork_from_session_id TEXT,
        fork_from_event_id TEXT,
        seq INTEGER NOT NULL,
        kind TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        file_name TEXT NOT NULL,
        event_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_traj_session_seq
        ON trajectory_events(session_id, seq);
      CREATE INDEX IF NOT EXISTS idx_traj_kind_ts
        ON trajectory_events(kind, timestamp);
      CREATE VIRTUAL TABLE IF NOT EXISTS trajectory_fts USING fts5(
        event_id UNINDEXED,
        session_id UNINDEXED,
        content
      );
    `);
  }

  private loadSessionSequences(): void {
    const rows = this.db
      .prepare('SELECT session_id, MAX(seq) AS max_seq FROM trajectory_events GROUP BY session_id')
      .all() as Array<{ session_id: string; max_seq: number }>;
    for (const row of rows) {
      this.sessionSeq.set(row.session_id, row.max_seq);
    }
  }

  private dateShardFileName(isoTimestamp: string): string {
    return `${isoTimestamp.slice(0, 10)}.jsonl`;
  }

  /** 追加一条轨迹事件：写入前强制经 L0 SecretRedactor 脱敏 */
  append(input: AppendTrajectoryInput): TrajectoryEvent {
    const timestamp = new Date().toISOString();
    const nextSeq = (this.sessionSeq.get(input.sessionId) ?? 0) + 1;
    this.sessionSeq.set(input.sessionId, nextSeq);

    const redactedPayload = this.redactor.redactObject(input.payload).value;
    const redactedMetrics = input.metrics
      ? this.redactor.redactObject(input.metrics).value
      : undefined;

    const event: TrajectoryEvent = {
      eventId: crypto.randomUUID(),
      sessionId: input.sessionId,
      ...(input.parentEventId ? { parentEventId: input.parentEventId } : {}),
      ...(input.forkFrom ? { forkFrom: input.forkFrom } : {}),
      timestamp,
      seq: nextSeq,
      kind: input.kind,
      redacted: true,
      payload: redactedPayload,
      ...(redactedMetrics ? { metrics: redactedMetrics } : {}),
    };

    const fileName = this.dateShardFileName(timestamp);
    const shardPath = nodePath.join(this.trajectoriesDir, fileName);
    const serialized = JSON.stringify(event);
    fs.appendFileSync(shardPath, `${serialized}\n`, 'utf8');

    this.db
      .prepare(
        `INSERT INTO trajectory_events
         (event_id, session_id, parent_event_id, fork_from_session_id, fork_from_event_id, seq, kind, timestamp, file_name, event_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        event.eventId,
        event.sessionId,
        event.parentEventId ?? null,
        event.forkFrom?.sessionId ?? null,
        event.forkFrom?.eventId ?? null,
        event.seq,
        event.kind,
        event.timestamp,
        fileName,
        serialized
      );

    this.db
      .prepare('INSERT INTO trajectory_fts (event_id, session_id, content) VALUES (?, ?, ?)')
      .run(event.eventId, event.sessionId, `${event.kind} ${JSON.stringify(event.payload)}`);

    return event;
  }

  /** 按会话、事件类型、起始时间查询轨迹 */
  query(filter: TrajectoryQueryFilter = {}): TrajectoryEvent[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (filter.sessionId) {
      clauses.push('session_id = ?');
      params.push(filter.sessionId);
    }
    if (filter.kinds && filter.kinds.length > 0) {
      const placeholders = filter.kinds.map(() => '?').join(', ');
      clauses.push(`kind IN (${placeholders})`);
      params.push(...filter.kinds);
    }
    if (filter.since) {
      clauses.push('timestamp >= ?');
      params.push(filter.since);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limitSql = filter.limit !== undefined ? 'LIMIT ?' : '';
    if (filter.limit !== undefined) {
      params.push(filter.limit);
    }

    const sql = `SELECT event_json FROM trajectory_events ${where} ORDER BY timestamp ASC, seq ASC ${limitSql}`;
    const rows = this.db.prepare(sql).all(...params) as Array<{ event_json: string }>;
    return rows.map((row) => JSON.parse(row.event_json) as TrajectoryEvent);
  }

  /** 从指定事件点分叉一条新会话，用于后续 Shadow Replay 与离线实验 */
  fork(sessionId: string, upToEventId: string): { forkedSessionId: string; copiedEvents: number } {
    const targetRow = this.db
      .prepare('SELECT seq FROM trajectory_events WHERE session_id = ? AND event_id = ?')
      .get(sessionId, upToEventId) as { seq: number } | undefined;

    if (!targetRow) {
      throw new Error(`未找到分叉锚点事件: sessionId=${sessionId}, eventId=${upToEventId}`);
    }

    const rows = this.db
      .prepare(
        'SELECT event_json FROM trajectory_events WHERE session_id = ? AND seq <= ? ORDER BY seq ASC'
      )
      .all(sessionId, targetRow.seq) as Array<{ event_json: string }>;

    const forkedSessionId = `fork-${sessionId}-${crypto.randomUUID().slice(0, 8)}`;
    for (const row of rows) {
      const original = JSON.parse(row.event_json) as TrajectoryEvent;
      this.append({
        sessionId: forkedSessionId,
        forkFrom: { sessionId, eventId: original.eventId },
        kind: original.kind,
        payload: original.payload,
        metrics: original.metrics,
      });
    }

    return { forkedSessionId, copiedEvents: rows.length };
  }

  close(): void {
    this.db.close();
  }
}
