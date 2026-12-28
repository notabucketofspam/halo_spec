import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseBitstreamHeader } from "../src/net/bitstream.js";
import {
  DEFAULT_DISTANCE_DAMAGE_DEF_ID,
  DEFAULT_FALLING_DAMAGE_DEF_ID,
  HUD_EVENT_KILLED,
  HUD_EVENT_NONE_HANDLE,
  HUD_EVENT_SUICIDE,
  MSG_DAMAGE_EVENT,
  MSG_HUD_GAME_EVENT,
  MSG_OBJECT_DELETE,
  MSG_PLAYER_STATS,
  MSG_UNIT_STATE_UPDATE,
  MSG_UNIT_UPDATE,
  buildPlayerDeathPackets,
  decodeDamageEvent0b,
  decodeHudGameEvent18,
  decodePlayerStats15,
  decodeUnitStateUpdate0c,
  decodeUnitUpdate04,
  encodeDamageEvent0b,
  encodeHudGameEvent18,
  encodeUnitStateUpdate0c,
  encodeUnitUpdate04,
} from "../src/game/messages.js";
import {
  CROUCH_HEIGHT,
  CROUCH_TRANSITION_PER_TICK,
  GRAVITY_PER_TICK_SQ,
  GROUND_ACCEL_PER_TICK,
  JUMP_VELOCITY_PER_TICK,
  OVERSHIELD_CHARGE_PER_TICK,
  OVERSHIELD_CHARGE_TICKS,
  OVERSHIELD_DECAY_PER_TICK,
  OVERSHIELD_MAX_VITALITY,
  RUN_BACKWARD_SPEED,
  RUN_FORWARD_SPEED,
  RUN_SIDEWAYS_SPEED,
  STANDING_HEIGHT,
  THROTTLE_DEADZONE_SQ,
  WorldState,
  type DamageCause,
} from "../src/game/world.js";
import { CONTROL_FLAG_CROUCH, CONTROL_FLAG_JUMP } from "../src/net/codecs.js";

