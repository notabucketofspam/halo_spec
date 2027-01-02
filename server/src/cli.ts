import {
  ALL_LOG_TOPICS,
  DEFAULT_DEBUG_TOPICS,
  DEFAULT_VERBOSE_TOPICS,
  LOG_LEVEL_VALUES,
  parseLogLevel,
  parseLogTopics,
  type LogLevel,
  type LogTopic,
} from "./logger.js";
import { DEFAULT_SERVER_INFO } from "./net/qr2.js";

export interface CliArgs {
  port: number;
  name: string;
  public: boolean;
  checksumOverride?: number;
  password: string;
  gamever: string;
  verbose: boolean;
  trace: boolean;
  logLevel: LogLevel;
  logTopics: Set<LogTopic>;
  snapshotSteps: number;
  debugSpawn: boolean;
  help: boolean;
}

export function parseCliArgs(argv: string[]): CliArgs {
  let port = 2302;
  let name = DEFAULT_SERVER_INFO.hostname;
  let isPublic = false;
  let checksumOverride: number | undefined;
  let password = "";
  let gamever = DEFAULT_SERVER_INFO.gamever;
  let verbose = false;
  let trace = false;
  let explicitLogLevel: LogLevel | undefined;
  let hasExplicitTopics = false;
  const explicitTopics = new Set<LogTopic>();
  let snapshotSteps = 7;
  let debugSpawn = false;
  let help = false;

  const addTopicsCsv = (csv: string): void => {
    hasExplicitTopics = true;
    for (const topic of parseLogTopics(csv)) {
      explicitTopics.add(topic);
    }
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if ((arg === "--port" || arg === "-port") && i + 1 < argv.length) {
      const parsed = Number.parseInt(argv[i + 1], 10);
      if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) {
        port = parsed;
      }
      i++;
    } else if (arg.startsWith("--port=")) {
      const parsed = Number.parseInt(arg.slice("--port=".length), 10);
      if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) {
        port = parsed;
      }
    } else if (arg === "--name" && i + 1 < argv.length) {
      name = argv[i + 1];
      i++;
    } else if (arg.startsWith("--name=")) {
      name = arg.slice("--name=".length);
    } else if (arg === "--public") {
      isPublic = true;
    } else if (arg === "--checksum" && i + 1 < argv.length) {
      const parsed = Number.parseInt(argv[i + 1], 0);
      if (Number.isFinite(parsed)) {
        checksumOverride = parsed >>> 0;
      }
      i++;
    } else if (arg.startsWith("--checksum=")) {
      const parsed = Number.parseInt(arg.slice("--checksum=".length), 0);
      if (Number.isFinite(parsed)) {
        checksumOverride = parsed >>> 0;
      }
    } else if (arg === "--password" && i + 1 < argv.length) {
      password = argv[i + 1];
      i++;
    } else if (arg.startsWith("--password=")) {
      password = arg.slice("--password=".length);
    } else if (arg === "--gamever" && i + 1 < argv.length) {
      gamever = argv[i + 1];
      i++;
    } else if (arg.startsWith("--gamever=")) {
      gamever = arg.slice("--gamever=".length);
    } else if (arg === "--verbose" || arg === "-verbose" || arg === "-v") {
      verbose = true;
    } else if (arg === "--trace") {
      trace = true;
    } else if (arg === "--log-level" && i + 1 < argv.length) {
      const parsed = parseLogLevel(argv[i + 1]);
      if (parsed) {
        explicitLogLevel = parsed;
      }
      i++;
    } else if (arg.startsWith("--log-level=")) {
      const parsed = parseLogLevel(arg.slice("--log-level=".length));
      if (parsed) {
        explicitLogLevel = parsed;
      }
    } else if ((arg === "--log-topics" || arg === "--debug") && i + 1 < argv.length) {
      addTopicsCsv(argv[i + 1]);
      i++;
    } else if (arg.startsWith("--log-topics=")) {
      addTopicsCsv(arg.slice("--log-topics=".length));
    } else if (arg.startsWith("--debug=")) {
      addTopicsCsv(arg.slice("--debug=".length));
    } else if (arg === "--debug-spawn") {
      debugSpawn = true;
    } else if (arg === "--snapshot-steps" && i + 1 < argv.length) {
      const parsed = Number.parseInt(argv[i + 1], 10);
      if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 7) {
        snapshotSteps = parsed;
      }
      i++;
    } else if (arg.startsWith("--snapshot-steps=")) {
      const parsed = Number.parseInt(arg.slice("--snapshot-steps=".length), 10);
      if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 7) {
        snapshotSteps = parsed;
      }
    }
  }

  let logLevel: LogLevel = explicitLogLevel ?? "info";
  if (trace && LOG_LEVEL_VALUES[logLevel] < LOG_LEVEL_VALUES.trace) {
    logLevel = "trace";
  } else if (verbose && LOG_LEVEL_VALUES[logLevel] < LOG_LEVEL_VALUES.debug) {
    logLevel = "debug";
  }
  if (hasExplicitTopics && logLevel === "info") {
    logLevel = "debug";
  }

  const logTopics = new Set<LogTopic>();
  if (hasExplicitTopics) {
    for (const topic of explicitTopics) {
      logTopics.add(topic);
    }
  } else if (trace || logLevel === "trace") {
    for (const topic of ALL_LOG_TOPICS) {
      logTopics.add(topic);
    }
  } else if (verbose) {
    for (const topic of DEFAULT_VERBOSE_TOPICS) {
      logTopics.add(topic);
    }
  } else if (logLevel === "debug") {
    for (const topic of DEFAULT_DEBUG_TOPICS) {
      logTopics.add(topic);
    }
  }

  return {
    port,
    name,
    public: isPublic,
    checksumOverride,
    password,
    gamever,
    verbose,
    trace,
    logLevel,
    logTopics,
    snapshotSteps,
    debugSpawn,
    help,
  };
}

