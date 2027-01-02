// GameSpy QR2 (Query & Reporting v2) responder for Halo CE.

export const QR2_MAGIC_0 = 0xfe;
export const QR2_MAGIC_1 = 0xfd;

export const QR2_PACKET_QUERY = 0x00;
export const QR2_PACKET_CHALLENGE = 0x01;
export const QR2_PACKET_ECHO = 0x02;
export const QR2_PACKET_HEARTBEAT = 0x03;
export const QR2_PACKET_ADDERROR = 0x04;
export const QR2_PACKET_ECHO_RESPONSE = 0x05;
export const QR2_PACKET_KEEPALIVE = 0x08;

export interface Qr2ServerInfo {
  hostname: string;
  gamever: string;
  hostport: number;
  mapname: string;
  gametype: string;
  gamevariant: string;
  numplayers: number;
  maxplayers: number;
  gamemode: string;
  teamplay: number;
  fraglimit: number;
  password: number;
  dedicated: number;
  game_classic: number;
  player_flags?: string;
  game_flags?: number;
}

export interface Qr2PlayerEntry {
  name: string;
  score?: number;
  ping?: number;
  team?: number;
}

export interface Qr2TeamEntry {
  name: string;
  score?: number;
}

export const DEFAULT_SERVER_INFO: Qr2ServerInfo = {
  hostname: "HALO SERVER",
  gamever: "01.00.10.0621",
  hostport: 2302,
  mapname: "bloodgulch",
  gametype: "Slayer",
  gamevariant: "Slayer",
  numplayers: 0,
  maxplayers: 16,
  gamemode: "openplaying",
  teamplay: 0,
  fraglimit: 25,
  password: 0,
  dedicated: 1,
  game_classic: 0,
};

const DEFAULT_QR2_PLAYER_FLAGS = "1128271876,2";
const DEFAULT_QR2_GAME_FLAGS = 26;

// Retail haloceded.exe:0x005711b8 (standard GameSpy QR2 keys 1..29) +
// haloceded.exe:FUN_00528060 (Halo CE custom keys 0x33..0x36).
const FULL_QUERY_SERVER_KEYS: ReadonlyArray<readonly [number, keyof Qr2ServerInfo]> = [
  [0x01, "hostname"],
  [0x03, "gamever"],
  [0x04, "hostport"],
  [0x05, "mapname"],
  [0x06, "gametype"],
  [0x07, "gamevariant"],
  [0x08, "numplayers"],
  [0x0a, "maxplayers"],
  [0x0b, "gamemode"],
  [0x0c, "teamplay"],
  [0x0d, "fraglimit"],
  [0x13, "password"],
  [0x33, "dedicated"],
  [0x36, "game_classic"],
];

const PLAYER_FULL_KEYS: ReadonlyArray<readonly [number, string]> = [
  [0x15, "player_"],
  [0x16, "score_"],
  [0x18, "ping_"],
  [0x19, "team_"],
];

const TEAM_FULL_KEYS: ReadonlyArray<readonly [number, string]> = [
  [0x1c, "team_t"],
  [0x1d, "score_t"],
];

function writeCString(chunks: Buffer[], str: string): void {
  chunks.push(Buffer.from(str, "ascii"), Buffer.from([0x00]));
}

function writeUInt16BE(chunks: Buffer[], value: number): void {
  const b = Buffer.allocUnsafe(2);
  b.writeUInt16BE(value & 0xffff, 0);
  chunks.push(b);
}

// Retail haloceded.exe:FUN_00529940 server_key_callback
function getServerKeyValue(keyId: number, info: Qr2ServerInfo): string {
  switch (keyId) {
    case 0x01:
      return info.hostname;
    case 0x03:
      return info.gamever;
    case 0x04:
      return String(info.hostport);
    case 0x05:
      return info.mapname;
    case 0x06:
      return info.gametype;
    case 0x07:
      return info.gamevariant;
    case 0x08:
      return String(info.numplayers);
    case 0x0a:
      return String(info.maxplayers);
    case 0x0b:
      return info.gamemode;
    case 0x0c:
      return String(info.teamplay);
    case 0x0d:
      return String(info.fraglimit);
    case 0x13:
      return String(info.password);
    case 0x33:
      return String(info.dedicated);
    case 0x34:
      return info.player_flags ?? DEFAULT_QR2_PLAYER_FLAGS;
    case 0x35:
      return String(info.game_flags ?? DEFAULT_QR2_GAME_FLAGS);
    case 0x36:
      return String(info.game_classic);
    default:
      return "";
  }
}

// Retail haloceded.exe:FUN_00529d00 player_key_callback
function getPlayerKeyValue(keyId: number, player: Qr2PlayerEntry): string {
  switch (keyId) {
    case 0x15:
      return player.name;
    case 0x16:
      return String(player.score ?? 0);
    case 0x18:
      return String(player.ping ?? 0);
    case 0x19:
      return String(player.team ?? 0);
    default:
      return "";
  }
}

// Retail haloceded.exe:0x00529e00 team_key_callback
function getTeamKeyValue(keyId: number, team: Qr2TeamEntry): string {
  switch (keyId) {
    case 0x1c:
      return team.name;
    case 0x1d:
      return String(team.score ?? 0);
    default:
      return "";
  }
}

export interface ParsedQr2Query {
  serverKeyCount: number;
  serverKeyIds: number[];
  playerKeyCount: number;
  playerKeyIds: number[];
  teamKeyCount: number;
  teamKeyIds: number[];
}

/**
 * Parses the body (bytes after the 7-byte header) of a QR2 `PACKET_QUERY` (`0x00`) datagram,
 * matching `haloceded.exe:FUN_0052c5e0`.
 */