describe("Damage, Vitality & HUD Event Bitstream Codecs", () => {
  it("0x0b (damage event) round-trips all 6 verified fields (209 body bits -> 29 bytes)", () => {
    const pkt = encodeDamageEvent0b({
      damageEffectTag: DEFAULT_FALLING_DAMAGE_DEF_ID,
      causerObjectIndex: 42,
      damageDataFlags: 0xa5,
      damageDirection: { x: 0.25, y: -0.5, z: -0.75 },
      damageScale: 0.625,
      damageAmount: 72.5,
    });
    // 12 (frame hdr) + 7 (msg hdr) + 209 (body) = 228 bits -> ceil(228/8) = 29 bytes
    assert.equal(pkt.length, 29);
    const hdr = parseBitstreamHeader(pkt);
    assert.ok(hdr);
    assert.equal(hdr.messageType, MSG_DAMAGE_EVENT);
    assert.equal(hdr.headerFlag, 0);

    const decoded = decodeDamageEvent0b(pkt);
    assert.ok(decoded);
    assert.equal(decoded.damageEffectTag, DEFAULT_FALLING_DAMAGE_DEF_ID);
    assert.equal(decoded.causerObjectIndex, 42);
    assert.equal(decoded.damageDataFlags, 0xa5);
    assert.ok(Math.abs(decoded.damageDirection.x - 0.25) < 1e-6);
    assert.ok(Math.abs(decoded.damageDirection.y - -0.5) < 1e-6);
    assert.ok(Math.abs(decoded.damageDirection.z - -0.75) < 1e-6);
    assert.ok(Math.abs(decoded.damageScale - 0.625) < 1e-6);
    assert.ok(Math.abs(decoded.damageAmount - 72.5) < 1e-6);

    // Distance damage default check (causerObjectIndex defaults to 0 = NONE)
    const pkt2 = encodeDamageEvent0b({
      damageEffectTag: DEFAULT_DISTANCE_DAMAGE_DEF_ID,
      causerObjectIndex: 511,
    });
    const decoded2 = decodeDamageEvent0b(pkt2);
    assert.ok(decoded2);
    assert.equal(decoded2.damageEffectTag, DEFAULT_DISTANCE_DAMAGE_DEF_ID);
    assert.equal(decoded2.causerObjectIndex, 511);
  });

  it("0x0c (unit kill) round-trips all 12 verified fields (160 body bits -> 23 bytes)", () => {
    const pkt = encodeUnitStateUpdate0c({
      unitObjectIndex: 17,
      playDeathAnimation: true,
      isDead: true,
      isFeigningDeath: false,
      dropWeaponImmediately: true,
      hardPingAllowed: false,
      isViolent: true,
      ignoreFacingVector: false,
      damageRegionIndex: 3,
      damageYawAngle: 1.25,
      damageDirection2d: { x: 0.6, y: -0.8 },
      respawnTimerTicks: 150,
    });
    // 12 (frame hdr) + 7 (msg hdr) + 160 (body) = 179 bits -> ceil(179/8) = 23 bytes
    assert.equal(pkt.length, 23);
    const hdr = parseBitstreamHeader(pkt);
    assert.ok(hdr);
    assert.equal(hdr.messageType, MSG_UNIT_STATE_UPDATE);
    assert.equal(hdr.headerFlag, 0);

    const decoded = decodeUnitStateUpdate0c(pkt);
    assert.ok(decoded);
    assert.equal(decoded.unitObjectIndex, 17);
    assert.equal(decoded.playDeathAnimation, true);
    assert.equal(decoded.isDead, true);
    assert.equal(decoded.isFeigningDeath, false);
    assert.equal(decoded.dropWeaponImmediately, true);
    assert.equal(decoded.hardPingAllowed, false);
    assert.equal(decoded.isViolent, true);
    assert.equal(decoded.ignoreFacingVector, false);
    assert.equal(decoded.damageRegionIndex, 3);
    assert.ok(Math.abs(decoded.damageYawAngle - 1.25) < 1e-6);
    assert.ok(Math.abs(decoded.damageDirection2d.x - 0.6) < 1e-6);
    assert.ok(Math.abs(decoded.damageDirection2d.y - -0.8) < 1e-6);
    assert.equal(decoded.respawnTimerTicks, 150);

    // Zero / omitted damageDirection2d MUST force ignoreFacingVector = true
    const zeroDirPkt = encodeUnitStateUpdate0c({
      unitObjectIndex: 17,
      ignoreFacingVector: false,
      damageDirection2d: { x: 0, y: 0 },
      respawnTimerTicks: 90,
    });
    assert.equal(zeroDirPkt.length, 23);
    const zeroDirDecoded = decodeUnitStateUpdate0c(zeroDirPkt);
    assert.ok(zeroDirDecoded);
    assert.equal(zeroDirDecoded.ignoreFacingVector, true);
    assert.equal(zeroDirDecoded.respawnTimerTicks, 90);
  });

  it("buildPlayerDeathPackets enforces 0x0b -> 0x15 (deaths>=1) -> 0x18 -> 0x0c and never emits 0x00 or 0x04", () => {
    const pkts = buildPlayerDeathPackets({
      victimNetPlayerIndex: 2,
      victimObjectIndex: 25,
      victimKills: 1,
      victimDeaths: 1,
      victimSuicides: 0,
      respawnTimerTicks: 150,
      eventId: HUD_EVENT_KILLED,
      targetHandle: 1,
      damage0bAlreadySent: false,
      causerObjectIndex: 12,
      isViolent: true,
      attackerStats: {
        netPlayerIndex: 1,
        kills: 3,
        deaths: 0,
        suicides: 0,
      },
    });

    const msgIds = pkts.map((p) => p.msgId);
    assert.deepEqual(msgIds, [
      MSG_DAMAGE_EVENT,
      MSG_PLAYER_STATS,
      MSG_PLAYER_STATS,
      MSG_HUD_GAME_EVENT,
      MSG_UNIT_STATE_UPDATE,
    ]);
    assert.equal(pkts[0].scope, "unicast_victim");
    assert.equal(msgIds.includes(MSG_OBJECT_DELETE), false, "must never emit 0x00 on player death");
    assert.equal(msgIds.includes(MSG_UNIT_UPDATE), false, "must never emit 0x04 on player death");

    const idx15 = msgIds.indexOf(MSG_PLAYER_STATS);
    const idx18 = msgIds.indexOf(MSG_HUD_GAME_EVENT);
    const idx0c = msgIds.indexOf(MSG_UNIT_STATE_UPDATE);
    assert.ok(idx15 >= 0 && idx15 < idx0c, "0x15 must arrive BEFORE 0x0c");
    assert.ok(idx18 > idx15 && idx18 < idx0c, "0x18 must arrive between 0x15 and 0x0c");

    const stats15 = decodePlayerStats15(pkts[idx15].payload);
    assert.ok(stats15);
    assert.equal(stats15.playerIndex, 2);
    assert.equal(stats15.stats14?.[0], 1, "victim kills must be at stats14[0]");
    assert.ok((stats15.stats14?.[9] ?? 0) >= 1, "victim deaths must be >= 1 at stats14[9] before 0x0c");
    assert.equal(stats15.stats14?.[10], 0, "victim suicides must be at stats14[10]");

    const kill0c = decodeUnitStateUpdate0c(pkts[idx0c].payload);
    assert.ok(kill0c);
    assert.equal(pkts[idx0c].payload.length, 23);
    assert.equal(kill0c.unitObjectIndex, 25);
    assert.equal(kill0c.isDead, true);
    assert.equal(kill0c.playDeathAnimation, true);
    assert.equal(kill0c.isFeigningDeath, false);
    assert.equal(kill0c.isViolent, true);
    assert.equal(kill0c.ignoreFacingVector, true);
    assert.equal(kill0c.respawnTimerTicks, 150);

    // When 0x0b was already sent for the lethal hit, do not duplicate 0x0b
    const pktsNoDup0b = buildPlayerDeathPackets({
      victimNetPlayerIndex: 2,
      victimObjectIndex: 25,
      victimKills: 1,
      victimDeaths: 2,
      victimSuicides: 0,
      respawnTimerTicks: 90,
      eventId: HUD_EVENT_SUICIDE,
      targetHandle: HUD_EVENT_NONE_HANDLE,
      damage0bAlreadySent: true,
    });
    assert.deepEqual(
      pktsNoDup0b.map((p) => p.msgId),
      [MSG_PLAYER_STATS, MSG_HUD_GAME_EVENT, MSG_UNIT_STATE_UPDATE],
    );
  });

  it("consumeLocalPos23Update returns null while the player is dead", () => {
    const world = new WorldState(null, { respawnDelayTicks: 90 });
    const p = world.spawnPlayer(0, "Chief", 0);
    world.applyDamage(p, 500, { cause: "fall", instantKill: true });
    assert.equal(p.dead, true);

    for (let i = 0; i < 30; i++) {
      world.stepRespawns();
      assert.equal(world.consumeLocalPos23Update(0), null, "0x23 must not emit while dead");
    }
  });

  it("0x18 (HUD game event) round-trips all 3 fields (69 body bits -> 11 bytes)", () => {
    const pkt = encodeHudGameEvent18({
      playerIndex: 1,
      eventId: HUD_EVENT_SUICIDE,
      targetHandle: HUD_EVENT_NONE_HANDLE,
    });
    // 12 (frame hdr) + 7 (msg hdr) + 69 (body) = 88 bits -> 11 bytes exactly
    assert.equal(pkt.length, 11);
    const hdr = parseBitstreamHeader(pkt);
    assert.ok(hdr);
    assert.equal(hdr.messageType, MSG_HUD_GAME_EVENT);
    assert.equal(hdr.headerFlag, 0);

    const decoded = decodeHudGameEvent18(pkt);
    assert.ok(decoded);
    assert.equal(decoded.playerIndex, 1);
    assert.equal(decoded.eventId, HUD_EVENT_SUICIDE);
    assert.equal(decoded.targetHandle, HUD_EVENT_NONE_HANDLE);
  });
});

