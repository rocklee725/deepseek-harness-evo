/**
 * L2 分层记忆（SQLite FTS5 情景检索 + 脱敏长期事实）与用户建模存储
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SecretRedactor } from '../kernel/redact.js';
import type { EpisodicSearchResult, MemoryFact, UserProfile } from '../types.js';

function sanitizeFtsQuery(raw: string): string {
  // 去掉 FTS5 特殊操作符，拆词后加双引号安全匹配
  const tokens = raw
    .replace(/["'()*^:~]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t}"`).join(' OR ');
}

export class MemoryStore {
  readonly memoryDir: string;
  private readonly episodicDbPath: string;
  private readonly factsPath: string;
  private readonly db: DatabaseSync;
  private readonly redactor: SecretRedactor;

  constructor(evoRoot: string, redactor: SecretRedactor = new SecretRedactor()) {
    this.memoryDir = nodePath.join(evoRoot, 'memory');
    fs.mkdirSync(this.memoryDir, { recursive: true });
    this.episodicDbPath = nodePath.join(this.memoryDir, 'episodic.sqlite');
    this.factsPath = nodePath.join(this.memoryDir, 'semantic-facts.jsonl');
    this.db = new DatabaseSync(this.episodicDbPath);
    this.redactor = redactor;
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS episodic_entries (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        scope TEXT,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS episodic_fts USING fts5(
        entry_id UNINDEXED,
        session_id UNINDEXED,
        content,
        tokenize = 'unicode61'
      );
    `);
  }

  /** 写入情景记忆（先经 L0 SecretRedactor 脱敏） */
  indexEpisode(sessionId: string, content: string, scope?: string): { id: string; redactedFields: number } {
    const id = crypto.randomUUID();
    const { value: safeContent, redactedFields } = this.redactor.redactText(content);
    const createdAt = new Date().toISOString();

    this.db
      .prepare(
        'INSERT INTO episodic_entries (id, session_id, scope, content, created_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run(id, sessionId, scope ?? null, safeContent, createdAt);

    this.db
      .prepare('INSERT INTO episodic_fts (entry_id, session_id, content) VALUES (?, ?, ?)')
      .run(id, sessionId, safeContent);

    return { id, redactedFields };
  }

  /**
   * 零 LLM 成本检索情景记忆：
   * 优先走 FTS5 索引；若遇到无空格中文子串查询未命中，自动使用 LIKE 安全回退确保召回。
   */
  searchEpisodic(
    query: string,
    opts: { limit?: number; scope?: string } = {}
  ): EpisodicSearchResult[] {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const limit = opts.limit ?? 10;

    const results: EpisodicSearchResult[] = [];
    const ftsQuery = sanitizeFtsQuery(trimmed);

    if (ftsQuery) {
      const sql = opts.scope
        ? `SELECT e.session_id, e.content, e.scope, e.created_at, bm25(episodic_fts) AS rank
           FROM episodic_fts
           JOIN episodic_entries e ON e.id = episodic_fts.entry_id
           WHERE episodic_fts MATCH ? AND e.scope = ?
           ORDER BY rank ASC
           LIMIT ?`
        : `SELECT e.session_id, e.content, e.scope, e.created_at, bm25(episodic_fts) AS rank
           FROM episodic_fts
           JOIN episodic_entries e ON e.id = episodic_fts.entry_id
           WHERE episodic_fts MATCH ?
           ORDER BY rank ASC
           LIMIT ?`;

      const rows = (
        opts.scope
          ? this.db.prepare(sql).all(ftsQuery, opts.scope, limit)
          : this.db.prepare(sql).all(ftsQuery, limit)
      ) as Array<{
        session_id: string;
        content: string;
        scope: string | null;
        created_at: string;
        rank: number;
      }>;

      for (const row of rows) {
        results.push({
          sessionId: row.session_id,
          snippet: row.content.slice(0, 240),
          score: Math.abs(row.rank) > 0 ? 1 / (1 + Math.abs(row.rank)) : 1,
          ...(row.scope ? { scope: row.scope } : {}),
          createdAt: row.created_at,
        });
      }
    }

    // 针对无分词中文子串的零 Token 回退检索
    if (results.length === 0) {
      const pattern = `%${trimmed}%`;
      const sql = opts.scope
        ? `SELECT session_id, content, scope, created_at
           FROM episodic_entries
           WHERE content LIKE ? AND scope = ?
           ORDER BY created_at DESC
           LIMIT ?`
        : `SELECT session_id, content, scope, created_at
           FROM episodic_entries
           WHERE content LIKE ?
           ORDER BY created_at DESC
           LIMIT ?`;
      const rows = (
        opts.scope
          ? this.db.prepare(sql).all(pattern, opts.scope, limit)
          : this.db.prepare(sql).all(pattern, limit)
      ) as Array<{
        session_id: string;
        content: string;
        scope: string | null;
        created_at: string;
      }>;
      for (const row of rows) {
        results.push({
          sessionId: row.session_id,
          snippet: row.content.slice(0, 240),
          score: 0.75,
          ...(row.scope ? { scope: row.scope } : {}),
          createdAt: row.created_at,
        });
      }
    }

    return results;
  }

  /** 写入长期语义事实（写入前强制脱敏） */
  rememberFact(
    fact: string,
    tags: string[],
    sourceTrajectoryId: string
  ): { stored: boolean; redactedFields: number; entry: MemoryFact } {
    const redacted = this.redactor.redactText(fact);
    const entry: MemoryFact = {
      id: crypto.randomUUID(),
      fact: redacted.value,
      tags: tags.map((t) => this.redactor.redactText(t).value),
      sourceTrajectoryId,
      redactedFields: redacted.redactedFields,
      createdAt: new Date().toISOString(),
    };
    fs.appendFileSync(this.factsPath, `${JSON.stringify(entry)}\n`, 'utf8');
    return { stored: true, redactedFields: redacted.redactedFields, entry };
  }

  listFacts(): MemoryFact[] {
    if (!fs.existsSync(this.factsPath)) return [];
    const lines = fs
      .readFileSync(this.factsPath, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0);
    return lines.map((l) => JSON.parse(l) as MemoryFact);
  }

  close(): void {
    this.db.close();
  }
}

