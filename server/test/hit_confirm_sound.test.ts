import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { MapSpawnPoint } from "../src/game/bsp.js";
import {
  HUD_EVENT_DOUBLE_KILL,
  HUD_EVENT_KILLING_SPREE,
  HUD_EVENT_KILLTACULAR,
  HUD_EVENT_RUNNING_RIOT,
  HUD_EVENT_TRIPLE_KILL,
  MP_SOUND_CTF_FLAG_CAPTURED,
  MP_SOUND_CTF_FLAG_RESET,
  MP_SOUND_CTF_FLAG_RETURNED,
  MP_SOUND_CTF_FLAG_TAKEN,
  MP_SOUND_DOUBLE_KILL,
  MP_SOUND_HIT_CONFIRM,
  MP_SOUND_KILLING_SPREE,
  MP_SOUND_KILLTACULAR,
  MP_SOUND_OBJECTIVE_RESET,
  MP_SOUND_RUNNING_RIOT,
  MP_SOUND_SCORE_CHIME,
  MP_SOUND_TRIPLE_KILL,
  MSG_HIT_CONFIRM,
  MSG_SOUND_EVENT,
  decodeHitConfirm32,
  decodeSoundEvent19,
  encodeHitConfirm32,
  encodeSoundEvent19,
} from "../src/game/messages.js";
import {
  CTF_FLAG_AUTO_RESET_TICKS,
  KOTH_SCORE_INTERVAL_TICKS,
  ODDBALL_DROP_RESET_TICKS,
  ODDBALL_SCORE_INTERVAL_TICKS,
  WorldState,
} from "../src/game/world.js";
import { frameBitstreamPacket, parseBitstreamHeader } from "../src/net/bitstream.js";

function makeSpawn(x: number, y: number, z = 0, teamIndex = 0): MapSpawnPoint {
  return { x, y, z, facing: 0, teamIndex, bspIndex: 0, type0: 0, type1: 0, type2: 0, type3: 0 };
}

describe("0x32 (Hit-Confirm / Shield Flash) & 0x19 (Multiplayer Sound Event) Wire Codecs", () => {
  it("encodes and decodes 0x32 with exact 35-bit (5B) framing and bit-level fidelity", () => {
    const pkt = encodeHitConfirm32({
      objectIndex: 0x15a,
      shieldDamageFraction: 0.5,
      shieldDepleted: true,
    });
    // 19b bitstream header + 16b body (9b object_index + 6b fixed_width_6bits + 1b bool) = 35b = 5 bytes
    assert.equal(pkt.length, 5);

    const hdr = parseBitstreamHeader(pkt);
    assert.ok(hdr);
    assert.equal(hdr.messageType, MSG_HIT_CONFIRM);
    assert.equal(hdr.headerFlag, 0);
    // Raw bit-level verification
    assert.equal(hdr.reader.readBits(9), 0x15a);
    assert.equal(hdr.reader.readBits(6), Math.round(0.5 * 63)); // 32
    assert.equal(hdr.reader.readBoolean(), true);

    const decoded = decodeHitConfirm32(pkt);
    assert.ok(decoded);
    assert.equal(decoded.objectIndex, 0x15a);
    assert.ok(Math.abs(decoded.shieldDamageFraction - 32 / 63) < 1e-6);
    assert.equal(decoded.shieldDepleted, true);
  });

  it("clamps 0x32 shieldDamageFraction into [0, 1] and handles edge values", () => {
    const minPkt = encodeHitConfirm32({
      objectIndex: 0,
      shieldDamageFraction: -0.5,
      shieldDepleted: false,
    });
    const minDec = decodeHitConfirm32(minPkt);
    assert.deepEqual(minDec, {
      objectIndex: 0,
      shieldDamageFraction: 0,
      shieldDepleted: false,
    });

    const maxPkt = encodeHitConfirm32({
      objectIndex: 0x1ff,
      shieldDamageFraction: 2.5,
      shieldDepleted: true,
    });
    const maxDec = decodeHitConfirm32(maxPkt);
    assert.deepEqual(maxDec, {
      objectIndex: 0x1ff,
      shieldDamageFraction: 1,
      shieldDepleted: true,
    });

    const nanPkt = encodeHitConfirm32({
      objectIndex: 42,
      shieldDamageFraction: Number.NaN,
      shieldDepleted: false,
    });
    assert.deepEqual(decodeHitConfirm32(nanPkt), {
      objectIndex: 42,
      shieldDamageFraction: 0,
      shieldDepleted: false,
    });

    // Reject hf=1 or wrong message type
    const wrongHf = frameBitstreamPacket(MSG_HIT_CONFIRM, 1, (w) => {
      w.writeBits(1, 9);
      w.writeBits(0, 6);
      w.writeBoolean(false);
    });
    assert.equal(decodeHitConfirm32(wrongHf), null);
    assert.equal(decodeHitConfirm32(encodeSoundEvent19(MP_SOUND_DOUBLE_KILL)), null);
  });

  it("encodes and decodes 0x19 with exact 51-bit (7B) framing and bit-level fidelity", () => {
    for (const soundId of [
      0x00,
      MP_SOUND_CTF_FLAG_CAPTURED,
      MP_SOUND_CTF_FLAG_TAKEN,
      MP_SOUND_DOUBLE_KILL,
      MP_SOUND_TRIPLE_KILL,
      MP_SOUND_KILLTACULAR,
      MP_SOUND_RUNNING_RIOT,
      MP_SOUND_KILLING_SPREE,
      MP_SOUND_SCORE_CHIME,
      MP_SOUND_HIT_CONFIRM,
    ]) {
      const pktStruct = encodeSoundEvent19({ soundId });
      const pktNum = encodeSoundEvent19(soundId);
      // 19b bitstream header + 32b uint32 = 51b = 7 bytes
      assert.equal(pktStruct.length, 7);
      assert.deepEqual(pktStruct, pktNum);

      const hdr = parseBitstreamHeader(pktStruct);
      assert.ok(hdr);
      assert.equal(hdr.messageType, MSG_SOUND_EVENT);
      assert.equal(hdr.headerFlag, 0);
      assert.equal(hdr.reader.readUint32(), soundId);

      assert.deepEqual(decodeSoundEvent19(pktStruct), { soundId });
    }

    // Reject hf=1 or wrong message type
    const wrongHf = frameBitstreamPacket(MSG_SOUND_EVENT, 1, (w) => {
      w.writeUint32(MP_SOUND_DOUBLE_KILL);
    });
    assert.equal(decodeSoundEvent19(wrongHf), null);
    assert.equal(
      decodeSoundEvent19(
        encodeHitConfirm32({ objectIndex: 1, shieldDamageFraction: 0.25, shieldDepleted: false }),
      ),
      null,
    );
  });
});

