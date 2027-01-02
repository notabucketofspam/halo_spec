import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  decodePlayerAdd07,
  decodePlayerStats15,
  decodePlayerUnitBind08,
  decodeUnitCreate1d,
  decodeWeaponCreate20,
  decodeWeaponReload2b,
  encodeWeaponReload2b,
  resolvePlayerArmorChangeColors,
  type PlayerAdd07,
} from "../src/game/messages.js";
import { encodeServerInfo21, type RosterPlayer } from "../src/game/pregame.js";
import { buildInitialSnapshotPlan } from "../src/game/snapshot.js";
import { WorldState } from "../src/game/world.js";
import { parseBitstreamHeader } from "../src/net/bitstream.js";
import {
  decodeChannel0Frame,
  encodeServerChallenge04,
  parseServerChallenge04,
} from "../src/net/channel0.js";
import { CONTROL_FLAG_RELOAD } from "../src/net/codecs.js";

/**
 * Decodes the 16-slot `network_game_players` roster from a framed `0x21` packet.
 */
function decodeRosterFromServerInfo21(buf: Uint8Array): RosterPlayer[] {
  const hdr = parseBitstreamHeader(buf);
  assert.ok(hdr && hdr.messageType === 0x21 && hdr.headerFlag === 0, "expected hf=0 0x21");
  const r = hdr.reader;

  // [0] network_game_name (7-bit len + UTF-16LE)
  r.readUtf16LePrefixed(7);
  // [1] network_map (u32 + 8-bit len ASCII)
  r.readUint32();
  r.readAsciiPrefixed(8);
  // [2] game_variant: description (5b len UTF-16LE) + engine (32b) + universal (484b) + engine_variant (448b) + flag (1b)
  r.readUtf16LePrefixed(5);
  r.readUint32();
  r.readBoolean();
  r.readUint8();
  r.readUint8();
  r.readUint8();
  r.readBits(9);
  r.readUint32();
  r.readBoolean();
  r.readUint8();
  r.readUint8();
  r.readUint8();
  r.readUint32();
  r.readUint32();
  r.readUint32();
  r.readUint32();
  r.readFloat32();
  r.readUint32();
  r.readUint32();
  r.readUint32();
  r.readUint32();
  r.readUint32();
  r.readUint8();
  r.readUint32();
  r.readBoolean();
  r.readUint32();
  for (let i = 0; i < 56; i++) r.readUint8();
  r.readBoolean();

  // [3..6] server_state, max_players, flags_word, current_player_count
  r.readUint8();
  r.readUint8();
  r.readUint16();
  r.readUint16();

  // [7] network_game_players[16]
  const roster: RosterPlayer[] = [];
  for (let i = 0; i < 16; i++) {
    roster.push({
      name: r.readUtf16LePrefixed(4),
      color: r.readUint16(),
      icon: r.readUint16(),
      machineIndex: r.readUint8(),
      controllerIndex: r.readUint8(),
      team: r.readUint8(),
      playerListIndex: r.readUint8(),
    });
  }
  return roster;
}

/**
 * Mirrors `haloce.exe` `FUN_0047a400` -> `FUN_004e1d10` -> `FUN_004e1110` / `FUN_004e1e40`:
 * computes `local_player_index` (`0` = local, `-1` = remote) from:
 * - `clientLocalMachineIndex`: `*DAT_006b7368` (set by `CH0 0x04` `fieldA` in `FUN_004dc8c0`)
 * - `roster21`: 16-slot `network_game_players` array (set by `CH1 0x21` in `FUN_004dcc40`)
 * - `add07`: decoded `0x07` (`PlayerAdd07`) packet
 */