export class UserModelStore {
  private readonly profilePath: string;
  private readonly redactor: SecretRedactor;

  constructor(evoRoot: string, redactor: SecretRedactor = new SecretRedactor()) {
    const memoryDir = nodePath.join(evoRoot, 'memory');
    fs.mkdirSync(memoryDir, { recursive: true });
    this.profilePath = nodePath.join(memoryDir, 'user-profile.json');
    this.redactor = redactor;
  }

  getUserProfile(): UserProfile {
    if (!fs.existsSync(this.profilePath)) {
      return {
        version: '1.0.0',
        updatedAt: new Date().toISOString(),
        preferences: {},
        corrections: [],
      };
    }
    return JSON.parse(fs.readFileSync(this.profilePath, 'utf8')) as UserProfile;
  }

  private save(profile: UserProfile): UserProfile {
    const updated: UserProfile = {
      ...profile,
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(this.profilePath, JSON.stringify(updated, null, 2), 'utf8');
    return updated;
  }

  setPreference(key: string, value: unknown): UserProfile {
    const profile = this.getUserProfile();
    const safeValue = this.redactor.redactObject(value).value;
    profile.preferences[key] = safeValue;
    return this.save(profile);
  }

  recordUserCorrection(
    correction: string,
    evidence: { sessionId: string; gitDiffSummary?: string }
  ): UserProfile {
    const profile = this.getUserProfile();
    const safeCorrection = this.redactor.redactText(correction).value;
    const safeDiff = evidence.gitDiffSummary
      ? this.redactor.redactText(evidence.gitDiffSummary).value
      : undefined;

    profile.corrections.push({
      id: crypto.randomUUID(),
      correction: safeCorrection,
      sessionId: evidence.sessionId,
      ...(safeDiff ? { gitDiffSummary: safeDiff } : {}),
      createdAt: new Date().toISOString(),
    });
    return this.save(profile);
  }
}