describe("WorldState 0x32 Hit-Confirm Emission", () => {
  it("emits hit_confirm on enemy shield/body damage and tracks shield depletion", () => {
    const world = new WorldState(null, {
      spawnPoints: [makeSpawn(0, 0, 0), makeSpawn(5, 0, 0)],
    });
    const attacker = world.spawnPlayer(0, "Attacker", 0);
    const victim = world.spawnPlayer(1, "Victim", 1);
    world.drainEvents();

    // Non-hostile ticks must not emit hit_confirm
    world.tick();
    world.tick();
    assert.equal(
      world.drainEvents().filter((e) => e.type === "hit_confirm").length,
      0,
    );

    // Partial shield damage (half of maxShieldVitality = 75 -> 37.5)
    const halfShield = world.physics.maxShieldVitality * 0.5;
    world.applyDamage(victim, halfShield, { attackerIndex: attacker.playerIndex });
    const partialEvents = world.drainEvents().filter((e) => e.type === "hit_confirm");
    assert.equal(partialEvents.length, 1);
    assert.equal(partialEvents[0].attackerIndex, attacker.playerIndex);
    assert.equal(partialEvents[0].victimIndex, victim.playerIndex);
    assert.equal(partialEvents[0].victimObjectIndex, victim.objectIndex);
    assert.ok(Math.abs(partialEvents[0].shieldDamageFraction - 0.5) < 1e-5);
    assert.equal(partialEvents[0].shieldDepleted, false);

    // Shield-depleting hit
    world.applyDamage(victim, halfShield + 10, { attackerIndex: attacker.playerIndex });
    const depleteEvents = world.drainEvents().filter((e) => e.type === "hit_confirm");
    assert.equal(depleteEvents.length, 1);
    assert.ok(Math.abs(depleteEvents[0].shieldDamageFraction - 0.5) < 1e-5);
    assert.equal(depleteEvents[0].shieldDepleted, true);

    // Unshielded body hit still emits hit_confirm with 0 shield fraction
    world.applyDamage(victim, 10, { attackerIndex: attacker.playerIndex });
    const bodyEvents = world.drainEvents().filter((e) => e.type === "hit_confirm");
    assert.equal(bodyEvents.length, 1);
    assert.equal(bodyEvents[0].shieldDamageFraction, 0);
    assert.equal(bodyEvents[0].shieldDepleted, false);
  });

  it("does not emit hit_confirm on self-damage, fall damage, or friendly fire", () => {
    const world = new WorldState(null, {
      teamPlay: true,
      gameVariant: { teams: true, friendlyFire: 1 },
      spawnPoints: [makeSpawn(0, 0, 0, 0), makeSpawn(5, 0, 0, 0)],
    });
    const p0 = world.spawnPlayer(0, "Red1", 0, 0);
    const p1 = world.spawnPlayer(1, "Red2", 0, 0);
    world.drainEvents();

    // Self-damage
    world.applyDamage(p0, 20, { attackerIndex: p0.playerIndex });
    // Environmental / fall damage (no attacker)
    world.applyDamage(p0, 20, { cause: "fall" });
    // Friendly fire (same team)
    world.applyDamage(p1, 20, { attackerIndex: p0.playerIndex });

    const hits = world.drainEvents().filter((e) => e.type === "hit_confirm");
    assert.equal(hits.length, 0);
  });
});