describe("WorldState Damage, Shield Recharge, Death & Respawn Events", () => {
  it("emits ordered damaged, periodic vitality recharge, died, and respawned events with reset 0x23 baseline", () => {
    const hookLog: string[] = [];
    const world = new WorldState(null, {
      respawnDelayTicks: 10,
      onPlayerDamaged: (_p, raw, shield, body, cause: DamageCause) => {
        hookLog.push(`damaged:${cause}:${raw.toFixed(1)}:${shield.toFixed(2)}:${body.toFixed(2)}`);
      },
      onPlayerDied: (_p, cause: DamageCause) => {
        hookLog.push(`died:${cause}`);
      },
      onPlayerRespawned: (_p, newUnitHandle) => {
        hookLog.push(`respawned:${newUnitHandle}`);
      },
    });

    const p = world.spawnPlayer(0, "Chief", 0);
    const initialObjectIndex = p.objectIndex;

    // 1. Non-lethal fall landing (impact velocity just above fallDamageMinVelPerTick = 0.1462569)
    p.airborne = true;
    p.position.z = p.floorZ + 0.05;
    p.vz = -0.16;
    world.stepPlayer(0);

    const dmgEvents = world.drainEvents();
    assert.equal(dmgEvents.length, 1);
    assert.equal(dmgEvents[0].type, "damaged");
    assert.equal(dmgEvents[0].cause, "fall");
    assert.ok(dmgEvents[0].shieldVitality < 1.0);
    assert.equal(dmgEvents[0].bodyVitality, 1.0);
    assert.equal(p.dead, false);

    // 2. Step through shield recharge delay + recharge time
    const totalRechargeTicks =
      world.physics.shieldRechargeDelayTicks + world.physics.shieldRechargeTimeTicks + 5;
    const vitalityEvents = [];
    for (let i = 0; i < totalRechargeTicks; i++) {
      world.stepPlayer(0);
      for (const ev of world.drainEvents()) {
        if (ev.type === "vitality") {
          vitalityEvents.push(ev);
        }
      }
    }
    assert.ok(vitalityEvents.length >= 2, "expected periodic shield recharge vitality events");
    const lastVit = vitalityEvents[vitalityEvents.length - 1];
    assert.equal(lastVit.shieldVitality, 1.0);
    assert.equal(lastVit.bodyVitality, 1.0);

    // Idle ticks after full recharge must not emit vitality spam
    for (let i = 0; i < 20; i++) {
      world.stepPlayer(0);
    }
    assert.equal(world.drainEvents().length, 0);

    // 3. Fatal drop from height
    p.updateId = 25;
    p.prevUpdateId = 24;
    p.airborne = true;
    p.position.x = 123.0;
    p.position.y = -45.0;
    p.position.z = p.floorZ + 0.05;
    p.vz = -0.35;
    world.stepPlayer(0);

    const deathEvents = world.drainEvents();
    assert.equal(deathEvents.length, 2);
    assert.equal(deathEvents[0].type, "damaged");
    assert.equal(deathEvents[0].cause, "fall");
    assert.equal(deathEvents[1].type, "died");
    assert.equal(deathEvents[1].cause, "fall");
    assert.equal(deathEvents[1].deaths, 1);
    assert.equal(deathEvents[1].suicides, 1);
    assert.equal(p.dead, true);

    // 4. Advance through FUN_0045bba0 clamped respawn timer (including suicide penalty)
    const respawnEvents = [];
    const waitTicks = p.respawnTimer;
    for (let i = 0; i < waitTicks; i++) {
      world.stepPlayer(0);
      for (const ev of world.drainEvents()) {
        respawnEvents.push(ev);
      }
    }
    assert.equal(respawnEvents.length, 1);
    const resp = respawnEvents[0];
    assert.equal(resp.type, "respawned");
    assert.equal(resp.oldObjectIndex, initialObjectIndex);
    assert.notEqual(resp.newObjectIndex, initialObjectIndex);
    assert.equal(p.objectIndex, resp.newObjectIndex);
    assert.equal(p.dead, false);
    assert.equal(p.bodyVitality, 1.0);
    assert.equal(p.shieldVitality, 1.0);

    // Verify 0x23 reconciliation baseline was reset to spawn point & current updateId
    assert.equal(p.prevUpdateId, p.updateId);
    assert.equal(p.prevPosition.x, resp.spawnPoint.x);
    assert.equal(p.prevPosition.y, resp.spawnPoint.y);
    assert.equal(p.prevPosition.z, resp.spawnPoint.z);

    // Verify callback hooks fired in exact order
    assert.equal(hookLog.length, 4);
    assert.ok(hookLog[0].startsWith("damaged:fall:"));
    assert.ok(hookLog[1].startsWith("damaged:fall:"));
    assert.equal(hookLog[2], "died:fall");
    assert.equal(hookLog[3], `respawned:${resp.newObjectIndex}`);
  });

  it("matches 30 Hz biped gravity, MP speeds/accel, crouch interpolation, and jump velocity parity", () => {
    assert.equal(GRAVITY_PER_TICK_SQ, Math.fround(0.0035651773));
    assert.equal(THROTTLE_DEADZONE_SQ, Math.fround(0.010000001));
    assert.equal(RUN_FORWARD_SPEED, 2.25);
    assert.equal(RUN_BACKWARD_SPEED, 2.0);
    assert.equal(RUN_SIDEWAYS_SPEED, 2.0);
    assert.equal(GROUND_ACCEL_PER_TICK, Math.fround(0.32 * Math.fround(1 / 30)));
    assert.equal(STANDING_HEIGHT, Math.fround(0.7));
    assert.equal(CROUCH_HEIGHT, Math.fround(0.5));
    assert.equal(CROUCH_TRANSITION_PER_TICK, Math.fround(1 / 6));
    assert.equal(JUMP_VELOCITY_PER_TICK, Math.fround(0.07));

    const world = new WorldState(null);
    const p = world.spawnPlayer(0, "Chief", 0);
    p.airborne = false;
    p.jumpTimer = 10;
    p.controlFlags = CONTROL_FLAG_CROUCH;
    world.stepPlayer(0);
    assert.ok(Math.abs(p.crouchScale - CROUCH_TRANSITION_PER_TICK) < 1e-6);

    p.controlFlags = CONTROL_FLAG_JUMP;
    world.stepPlayer(0);
    assert.equal(p.airborne, true);
    assert.ok(Math.abs(p.vz - JUMP_VELOCITY_PER_TICK) < 1e-6);
  });

  it("emits 0x04 shield stun/expiry and overshield charge/decay transitions", () => {
    const world = new WorldState(null);
    const p = world.spawnPlayer(0, "Chief", 0);

    // Shield hit: sets stun ticks = coll+0x10c * 30 (180), applyShield = true, shieldStunned = true
    world.applyDamage(p, 25, { cause: "bullet" });
    const hitEvents = world.drainEvents();
    const dmg = hitEvents.find((e) => e.type === "damaged");
    assert.ok(dmg && dmg.type === "damaged");
    assert.equal(dmg.applyShield, true);
    assert.equal(dmg.shieldStunned, true);
    assert.equal(p.shieldRechargeDelay, world.physics.shieldRechargeDelayTicks);

    // Encode 0x04 for shield hit and verify wire flags
    const hit04 = encodeUnitUpdate04({
      objectIndex: p.objectIndex,
      headerFlag2: dmg.applyShield,
      grenades: p.grenadeCounts,
      healthQuantized: 7,
      shieldQuantized: Math.round(dmg.shieldVitality * 0x15),
      shieldStunned: dmg.shieldStunned,
    });
    const decHit04 = decodeUnitUpdate04(hit04);
    assert.ok(decHit04);
    assert.equal(decHit04.headerFlag2, true);
    assert.equal(decHit04.shieldStunned, true);

    // Advance exactly shieldRechargeDelayTicks (180) ticks -> stun expires, vitality event emits shieldStunned = false
    let stunClearedEvent: any = null;
    for (let i = 0; i < world.physics.shieldRechargeDelayTicks; i++) {
      world.stepPlayer(0);
      for (const ev of world.drainEvents()) {
        if (ev.type === "vitality" && ev.shieldStunned === false) {
          stunClearedEvent = ev;
        }
      }
    }
    assert.ok(stunClearedEvent, "expected vitality event with shieldStunned=false when stun expires");
    assert.equal(p.shieldRechargeDelay, 0);

    // Next tick recharges by 1 / (30 * coll+0x110)
    const beforeRecharge = p.shieldVitality;
    world.stepPlayer(0);
    assert.ok(
      Math.abs(p.shieldVitality - Math.fround(beforeRecharge + 1 / world.physics.shieldRechargeTimeTicks)) < 1e-5,
    );

    // Overshield charge (+1/30/tick to 3.0) and MP decay (-1/1350/tick)
    p.shieldVitality = 1.0;
    p.overshieldChargeTicks = OVERSHIELD_CHARGE_TICKS;
    p.damageFlags |= 0x10;
    for (let i = 0; i < OVERSHIELD_CHARGE_TICKS; i++) {
      world.stepPlayer(0);
    }
    assert.ok(Math.abs(p.shieldVitality - OVERSHIELD_MAX_VITALITY) < 1e-4);
    assert.equal(p.overshieldChargeTicks, 0);
    assert.equal((p.damageFlags & 0x10) !== 0, false);
    assert.equal(OVERSHIELD_CHARGE_PER_TICK, Math.fround(1 / 30));
    assert.equal(OVERSHIELD_DECAY_PER_TICK, Math.fround(1 / 1350));

    // Next tick decays overshield by 1/1350
    const beforeDecay = p.shieldVitality;
    world.stepPlayer(0);
    assert.ok(Math.abs(p.shieldVitality - Math.fround(beforeDecay - OVERSHIELD_DECAY_PER_TICK)) < 1e-6);
  });
});
