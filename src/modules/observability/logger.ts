import { randomUUID } from "node:crypto";
import type { LogLevel, ObservabilityStore, StructuredLogEntry } from "./store";

const SENSITIVE_KEY_PATTERN =
  /api[_-]?key|secret|password|authorization|token|prompt|sourcecode|source_code|studentname|student_name|email|x-goog-api-key/i;

function scrubString(value: string, forbiddenSecrets: string[]): string {
  let out = value
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, "[REDACTED_API_KEY]");
  for (const secret of forbiddenSecrets) {
    if (secret && secret.length >= 6) {
      out = out.split(secret).join("[REDACTED_SECRET]");
    }
  }
  return out;
}

export function sanitizeLogAttrs(
  attrs: Record<string, unknown> | undefined,
  forbiddenSecrets: string[] = [],
): Record<string, unknown> | undefined {
  if (!attrs) return undefined;
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      clean[key] = "[REDACTED]";
      continue;
    }
    if (typeof value === "string") {
      clean[key] = scrubString(value, forbiddenSecrets);
    } else if (
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value)
    ) {
      clean[key] = sanitizeLogAttrs(
        value as Record<string, unknown>,
        forbiddenSecrets,
      );
    } else {
      clean[key] = value;
    }
  }
  return clean;
}

export class StructuredLogger {
  constructor(
    private readonly service: string,
    private readonly store: ObservabilityStore,
    private readonly options: {
      writeStdout?: boolean;
      getSecrets?: () => string[];
    } = {},
  ) {}

  log(
    level: LogLevel,
    msg: string,
    context?: {
      id?: string;
      submissionId?: string;
      traceId?: string;
      attrs?: Record<string, unknown>;
    },
  ): StructuredLogEntry {
    const secrets = this.options.getSecrets
      ? this.options.getSecrets()
      : [
          process.env.GEMINI_API_KEY ?? "",
          process.env.JWT_ACCESS_TOKEN ?? "",
          process.env.JWT_REFRESH_TOKEN ?? "",
        ].filter(Boolean);

    const entry: StructuredLogEntry = {
      level,
      time: new Date().toISOString(),
      service: this.service,
      id: context?.submissionId ?? context?.id ?? randomUUID(),
      ...(context?.submissionId ? { submissionId: context.submissionId } : {}),
      ...(context?.traceId ? { traceId: context.traceId } : {}),
      msg: scrubString(msg, secrets),
      ...(context?.attrs
        ? { attrs: sanitizeLogAttrs(context.attrs, secrets) }
        : {}),
    };

    if (this.options.writeStdout !== false) {
      const line = JSON.stringify(entry);
      if (level === "error") console.error(line);
      else if (level === "warn") console.warn(line);
      else console.info(line);
    }

    void this.store.appendLog(entry);
    return entry;
  }

  info(
    msg: string,
    context?: Parameters<StructuredLogger["log"]>[2],
  ): StructuredLogEntry {
    return this.log("info", msg, context);
  }

  warn(
    msg: string,
    context?: Parameters<StructuredLogger["log"]>[2],
  ): StructuredLogEntry {
    return this.log("warn", msg, context);
  }

  error(
    msg: string,
    context?: Parameters<StructuredLogger["log"]>[2],
  ): StructuredLogEntry {
    return this.log("error", msg, context);
  }
}