describe("WorldState 0x19 Multiplayer Announcer SFX Emission", () => {
  it("emits 0x19 alongside 0x18 for multikills and killing sprees", () => {
    const world = new WorldState(null, {
      spawnPoints: [makeSpawn(0, 0, 0), makeSpawn(5, 0, 0)],
    });
    const attacker = world.spawnPlayer(0, "Chief", 0);
    const victim = world.spawnPlayer(1, "Target", 1);
    world.drainEvents();

    // 5 rapid enemy kills within multikill window -> Double Kill, Triple Kill, Killtacular (x2), Killing Spree
    for (let i = 0; i < 5; i++) {
      world.applyDamage(victim, 999, { attackerIndex: attacker.playerIndex, instantKill: true });
      world.respawnPlayer(victim);
    }
    const events5 = world.drainEvents();
    const huds5 = events5.filter((e) => e.type === "hud_event");
    const sounds5 = events5.filter((e) => e.type === "sound_event");

    assert.ok(huds5.some((e) => e.playerIndex === 0 && e.eventId === HUD_EVENT_DOUBLE_KILL));
    assert.ok(sounds5.some((e) => e.playerIndex === 0 && e.soundId === MP_SOUND_DOUBLE_KILL));

    assert.ok(huds5.some((e) => e.playerIndex === 0 && e.eventId === HUD_EVENT_TRIPLE_KILL));
    assert.ok(sounds5.some((e) => e.playerIndex === 0 && e.soundId === MP_SOUND_TRIPLE_KILL));

    assert.ok(huds5.some((e) => e.playerIndex === 0 && e.eventId === HUD_EVENT_KILLTACULAR));
    assert.ok(sounds5.some((e) => e.playerIndex === 0 && e.soundId === MP_SOUND_KILLTACULAR));

    assert.ok(huds5.some((e) => e.playerIndex === 0 && e.eventId === HUD_EVENT_KILLING_SPREE));
    assert.ok(sounds5.some((e) => e.playerIndex === 0 && e.soundId === MP_SOUND_KILLING_SPREE));

    // 5 more kills -> Running Riot at 10
    for (let i = 0; i < 5; i++) {
      world.applyDamage(victim, 999, { attackerIndex: attacker.playerIndex, instantKill: true });
      world.respawnPlayer(victim);
    }
    const events10 = world.drainEvents();
    assert.ok(
      events10.some(
        (e) => e.type === "hud_event" && e.playerIndex === 0 && e.eventId === HUD_EVENT_RUNNING_RIOT,
      ),
    );
    assert.ok(
      events10.some(
        (e) => e.type === "sound_event" && e.playerIndex === 0 && e.soundId === MP_SOUND_RUNNING_RIOT,
      ),
    );
  });

  it("emits 0x19 alongside 0x18 for core CTF, Oddball, and KOTH events", () => {
    // --- CTF: taken, captured, returned, auto-reset ---
    const ctf = new WorldState(null, {
      gametype: "ctf",
      teamPlay: true,
      spawnPoints: [makeSpawn(0, 0, 0, 0), makeSpawn(10, 0, 0, 1)],
    });
    ctf.ctfFlags.set(0, {
      team: 0,
      homePosition: { x: 0, y: 0, z: 0 },
      position: { x: 0, y: 0, z: 0 },
      carrierPlayerIndex: null,
      atHome: true,
      dropResetTicks: 0,
    });
    ctf.ctfFlags.set(1, {
      team: 1,
      homePosition: { x: 10, y: 0, z: 0 },
      position: { x: 10, y: 0, z: 0 },
      carrierPlayerIndex: null,
      atHome: true,
      dropResetTicks: 0,
    });
    const red = ctf.spawnPlayer(0, "Red", 0, 0);
    const blue = ctf.spawnPlayer(1, "Blue", 1, 1);
    ctf.drainEvents();

    // Red picks up Blue flag -> CTF_FLAG_TAKEN
    red.position = { x: 10, y: 0, z: 0 };
    ctf.tick();
    let evs = ctf.drainEvents();
    assert.ok(evs.some((e) => e.type === "gametype_event" && e.gametype === "ctf" && e.eventCode === 0x2d));
    assert.ok(evs.some((e) => e.type === "sound_event" && e.playerIndex === null && e.soundId === MP_SOUND_CTF_FLAG_TAKEN));

    // Red captures Blue flag at Red home -> CTF_FLAG_CAPTURED
    red.position = { x: 0, y: 0, z: 0 };
    ctf.tick();
    evs = ctf.drainEvents();
    assert.ok(evs.some((e) => e.type === "sound_event" && e.playerIndex === null && e.soundId === MP_SOUND_CTF_FLAG_CAPTURED));

    // Dropped Blue flag touched by Blue -> CTF_FLAG_RETURNED
    const blueFlag = ctf.ctfFlags.get(1)!;
    blueFlag.position = { x: 5, y: 0, z: 0 };
    blueFlag.atHome = false;
    blueFlag.carrierPlayerIndex = null;
    blue.position = { x: 5, y: 0, z: 0 };
    ctf.tick();
    evs = ctf.drainEvents();
    assert.ok(evs.some((e) => e.type === "sound_event" && e.playerIndex === null && e.soundId === MP_SOUND_CTF_FLAG_RETURNED));

    // Dropped Blue flag auto-reset -> CTF_FLAG_RESET
    blueFlag.position = { x: 5, y: 0, z: 0 };
    blueFlag.atHome = false;
    blueFlag.carrierPlayerIndex = null;
    blueFlag.dropResetTicks = CTF_FLAG_AUTO_RESET_TICKS;
    red.position = { x: 0, y: 0, z: 0 };
    blue.position = { x: 10, y: 0, z: 0 };
    for (let t = 0; t < CTF_FLAG_AUTO_RESET_TICKS; t++) {
      ctf.tick();
    }
    evs = ctf.drainEvents();
    assert.ok(evs.some((e) => e.type === "sound_event" && e.playerIndex === null && e.soundId === MP_SOUND_CTF_FLAG_RESET));

    // --- Oddball: hold score + dropped skull reset ---
    const ob = new WorldState(null, {
      gametype: "oddball",
      spawnPoints: [makeSpawn(0, 0, 0)],
    });
    const holder = ob.spawnPlayer(0, "Holder", 0);
    holder.holdingSkull = true;
    ob.oddball.carrierPlayerIndex = holder.playerIndex;
    ob.drainEvents();
    for (let t = 0; t < ODDBALL_SCORE_INTERVAL_TICKS; t++) {
      ob.tick();
    }
    evs = ob.drainEvents();
    assert.ok(evs.some((e) => e.type === "gametype_event" && e.gametype === "oddball" && e.eventCode === 0x26));
    assert.ok(evs.some((e) => e.type === "sound_event" && e.playerIndex === holder.playerIndex && e.soundId === MP_SOUND_SCORE_CHIME));

    // Dropped skull reset
    holder.holdingSkull = false;
    holder.position = { x: 20, y: 0, z: 0 };
    ob.oddball.carrierPlayerIndex = null;
    ob.oddball.position = { x: 5, y: 0, z: 0 };
    ob.oddball.dropResetTicks = ODDBALL_DROP_RESET_TICKS;
    for (let t = 0; t < ODDBALL_DROP_RESET_TICKS; t++) {
      ob.tick();
    }
    evs = ob.drainEvents();
    assert.ok(evs.some((e) => e.type === "sound_event" && e.playerIndex === null && e.soundId === MP_SOUND_OBJECTIVE_RESET));

    // --- KOTH: hill score ---
    const koth = new WorldState(null, {
      gametype: "koth",
      spawnPoints: [makeSpawn(0, 0, 0)],
    });
    koth.koth.hills = [{ x: 0, y: 0, z: 0 }];
    koth.koth.hillRadius = 3;
    const king = koth.spawnPlayer(0, "King", 0);
    king.position = { x: 0, y: 0, z: 0 };
    koth.drainEvents();
    for (let t = 0; t < KOTH_SCORE_INTERVAL_TICKS; t++) {
      koth.tick();
    }
    evs = koth.drainEvents();
    assert.ok(evs.some((e) => e.type === "gametype_event" && e.gametype === "koth" && e.eventCode === 0x26));
    assert.ok(evs.some((e) => e.type === "sound_event" && e.playerIndex === king.playerIndex && e.soundId === MP_SOUND_SCORE_CHIME));
  });
});
