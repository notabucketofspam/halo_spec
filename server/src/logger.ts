export type LogLevel = "error" | "warn" | "info" | "debug" | "trace";

export const LOG_LEVEL_VALUES: Readonly<Record<LogLevel, number>> = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3,
  trace: 4,
};

export type LogTopic =
  | "lifecycle"
  | "combat"
  | "input"
  | "sync"
  | "vehicle"
  | "net"
  | "wire";

export const ALL_LOG_TOPICS: readonly LogTopic[] = [
  "lifecycle",
  "combat",
  "input",
  "sync",
  "vehicle",
  "net",
  "wire",
];

export const DEFAULT_VERBOSE_TOPICS: readonly LogTopic[] = [
  "lifecycle",
  "combat",
  "sync",
  "vehicle",
];

export const DEFAULT_DEBUG_TOPICS: readonly LogTopic[] = [
  "lifecycle",
  "combat",
  "input",
  "sync",
  "vehicle",
  "net",
];

const LOG_TOPIC_SET = new Set<string>(ALL_LOG_TOPICS);

export function parseLogLevel(raw: string): LogLevel | undefined {
  const normalized = raw.trim().toLowerCase();
  if (normalized in LOG_LEVEL_VALUES) {
    return normalized as LogLevel;
  }
  return undefined;
}

export function parseLogTopics(csv: string): Set<LogTopic> {
  const topics = new Set<LogTopic>();
  for (const rawPart of csv.split(",")) {
    const part = rawPart.trim().toLowerCase();
    if (!part) {
      continue;
    }
    if (part === "all" || part === "*") {
      for (const topic of ALL_LOG_TOPICS) {
        topics.add(topic);
      }
      continue;
    }
    if (LOG_TOPIC_SET.has(part)) {
      topics.add(part as LogTopic);
    }
  }
  return topics;
}

export interface LogSink {
  log(line: string): void;
  warn?(line: string): void;
  error?(line: string): void;
}

export interface LoggerOptions {
  level?: LogLevel;
  topics?: Iterable<LogTopic>;
  getTick?: () => number;
  sink?: LogSink;
}

export class Logger {
  private readonly levelValue: number;
  readonly level: LogLevel;
  readonly topics: ReadonlySet<LogTopic>;
  private readonly getTick?: () => number;
  private readonly sink: LogSink;

  constructor(options: LoggerOptions = {}) {
    this.level = options.level ?? "info";
    this.levelValue = LOG_LEVEL_VALUES[this.level];
    this.topics = new Set<LogTopic>(options.topics ?? []);
    this.getTick = options.getTick;
    this.sink = options.sink ?? console;
  }

  isEnabled(level: LogLevel, topic?: LogTopic): boolean {
    const reqValue = LOG_LEVEL_VALUES[level];
    if (reqValue > this.levelValue) {
      return false;
    }
    if (reqValue >= LOG_LEVEL_VALUES.debug && topic !== undefined) {
      return this.topics.has(topic);
    }
    return true;
  }

  error(topic: LogTopic, message: string): void {
    if (!this.isEnabled("error", topic)) {
      return;
    }
    const line = `[ERROR][${topic}] ${message}`;
    (this.sink.error ?? this.sink.log)(line);
  }

  warn(topic: LogTopic, message: string): void {
    if (!this.isEnabled("warn", topic)) {
      return;
    }
    const line = `[WARN][${topic}] ${message}`;
    (this.sink.warn ?? this.sink.log)(line);
  }

  info(topic: LogTopic, message: string): void {
    if (!this.isEnabled("info", topic)) {
      return;
    }
    this.sink.log(`[${topic}] ${message}`);
  }

  debug(topic: LogTopic, message: string, tick?: number): void {
    if (!this.isEnabled("debug", topic)) {
      return;
    }
    this.sink.log(this.formatDebugLine(topic, message, tick));
  }

  trace(topic: LogTopic, message: string, tick?: number): void {
    if (!this.isEnabled("trace", topic)) {
      return;
    }
    this.sink.log(this.formatDebugLine(topic, message, tick));
  }

  private formatDebugLine(topic: LogTopic, message: string, tick?: number): string {
    const resolvedTick = tick ?? this.getTick?.();
    if (resolvedTick !== undefined) {
      return `[t=${resolvedTick}][${topic}] ${message}`;
    }
    return `[${topic}] ${message}`;
  }
}

export function createLogger(options?: LoggerOptions): Logger {
  return new Logger(options);
}
