import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatCliHelp, parseCliArgs } from "../src/cli.js";
import {
  ALL_LOG_TOPICS,
  DEFAULT_VERBOSE_TOPICS,
  createLogger,
  type LogSink,
} from "../src/logger.js";
import {
  GT2_CTRL_ACK,
  GT2_MAGIC_0,
  GT2_MAGIC_1,
  Gt2PeerSession,
} from "../src/net/gt2.js";

function createCaptureSink(): {
  lines: string[];
  warns: string[];
  errors: string[];
  sink: LogSink;
} {
  const lines: string[] = [];
  const warns: string[] = [];
  const errors: string[] = [];
  return {
    lines,
    warns,
    errors,
    sink: {
      log(line: string) {
        lines.push(line);
      },
      warn(line: string) {
        warns.push(line);
      },
      error(line: string) {
        errors.push(line);
      },
    },
  };
}

describe("CLI logging flags", () => {
  it("defaults to info level with no debug topics", () => {
    const cli = parseCliArgs([]);
    assert.equal(cli.logLevel, "info");
    assert.equal(cli.verbose, false);
    assert.equal(cli.trace, false);
    assert.equal(cli.help, false);
    assert.equal(cli.logTopics.size, 0);
  });

  it("maps --verbose and -v to debug level with lifecycle,combat,sync,vehicle (no wire)", () => {
    for (const flag of ["--verbose", "-verbose", "-v"]) {
      const cli = parseCliArgs([flag]);
      assert.equal(cli.verbose, true);
      assert.equal(cli.logLevel, "debug");
      assert.deepEqual(
        [...cli.logTopics].sort(),
        [...DEFAULT_VERBOSE_TOPICS].sort(),
      );
      assert.equal(cli.logTopics.has("wire"), false);
    }
  });

  it("maps --trace to trace level with all topics including wire", () => {
    const cli = parseCliArgs(["--trace"]);
    assert.equal(cli.trace, true);
    assert.equal(cli.logLevel, "trace");
    assert.deepEqual([...cli.logTopics].sort(), [...ALL_LOG_TOPICS].sort());
    assert.equal(cli.logTopics.has("wire"), true);
  });

  it("parses --log-level <level> and --log-level=<level>", () => {
    assert.equal(parseCliArgs(["--log-level", "error"]).logLevel, "error");
    assert.equal(parseCliArgs(["--log-level=warn"]).logLevel, "warn");
    assert.equal(parseCliArgs(["--log-level", "info"]).logLevel, "info");
    const dbg = parseCliArgs(["--log-level", "debug"]);
    assert.equal(dbg.logLevel, "debug");
    assert.equal(dbg.logTopics.has("wire"), false);
    assert.equal(dbg.logTopics.has("vehicle"), true);
    const trc = parseCliArgs(["--log-level=trace"]);
    assert.equal(trc.logLevel, "trace");
    assert.equal(trc.logTopics.has("wire"), true);
  });

  it("parses --log-topics and --debug csv and bumps info level to debug", () => {
    for (const argv of [
      ["--log-topics", "vehicle,input"],
      ["--log-topics=vehicle,input"],
      ["--debug", "vehicle,input"],
      ["--debug=vehicle,input"],
    ]) {
      const cli = parseCliArgs(argv);
      assert.equal(cli.logLevel, "debug");
      assert.deepEqual([...cli.logTopics].sort(), ["input", "vehicle"]);
    }

    const allCli = parseCliArgs(["--log-topics", "all"]);
    assert.equal(allCli.logLevel, "debug");
    assert.deepEqual([...allCli.logTopics].sort(), [...ALL_LOG_TOPICS].sort());
  });

  it("supports --help and documents the new logging flags", () => {
    assert.equal(parseCliArgs(["--help"]).help, true);
    assert.equal(parseCliArgs(["-h"]).help, true);
    const help = formatCliHelp();
    assert.match(help, /--log-level/);
    assert.match(help, /--log-topics/);
    assert.match(help, /--verbose/);
    assert.match(help, /--trace/);
    assert.match(help, /vehicle,input/);
  });
});

