import mongoose, { Schema, model, Document } from 'mongoose';

export type BeforeYouBuyOutcome =
  | 'More Information Needed'
  | 'Similar Item Already Exists'
  | 'Limited Combinations'
  | 'Fits Your Wardrobe';

export interface BeforeYouBuyObservabilityRecord {
  request_id: string;
  user_id: string;
  latency_ms: number;
  tokens_used: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  verdict: BeforeYouBuyOutcome | 'BLOCKED_PROMPT_INJECTION';
  hallucinated_ids_caught: string[];
  similarity_max: number;
  retrieved_items_count: number;
  valid_matches_count: number;
  llm_retries: number;
  fallback_used: boolean;
  timestamp: string;
}

export interface IBeforeYouBuyLog extends Document {
  request_id: string;
  user_id: string;
  latency_ms: number;
  tokens_used: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  verdict: string;
  hallucinated_ids_caught: string[];
  similarity_max: number;
  retrieved_items_count: number;
  valid_matches_count: number;
  llm_retries: number;
  fallback_used: boolean;
  createdAt: Date;
}

const BeforeYouBuyLogSchema = new Schema<IBeforeYouBuyLog>(
  {
    request_id: { type: String, required: true, unique: true, index: true },
    user_id: { type: String, required: true, index: true },
    latency_ms: { type: Number, required: true },
    tokens_used: {
      prompt_tokens: { type: Number, default: 0 },
      completion_tokens: { type: Number, default: 0 },
      total_tokens: { type: Number, default: 0 },
    },
    verdict: { type: String, required: true, index: true },
    hallucinated_ids_caught: { type: [String], default: [] },
    similarity_max: { type: Number, default: 0 },
    retrieved_items_count: { type: Number, default: 0 },
    valid_matches_count: { type: Number, default: 0 },
    llm_retries: { type: Number, default: 0 },
    fallback_used: { type: Boolean, default: false },
  },
  { timestamps: true }
);

export const BeforeYouBuyLog = model<IBeforeYouBuyLog>(
  'BeforeYouBuyLog',
  BeforeYouBuyLogSchema
);

const MAX_IN_MEMORY_LOGS = 200;
const inMemoryEvaluationLogs: BeforeYouBuyObservabilityRecord[] = [];

export async function recordObservabilityLog(
  entry: BeforeYouBuyObservabilityRecord,
  options?: { persistToDb?: boolean; silentConsole?: boolean }
): Promise<void> {
  inMemoryEvaluationLogs.unshift(entry);
  if (inMemoryEvaluationLogs.length > MAX_IN_MEMORY_LOGS) {
    inMemoryEvaluationLogs.length = MAX_IN_MEMORY_LOGS;
  }

  if (!options?.silentConsole) {
    console.info('[BeforeYouBuy Observability]', JSON.stringify(entry));
  }

  if (options?.persistToDb !== false && mongoose.connection.readyState === 1) {
    try {
      await BeforeYouBuyLog.create({
        request_id: entry.request_id,
        user_id: entry.user_id,
        latency_ms: entry.latency_ms,
        tokens_used: entry.tokens_used,
        verdict: entry.verdict,
        hallucinated_ids_caught: entry.hallucinated_ids_caught,
        similarity_max: entry.similarity_max,
        retrieved_items_count: entry.retrieved_items_count,
        valid_matches_count: entry.valid_matches_count,
        llm_retries: entry.llm_retries,
        fallback_used: entry.fallback_used,
      });
    } catch (err) {
      console.warn('[BeforeYouBuyLog DB Warning]:', err);
    }
  }
}

export async function getRecentObservabilityLogs(
  userId?: string,
  limit = 20
): Promise<BeforeYouBuyObservabilityRecord[]> {
  if (mongoose.connection.readyState === 1) {
    try {
      const query = userId ? { user_id: userId } : {};
      const docs = await BeforeYouBuyLog.find(query)
        .sort({ createdAt: -1 })
        .limit(limit)
        .lean();
      return docs.map((d: any) => ({
        request_id: d.request_id,
        user_id: d.user_id,
        latency_ms: d.latency_ms,
        tokens_used: d.tokens_used,
        verdict: d.verdict as BeforeYouBuyObservabilityRecord['verdict'],
        hallucinated_ids_caught: d.hallucinated_ids_caught || [],
        similarity_max: d.similarity_max || 0,
        retrieved_items_count: d.retrieved_items_count || 0,
        valid_matches_count: d.valid_matches_count || 0,
        llm_retries: d.llm_retries || 0,
        fallback_used: Boolean(d.fallback_used),
        timestamp: d.createdAt ? new Date(d.createdAt).toISOString() : new Date().toISOString(),
      }));
    } catch {}
  }

  const filtered = userId
    ? inMemoryEvaluationLogs.filter((l) => l.user_id === userId)
    : inMemoryEvaluationLogs;
  return filtered.slice(0, limit);
}
