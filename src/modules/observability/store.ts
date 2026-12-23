import Redis from "ioredis";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface StructuredLogEntry {
  level: LogLevel;
  time: string;
  service: string;
  id: string;
  submissionId?: string;
  traceId?: string;
  msg: string;
  attrs?: Record<string, unknown>;
}

export interface TraceSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  submissionId: string;
  service: string;
  name: string;
  startedAt: string;
  durationMs: number;
  status: "ok" | "error";
  attrs?: Record<string, unknown>;
}

export interface AlertEvent {
  id: string;
  alertName: string;
  sloName: string;
  severity: "warning" | "critical";
  firedAt: string;
  observedValue: number;
  threshold: number;
  message: string;
  submissionId?: string;
}

export interface MetricEvent {
  kind: "http" | "judge" | "model" | "review";
  time: string;
  attrs: Record<string, unknown>;
}

export interface ObservabilityStore {
  appendLog(entry: StructuredLogEntry): Promise<void>;
  queryLogs(filter: {
    id?: string;
    service?: string;
    limit?: number;
  }): Promise<StructuredLogEntry[]>;
  appendSpan(span: TraceSpan): Promise<void>;
  getTraceBySubmission(submissionId: string): Promise<TraceSpan[]>;
  appendAlert(alert: AlertEvent): Promise<void>;
  listAlerts(limit?: number): Promise<AlertEvent[]>;
  appendMetric(event: MetricEvent): Promise<void>;
  listMetrics(limit?: number): Promise<MetricEvent[]>;
}

export class InMemoryObservabilityStore implements ObservabilityStore {
  private readonly logs: StructuredLogEntry[] = [];
  private readonly spans: TraceSpan[] = [];
  private readonly alerts: AlertEvent[] = [];
  private readonly metrics: MetricEvent[] = [];

  constructor(private readonly maxItems = 5000) {}

  async appendLog(entry: StructuredLogEntry): Promise<void> {
    this.logs.push(entry);
    if (this.logs.length > this.maxItems) this.logs.shift();
  }

  async queryLogs(filter: {
    id?: string;
    service?: string;
    limit?: number;
  }): Promise<StructuredLogEntry[]> {
    const limit = filter.limit ?? 200;
    const filtered = this.logs.filter((entry) => {
      if (
        filter.id &&
        entry.id !== filter.id &&
        entry.submissionId !== filter.id &&
        entry.traceId !== filter.id
      ) {
        return false;
      }
      if (filter.service && entry.service !== filter.service) return false;
      return true;
    });
    return filtered.slice(-limit);
  }

  async appendSpan(span: TraceSpan): Promise<void> {
    this.spans.push(span);
    if (this.spans.length > this.maxItems) this.spans.shift();
  }

  async getTraceBySubmission(submissionId: string): Promise<TraceSpan[]> {
    return this.spans
      .filter(
        (s) => s.submissionId === submissionId || s.traceId === submissionId,
      )
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  }

  async appendAlert(alert: AlertEvent): Promise<void> {
    this.alerts.push(alert);
    if (this.alerts.length > 500) this.alerts.shift();
  }

  async listAlerts(limit = 100): Promise<AlertEvent[]> {
    return this.alerts.slice(-limit).reverse();
  }

  async appendMetric(event: MetricEvent): Promise<void> {
    this.metrics.push(event);
    if (this.metrics.length > this.maxItems) this.metrics.shift();
  }

  async listMetrics(limit = 5000): Promise<MetricEvent[]> {
    return this.metrics.slice(-limit);
  }
}

export class RedisObservabilityStore implements ObservabilityStore {
  private readonly redis: Redis;
  private readonly fallback = new InMemoryObservabilityStore();

  constructor(redisUrl: string) {
    this.redis = new Redis(redisUrl, {
      maxRetriesPerRequest: 1,
      lazyConnect: true,
      enableOfflineQueue: false,
    });
    this.redis.on("error", () => {
      // Fall back silently to in-memory store if Redis is temporarily unreachable.
    });
  }

  private async ensureConnected(): Promise<boolean> {
    if (this.redis.status === "ready") return true;
    try {
      await this.redis.connect();
      return true;
    } catch {
      return false;
    }
  }