describe("Logger level and topic filtering", () => {
  it("suppresses wire logs under --verbose and emits them under --trace or --log-topics wire", () => {
    const verboseCli = parseCliArgs(["--verbose"]);
    const verboseCap = createCaptureSink();
    const verboseLogger = createLogger({
      level: verboseCli.logLevel,
      topics: verboseCli.logTopics,
      getTick: () => 42,
      sink: verboseCap.sink,
    });
    verboseLogger.debug("wire", "[->] 127.0.0.1:2302 len=12 GT2");
    verboseLogger.debug("vehicle", "[0x24 ->] slot=0 seq=1");
    assert.equal(verboseCap.lines.length, 1);
    assert.equal(verboseCap.lines[0], "[t=42][vehicle] [0x24 ->] slot=0 seq=1");

    const traceCli = parseCliArgs(["--trace"]);
    const traceCap = createCaptureSink();
    const traceLogger = createLogger({
      level: traceCli.logLevel,
      topics: traceCli.logTopics,
      getTick: () => 99,
      sink: traceCap.sink,
    });
    traceLogger.debug("wire", "[->] 127.0.0.1:2302 len=12 GT2");
    assert.equal(traceCap.lines.length, 1);
    assert.equal(traceCap.lines[0], "[t=99][wire] [->] 127.0.0.1:2302 len=12 GT2");

    const wireCli = parseCliArgs(["--log-topics", "wire"]);
    const wireCap = createCaptureSink();
    const wireLogger = createLogger({
      level: wireCli.logLevel,
      topics: wireCli.logTopics,
      getTick: () => 7,
      sink: wireCap.sink,
    });
    wireLogger.debug("wire", "[<-] 127.0.0.1:2302 len=5 GT2 msg_type=0x64");
    wireLogger.debug("vehicle", "should be filtered out");
    assert.equal(wireCap.lines.length, 1);
    assert.equal(wireCap.lines[0], "[t=7][wire] [<-] 127.0.0.1:2302 len=5 GT2 msg_type=0x64");
  });

  it("enforces error/warn/info level thresholds", () => {
    const cap = createCaptureSink();
    const logger = createLogger({ level: "warn", sink: cap.sink });
    logger.info("lifecycle", "startup");
    logger.warn("lifecycle", "reject");
    logger.error("lifecycle", "socket error");
    assert.equal(cap.lines.length, 0);
    assert.deepEqual(cap.warns, ["[WARN][lifecycle] reject"]);
    assert.deepEqual(cap.errors, ["[ERROR][lifecycle] socket error"]);
  });

  it("routes Gt2PeerSession wire logs only when wire topic is enabled", () => {
    const ackPkt = Buffer.from([GT2_MAGIC_0, GT2_MAGIC_1, GT2_CTRL_ACK, 0x00, 0x01]);

    const verboseCli = parseCliArgs(["--verbose"]);
    const verboseCap = createCaptureSink();
    const verboseLogger = createLogger({
      level: verboseCli.logLevel,
      topics: verboseCli.logTopics,
      getTick: () => 10,
      sink: verboseCap.sink,
    });
    const peerVerbose = new Gt2PeerSession("127.0.0.1:5000", {
      verbose: verboseLogger.isEnabled("debug", "wire"),
      onLog: (line) => verboseLogger.debug("wire", line),
      send: () => {},
    });
    peerVerbose.handleControlOrHandshake(ackPkt);
    assert.equal(verboseCap.lines.length, 0);

    const wireCli = parseCliArgs(["--log-topics", "wire"]);
    const wireCap = createCaptureSink();
    const wireLogger = createLogger({
      level: wireCli.logLevel,
      topics: wireCli.logTopics,
      getTick: () => 10,
      sink: wireCap.sink,
    });
    const peerWire = new Gt2PeerSession("127.0.0.1:5000", {
      verbose: wireLogger.isEnabled("debug", "wire"),
      onLog: (line) => wireLogger.debug("wire", line),
      send: () => {},
    });
    peerWire.handleControlOrHandshake(ackPkt);
    assert.equal(wireCap.lines.length, 1);
    assert.match(wireCap.lines[0], /^\[t=10\]\[wire\] \[<-\] 127\.0\.0\.1:5000 .*0x64/);
  });
});