export function parseQr2QueryBody(body: Uint8Array): ParsedQr2Query | null {
  if (body.length < 3) {
    return null;
  }

  let offset = 0;

  const serverKeyCount = body[offset++];
  const serverKeyIds: number[] = [];
  if (serverKeyCount !== 0x00 && serverKeyCount !== 0xff) {
    if (offset + serverKeyCount > body.length) {
      return null;
    }
    for (let i = 0; i < serverKeyCount; i++) {
      serverKeyIds.push(body[offset++]);
    }
  }

  if (body.length - offset < 2) {
    return null;
  }
  const playerKeyCount = body[offset++];
  const playerKeyIds: number[] = [];
  if (playerKeyCount !== 0x00 && playerKeyCount !== 0xff) {
    if (offset + playerKeyCount > body.length) {
      return null;
    }
    for (let i = 0; i < playerKeyCount; i++) {
      playerKeyIds.push(body[offset++]);
    }
  }

  if (body.length - offset < 1) {
    return null;
  }
  const teamKeyCount = body[offset++];
  const teamKeyIds: number[] = [];
  if (teamKeyCount !== 0x00 && teamKeyCount !== 0xff) {
    if (offset + teamKeyCount > body.length) {
      return null;
    }
    for (let i = 0; i < teamKeyCount; i++) {
      teamKeyIds.push(body[offset++]);
    }
  }

  return {
    serverKeyCount,
    serverKeyIds,
    playerKeyCount,
    playerKeyIds,
    teamKeyCount,
    teamKeyIds,
  };
}

/**
 * Handles an incoming QR2 datagram (starting with 0xFE 0xFD, length >= 7).
 * Returns the response Buffer, or null if no reply is warranted.
 */
export function handleQr2Packet(
  buf: Uint8Array,
  info: Qr2ServerInfo = DEFAULT_SERVER_INFO,
  players: ReadonlyArray<Qr2PlayerEntry> = [],
  teams?: ReadonlyArray<Qr2TeamEntry>,
): Buffer | null {
  if (buf.length < 7 || buf[0] !== QR2_MAGIC_0 || buf[1] !== QR2_MAGIC_1) {
    return null;
  }

  const packetType = buf[2];
  const instanceKey = Buffer.from(buf.subarray(3, 7));

  if (packetType === QR2_PACKET_ECHO) {
    const echoLen = Math.min(buf.length - 3, 32);
    const out = Buffer.allocUnsafe(1 + echoLen);
    out[0] = QR2_PACKET_ECHO_RESPONSE;
    out.set(buf.subarray(3, 3 + echoLen), 1);
    return out;
  }

  if (packetType === QR2_PACKET_QUERY) {
    const chunks: Buffer[] = [Buffer.from([QR2_PACKET_QUERY]), instanceKey];
    const parsed = parseQr2QueryBody(buf.subarray(7));

    // Preserve full-query (`0xFF` server keys) response format (key\0value\0 pairs + \0 + 0 players + 0 teams)
    if (!parsed || parsed.serverKeyCount === 0xff) {
      for (const [, prop] of FULL_QUERY_SERVER_KEYS) {
        writeCString(chunks, prop);
        writeCString(chunks, String(info[prop]));
      }
      // Terminate server key/value pairs
      chunks.push(Buffer.from([0x00]));
      // Empty player section (0 players) and empty team section (0 teams)
      chunks.push(Buffer.from([0x00, 0x00]));
      return Buffer.concat(chunks);
    }

    // Selective query (haloceded.exe:FUN_0052c2e0):
    // 1. Server section: values-only in exact requested key-ID order, no key names, no extra terminator.
    if (parsed.serverKeyCount > 0) {
      for (const keyId of parsed.serverKeyIds) {
        writeCString(chunks, getServerKeyValue(keyId, info));
      }
    }

    // 2. Player section (omitted completely if playerKeyCount === 0)
    if (parsed.playerKeyCount > 0) {
      writeUInt16BE(chunks, players.length);
      let playerKeyIds: ReadonlyArray<number>;
      if (parsed.playerKeyCount === 0xff) {
        for (const [, name] of PLAYER_FULL_KEYS) {
          writeCString(chunks, name);
        }
        chunks.push(Buffer.from([0x00]));
        playerKeyIds = PLAYER_FULL_KEYS.map(([id]) => id);
      } else {
        playerKeyIds = parsed.playerKeyIds;
      }
      for (const p of players) {
        for (const keyId of playerKeyIds) {
          writeCString(chunks, getPlayerKeyValue(keyId, p));
        }
      }
    }

    // 3. Team section (omitted completely if teamKeyCount === 0)
    if (parsed.teamKeyCount > 0) {
      const effectiveTeams: ReadonlyArray<Qr2TeamEntry> =
        teams ??
        (info.teamplay
          ? [
              { name: "Red", score: 0 },
              { name: "Blue", score: 0 },
            ]
          : []);
      writeUInt16BE(chunks, effectiveTeams.length);
      let teamKeyIds: ReadonlyArray<number>;
      if (parsed.teamKeyCount === 0xff) {
        for (const [, name] of TEAM_FULL_KEYS) {
          writeCString(chunks, name);
        }
        chunks.push(Buffer.from([0x00]));
        teamKeyIds = TEAM_FULL_KEYS.map(([id]) => id);
      } else {
        teamKeyIds = parsed.teamKeyIds;
      }
      for (const t of effectiveTeams) {
        for (const keyId of teamKeyIds) {
          writeCString(chunks, getTeamKeyValue(keyId, t));
        }
      }
    }

    return Buffer.concat(chunks);
  }

  return null;
}