  async appendLog(entry: StructuredLogEntry): Promise<void> {
    await this.fallback.appendLog(entry);
    if (!(await this.ensureConnected())) return;
    try {
      const payload = JSON.stringify(entry);
      const pipe = this.redis.pipeline();
      pipe.lpush("obs:logs", payload);
      pipe.ltrim("obs:logs", 0, 4999);
      if (entry.submissionId) {
        pipe.lpush(`obs:logs:sub:${entry.submissionId}`, payload);
        pipe.ltrim(`obs:logs:sub:${entry.submissionId}`, 0, 499);
        pipe.expire(`obs:logs:sub:${entry.submissionId}`, 7 * 86400);
      }
      await pipe.exec();
    } catch {
      // Already stored in fallback.
    }
  }

  async queryLogs(filter: {
    id?: string;
    service?: string;
    limit?: number;
  }): Promise<StructuredLogEntry[]> {
    const limit = filter.limit ?? 200;
    if (await this.ensureConnected()) {
      try {
        const key = filter.id ? `obs:logs:sub:${filter.id}` : "obs:logs";
        const raw = await this.redis.lrange(key, 0, limit - 1);
        if (raw.length > 0) {
          const parsed = raw
            .map((item) => JSON.parse(item) as StructuredLogEntry)
            .filter((e) => !filter.service || e.service === filter.service)
            .reverse();
          return parsed;
        }
      } catch {
        // Fall through to fallback.
      }
    }
    return this.fallback.queryLogs(filter);
  }

  async appendSpan(span: TraceSpan): Promise<void> {
    await this.fallback.appendSpan(span);
    if (!(await this.ensureConnected())) return;
    try {
      const payload = JSON.stringify(span);
      const pipe = this.redis.pipeline();
      pipe.rpush(`obs:trace:${span.submissionId}`, payload);
      pipe.expire(`obs:trace:${span.submissionId}`, 7 * 86400);
      await pipe.exec();
    } catch {
      // Already stored in fallback.
    }
  }

  async getTraceBySubmission(submissionId: string): Promise<TraceSpan[]> {
    if (await this.ensureConnected()) {
      try {
        const raw = await this.redis.lrange(`obs:trace:${submissionId}`, 0, -1);
        if (raw.length > 0) {
          return raw
            .map((item) => JSON.parse(item) as TraceSpan)
            .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
        }
      } catch {
        // Fall through to fallback.
      }
    }
    return this.fallback.getTraceBySubmission(submissionId);
  }

  async appendAlert(alert: AlertEvent): Promise<void> {
    await this.fallback.appendAlert(alert);
    if (!(await this.ensureConnected())) return;
    try {
      const pipe = this.redis.pipeline();
      pipe.lpush("obs:alerts", JSON.stringify(alert));
      pipe.ltrim("obs:alerts", 0, 499);
      await pipe.exec();
    } catch {
      // Already stored in fallback.
    }
  }

  async listAlerts(limit = 100): Promise<AlertEvent[]> {
    if (await this.ensureConnected()) {
      try {
        const raw = await this.redis.lrange("obs:alerts", 0, limit - 1);
        if (raw.length > 0) {
          return raw.map((item) => JSON.parse(item) as AlertEvent);
        }
      } catch {
        // Fall through to fallback.
      }
    }
    return this.fallback.listAlerts(limit);
  }

  async appendMetric(event: MetricEvent): Promise<void> {
    await this.fallback.appendMetric(event);
    if (!(await this.ensureConnected())) return;
    try {
      const pipe = this.redis.pipeline();
      pipe.lpush("obs:metrics", JSON.stringify(event));
      pipe.ltrim("obs:metrics", 0, 4999);
      await pipe.exec();
    } catch {
      // Already stored in fallback.
    }
  }

  async listMetrics(limit = 5000): Promise<MetricEvent[]> {
    if (await this.ensureConnected()) {
      try {
        const raw = await this.redis.lrange("obs:metrics", 0, limit - 1);
        if (raw.length > 0) {
          return raw.map((item) => JSON.parse(item) as MetricEvent).reverse();
        }
      } catch {
        // Fall through to fallback.
      }
    }
    return this.fallback.listMetrics(limit);
  }

  async close(): Promise<void> {
    this.redis.disconnect();
  }
}