function resolveHaloCeLocalPlayerIndex(
  clientLocalMachineIndex: number,
  roster21: RosterPlayer[],
  add07: PlayerAdd07,
): number {
  const entry = roster21[add07.machineSlot];
  if (!entry) return 0;
  // Signed int8 conversion matching `*(char *)(entry + 0x1c)` and `*(char *)(entry + 0x1d)`
  const signedMachine = (entry.machineIndex << 24) >> 24;
  const signedController = (entry.controllerIndex << 24) >> 24;
  const isValidRosterEntry =
    signedController === 0 && signedMachine >= 0 && signedMachine < 16 && entry.name.length < 12;
  if (!isValidRosterEntry) {
    // In `haloce.exe:FUN_004e1110`, an invalid/empty roster entry (machineIndex == -1 / 0xff)
    // falls back to returning true (local), aliasing the remote player to local_player_index = 0!
    return signedController;
  }
  const isLocal = clientLocalMachineIndex !== -1 && clientLocalMachineIndex === signedMachine;
  return isLocal ? signedController : -1;
}

describe("2-client player identity, snapshot isolation & reload routing (Pass 16a)", () => {
  it("resolves local=0 for owning client and local=-1 (remote) for peer across CH0 0x04 + 0x21 + 0x07", () => {
    const world = new WorldState(null, { debugSpawn: true });

    // 1. Player 0 ("John Madden", slot 0, color 2 = Red, team 0) connects and receives CH0 0x04 with fieldA = 0
    const chal0Wire = encodeServerChallenge04({
      challenge: Buffer.from("01234567", "ascii"),
      fieldA: 0,
      fieldB: 0,
      mapName: "bloodgulch",
    });
    const chal0Frame = decodeChannel0Frame(chal0Wire);
    assert.ok(chal0Frame);
    const chal0 = parseServerChallenge04(chal0Frame.payload);
    assert.ok(chal0);
    assert.equal(chal0.fieldA, 0);

    const roster0Only = encodeServerInfo21({
      serverName: "Test Server",
      mapName: "bloodgulch",
      serverState: 1,
      maxPlayers: 16,
      players: [
        {
          name: "John Madden",
          color: 2,
          icon: 0,
          machineIndex: 0,
          controllerIndex: 0,
          team: 0,
          playerListIndex: 0,
        },
      ],
    });
    const client0InitialRoster = decodeRosterFromServerInfo21(roster0Only);

    // Player 0 spawns via initial snapshot
    const plan0 = buildInitialSnapshotPlan(world, 0, "John Madden", 0, "MOTD", 7, 2);
    const p0Add07Pkt = plan0.broadcastPackets.find((p) => p.msgId === 0x07);
    assert.ok(p0Add07Pkt, "Player 0 broadcastPackets must include 0x07");
    const p0Add07 = decodePlayerAdd07(p0Add07Pkt.payload);
    assert.ok(p0Add07);
    assert.equal(p0Add07.machineSlot, 0);
    assert.equal(p0Add07.playerIndex, 1);
    assert.equal(p0Add07.playerDatum, 0xe1000000);
    assert.equal(p0Add07.playerInfo, 0);

    // Player 0 resolves its own 0x07 as local (0)
    assert.equal(
      resolveHaloCeLocalPlayerIndex(chal0.fieldA, client0InitialRoster, p0Add07),
      0,
    );

    // Move Player 0 to a live world position, facing, velocity & damaged vitals before Player 1 joins
    const p0 = world.getPlayer(0)!;
    p0.position = { x: 42.5, y: -18.25, z: 3.75 };
    p0.yaw = Math.PI / 3;
    p0.vx = 0.05;
    p0.vy = -0.02;
    p0.vz = 0.01;
    p0.bodyVitality = 4 / 7;
    p0.shieldVitality = 0.5;
    p0.shieldRechargeDelay = 45;

    // 2. Player 1 ("User_1", slot 1, color 6 = Green, team 1) connects and receives CH0 0x04 with fieldA = 1
    const chal1Wire = encodeServerChallenge04({
      challenge: Buffer.from("89ABCDEF", "ascii"),
      fieldA: 1,
      fieldB: 0,
      mapName: "bloodgulch",
    });
    const chal1Frame = decodeChannel0Frame(chal1Wire);
    assert.ok(chal1Frame);
    const chal1 = parseServerChallenge04(chal1Frame.payload);
    assert.ok(chal1);
    assert.equal(chal1.fieldA, 1);

    // Broadcast updated 0x21 roster to BOTH Player 0 and Player 1 when Player 1 joins
    const rosterBothWire = encodeServerInfo21({
      serverName: "Test Server",
      mapName: "bloodgulch",
      serverState: 1,
      maxPlayers: 16,
      players: [
        {
          name: "John Madden",
          color: 2,
          icon: 0,
          machineIndex: 0,
          controllerIndex: 0,
          team: 0,
          playerListIndex: 0,
        },
        {
          name: "User_1",
          color: 6,
          icon: 3,
          machineIndex: 1,
          controllerIndex: 0,
          team: 1,
          playerListIndex: 1,
        },
      ],
    });
    const sharedRoster = decodeRosterFromServerInfo21(rosterBothWire);
    assert.equal(sharedRoster[0].name, "John Madden");
    assert.equal(sharedRoster[0].color, 2);
    assert.equal(sharedRoster[0].machineIndex, 0);
    assert.equal(sharedRoster[1].name, "User_1");
    assert.equal(sharedRoster[1].color, 6);
    assert.equal(sharedRoster[1].machineIndex, 1);

    // Player 1 completes map load and builds initial snapshot
    const plan1 = buildInitialSnapshotPlan(world, 1, "User_1", 1, "MOTD", 7, 6);

    // Verify retail §3.3 order in Player 1's unicast snapshot:
    // 0x36 (MOTD) -> 0x20 (existing weapons) -> 0x1d (existing biped) -> 0x07 -> 0x15 -> 0x08 -> 0x10
    const uIds = plan1.unicastPackets.map((p) => p.msgId);
    const idx36 = uIds.indexOf(0x36);
    const idx20 = uIds.indexOf(0x20);
    const idx1d = uIds.indexOf(0x1d);
    const idx07 = uIds.indexOf(0x07);
    const idx15 = uIds.indexOf(0x15);
    const idx08 = uIds.indexOf(0x08);
    const idx10 = uIds.indexOf(0x10);
    assert.ok(idx36 >= 0 && idx20 > idx36 && idx1d > idx20 && idx07 > idx1d && idx15 > idx07 && idx08 > idx15 && idx10 > idx08,
      `Expected §3.3 snapshot order 0x36->0x20->0x1d->0x07->0x15->0x08->0x10, got ${uIds.map((x) => "0x" + x.toString(16)).join(",")}`);

    // Player 0's 0x07 inside Player 1's unicast snapshot must resolve as REMOTE (-1) on Player 1
    const existingP0Add07 = decodePlayerAdd07(plan1.unicastPackets[idx07].payload);
    assert.ok(existingP0Add07);
    assert.equal(existingP0Add07.machineSlot, 0);
    assert.equal(existingP0Add07.playerIndex, 1);
    assert.equal(existingP0Add07.playerDatum, 0xe1000000);
    assert.equal(existingP0Add07.playerInfo, 0);
    assert.equal(
      resolveHaloCeLocalPlayerIndex(chal1.fieldA, sharedRoster, existingP0Add07),
      -1,
      "Player 0 must resolve as remote (-1) on Player 1",
    );

    // Player 1's 0x07 in broadcastPackets:
    // - Resolves as LOCAL (0) on Player 1
    // - Resolves as REMOTE (-1) on Player 0 with User_1's name and color
    const p1Add07Pkt = plan1.broadcastPackets.find((p) => p.msgId === 0x07);
    assert.ok(p1Add07Pkt);
    const p1Add07 = decodePlayerAdd07(p1Add07Pkt.payload);
    assert.ok(p1Add07);
    assert.equal(p1Add07.machineSlot, 1);
    assert.equal(p1Add07.playerIndex, 2);
    assert.equal(p1Add07.playerDatum, 0xe1000001);
    assert.equal(p1Add07.playerInfo, 1);
    assert.equal(
      resolveHaloCeLocalPlayerIndex(chal1.fieldA, sharedRoster, p1Add07),
      0,
      "Player 1 must resolve as local (0) on Player 1",
    );
    assert.equal(
      resolveHaloCeLocalPlayerIndex(chal0.fieldA, sharedRoster, p1Add07),
      -1,
      "Player 1 must resolve as remote (-1) on Player 0",
    );

    // Regression proof: without the broadcast 0x21 roster update, Player 0's stale roster
    // would alias Player 1 to local=0!
    assert.equal(
      resolveHaloCeLocalPlayerIndex(chal0.fieldA, client0InitialRoster, p1Add07),
      0,
    );

    // Verify Player 0's live position, facing, velocity & vitals in Player 1's snapshot 0x1d
    const existingP0Unit1d = decodeUnitCreate1d(plan1.unicastPackets[idx1d].payload);
    assert.ok(existingP0Unit1d);
    assert.equal(existingP0Unit1d.objectIndex, p0.objectIndex);
    assert.equal(existingP0Unit1d.playerIndex, 1);
    assert.ok(Math.abs(existingP0Unit1d.position.x - 42.5) < 1e-4);
    assert.ok(Math.abs(existingP0Unit1d.position.y - -18.25) < 1e-4);
    assert.ok(Math.abs(existingP0Unit1d.position.z - 3.75) < 1e-4);
    assert.ok(Math.abs(existingP0Unit1d.facing.x - Math.cos(Math.PI / 3)) < 1e-3);
    assert.ok(Math.abs(existingP0Unit1d.facing.y - Math.sin(Math.PI / 3)) < 1e-3);
    assert.equal(existingP0Unit1d.healthQuantized, 4);
    assert.equal(existingP0Unit1d.shieldQuantized, Math.round(0.5 * 0x15));
    assert.equal(existingP0Unit1d.flag16, true);

    // Verify Player 1's broadcast 0x1d carries User_1's armor color (color 6 = Green) and distinct indices
    const p1 = plan1.spawned;
    const p1Unit1dPkt = plan1.broadcastPackets.find((p) => p.msgId === 0x1d);
    const p1Stats15Pkt = plan1.broadcastPackets.find((p) => p.msgId === 0x15);
    const p1Bind08Pkt = plan1.broadcastPackets.find((p) => p.msgId === 0x08);
    const p1Weap20Pkts = plan1.broadcastPackets.filter((p) => p.msgId === 0x20);
    assert.ok(p1Unit1dPkt && p1Stats15Pkt && p1Bind08Pkt && p1Weap20Pkts.length > 0);

    const p1Unit1d = decodeUnitCreate1d(p1Unit1dPkt.payload)!;
    const p1Stats15 = decodePlayerStats15(p1Stats15Pkt.payload)!;
    const p1Bind08 = decodePlayerUnitBind08(p1Bind08Pkt.payload)!;
    const expectedGreen = resolvePlayerArmorChangeColors(6, 1, false);
    assert.equal(p1Unit1d.playerIndex, 2);
    assert.equal(p1Unit1d.objectIndex, p1.objectIndex);
    assert.ok(Math.abs(p1Unit1d.changeColors[0] - expectedGreen[0]) < 1e-5);
    assert.ok(Math.abs(p1Unit1d.changeColors[1] - expectedGreen[1]) < 1e-5);
    assert.ok(Math.abs(p1Unit1d.changeColors[2] - expectedGreen[2]) < 1e-5);
    assert.equal(p1Stats15.playerIndex, 2);
    assert.equal(p1Bind08.playerIndex, 2);
    assert.equal(p1Bind08.bipedObjectIndex, p1.objectIndex);

    // Distinct bipedObjectIndex and disjoint weaponObjectIndex sets between Player 0 and Player 1
    assert.notEqual(p0.objectIndex, p1.objectIndex);
    const p0Bind08 = decodePlayerUnitBind08(plan1.unicastPackets[idx08].payload)!;
    assert.equal(p0Bind08.playerIndex, 1);
    assert.equal(p0Bind08.bipedObjectIndex, p0.objectIndex);

    const p0WeapIds = new Set(p0.weapons.map((w) => w.objectIndex));
    const p1WeapIds = new Set(p1.weapons.map((w) => w.objectIndex));
    assert.ok(p0WeapIds.size > 0 && p1WeapIds.size > 0);
    for (const id of p1WeapIds) {
      assert.ok(!p0WeapIds.has(id), `Weapon objectIndex ${id} must not alias Player 0`);
      assert.notEqual(id, p0.objectIndex);
      assert.notEqual(id, p1.objectIndex);
    }
    for (const pkt of p1Weap20Pkts) {
      const w20 = decodeWeaponCreate20(pkt.payload)!;
      assert.equal(w20.playerIndex, 2);
      assert.equal(w20.parentObjectIndex, p1.objectIndex);
      assert.ok(p1WeapIds.has(w20.objectIndex));
    }
  });

  it("reloading Player 1's weapon emits 0x2b with Player 1's weaponObjectIndex only", () => {
    const world = new WorldState(null, { debugSpawn: true });
    buildInitialSnapshotPlan(world, 0, "John Madden", 0, "MOTD", 7, 2);
    buildInitialSnapshotPlan(world, 1, "User_1", 1, "MOTD", 7, 6);
    world.drainEvents();

    const p0 = world.getPlayer(0)!;
    const p1 = world.getPlayer(1)!;
    const p0Active = p0.weapons[p0.weaponIndex];
    const p1Active = p1.weapons[p1.weaponIndex];
    assert.ok(p0Active && p1Active);
    assert.notEqual(p0Active.objectIndex, p1Active.objectIndex);

    // Spend rounds on both players' active weapons so both are eligible to reload
    p0Active.roundsLoaded = Math.max(0, p0Active.def.magSize - 4);
    p1Active.roundsLoaded = Math.max(0, p1Active.def.magSize - 4);
    p0Active.roundsReserve = Math.max(p0Active.roundsReserve, p0Active.def.magSize);
    p1Active.roundsReserve = Math.max(p1Active.roundsReserve, p1Active.def.magSize);

    // Only Player 1 presses reload (0x0400)
    world.applyInput(1, {
      updateId: 1,
      updateTickCount: 1,
      controlFlags: CONTROL_FLAG_RELOAD,
      yaw: 0,
      pitch: 0,
    });
    world.stepPlayer(1);

    const events = world.drainEvents();
    const reloadEvents = events.filter((e) => e.type === "weapon_reload_started");
    assert.equal(reloadEvents.length, 1, "Exactly one reload start event should be emitted");
    const ev = reloadEvents[0];
    assert.equal(ev.playerIndex, 1);
    assert.equal(ev.objectIndex, p1.objectIndex);
    assert.equal(ev.weaponObjectId, p1Active.objectIndex);
    assert.notEqual(ev.weaponObjectId, p0Active.objectIndex);
    assert.equal(p0Active.reloadTimer, 0, "Player 0's weapon must remain idle");
    assert.ok(p1Active.reloadTimer > 0, "Player 1's weapon must enter reload");

    // Verify 0x2b wire encoding carries Player 1's weaponObjectIndex
    const pkt2b = encodeWeaponReload2b({
      objectIndex: ev.weaponObjectId,
      magazineIndex: ev.magazineIndex,
      roundsReserve: ev.roundsReserve,
      roundsLoaded: ev.roundsLoaded,
    });
    const decoded2b = decodeWeaponReload2b(pkt2b);
    assert.ok(decoded2b);
    assert.equal(decoded2b.objectIndex, p1Active.objectIndex);
    assert.notEqual(decoded2b.objectIndex, p0Active.objectIndex);
  });
});