export function formatCliHelp(): string {
  return [
    "Halo CE Dedicated Server",
    "",
    "Usage: npm run dev -- [options]",
    "",
    "Server Options:",
    "  --port <1-65535>           UDP port to listen on (default: 2302)",
    `  --name <hostname>          Server display name in browser (default: ${DEFAULT_SERVER_INFO.hostname})`,
    "  --public                   Send heartbeats to Halo CE 1.10 master server (default: off)",
    "  --password <str>           Optional server join password",
    "  --checksum <hex|dec>       Override map checksum",
    `  --gamever <str>            Override GameSpy gamever (default: ${DEFAULT_SERVER_INFO.gamever})`,
    "  --snapshot-steps <0-7>     Initial world snapshot stages to send (default: 7)",
    "  --debug-spawn              Spawn players at debug spawn point",
    "  -h, --help                 Show this help message and exit",
    "",
    "Logging Options:",
    "  --log-level <level>        Log level: error|warn|info|debug|trace (default: info)",
    "  --log-topics <csv>         Comma-separated debug topics (alias: --debug <csv>);",
    "                             automatically bumps level from info to debug",
    "  -v, --verbose              Shorthand for --log-level debug --log-topics lifecycle,combat,sync,vehicle",
    "  --trace                    Shorthand for --log-level trace --log-topics all (includes GT2/hex wire dumps)",
    "",
    "Available Log Topics:",
    "  lifecycle   Server startup, join/handshake, snapshot summary, disconnects, map rotation",
    "  combat      Damage, deaths, respawns, reloads (0x2b-0x2e), grenades (0x1e/0x30), pickups/swaps",
    "  input       Incoming 0x0d client inputs",
    "  sync        0x23 on-foot position updates and 0x26/0x29 remote updates",
    "  vehicle     0x24, 0x05, 0x28/0x2a, vehicle enter/exit, and driver 0x0d inputs",
    "  net         High-level Channel 0 / Channel 1 / QR1 / QR2 message summaries (no raw hex)",
    "  wire        Low-level GT2 transport lines, 0x64 ACKs, 0x66/0x67 pings, CRC32, raw hex payloads",
    "  all         Enable all topics",
    "",
    "Examples:",
    "  npm run dev -- --verbose",
    "  npm run dev -- --log-topics vehicle,input",
    "  npm run dev -- --log-topics wire",
    "  npm run dev -- --trace",
    "  npm run dev -- --log-level warn",
  ].join("\n");
}
