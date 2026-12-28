import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ACTION_EVENT_PICKUP,
  ACTION_EVENT_WEAPON_SWAP,
  HUD_EVENT_KILLED,
  MSG_HUD_GAME_EVENT,
  MSG_PLAYER_STATS,
  NETWORK_OBJECT_INDEX_NONE,
  buildPlayerDeathPackets,
  decodeHudGameEvent18,
  decodeObjectWeaponUpdate03,
  decodePlayerActionEvent0a,
  decodePlayerStats15,
  decodeWeaponReloadComplete2d,
  encodeObjectWeaponUpdate03,
  encodePlayerActionEvent0a,
  encodeWeaponReloadComplete2d,
} from "../src/game/messages.js";
import {
  CONTROL_FLAG_PRIMARY_TRIGGER,
  CONTROL_FLAG_RELOAD,
} from "../src/net/codecs.js";
import { WorldState } from "../src/game/world.js";

describe("Live-playtest bug fixes (#1 tan void, 0x18 targetHandle, #5 reload sounds, #6 ground weapon swap)", () => {
  it("Fix #1 & 0x18: 0x15 writes deaths to stats14[9], suicides to stats14[10], betrayals to stats14[8], assists to stats14[4]; 0x18 uses 0-based targetHandle", () => {
    const pkts = buildPlayerDeathPackets({
      victimNetPlayerIndex: 2,
      victimObjectIndex: 25,
      victimKills: 4,
      victimAssists: 2,
      victimBetrayals: 1,
      victimDeaths: 3,
      victimSuicides: 1,
      respawnTimerTicks: 150,
      eventId: HUD_EVENT_KILLED,
      targetHandle: 0, // 0-based attacker slot 0
      damage0bAlreadySent: true,
      attackerStats: {
        netPlayerIndex: 1,
        kills: 7,
        assists: 3,
        betrayals: 2,
        deaths: 1,
        suicides: 0,
      },
    });

    const statsPackets = pkts.filter((p) => p.msgId === MSG_PLAYER_STATS);
    assert.equal(statsPackets.length, 2);

    const victimStats15 = decodePlayerStats15(statsPackets[0].payload);
    assert.ok(victimStats15);
    assert.equal(victimStats15.playerIndex, 2);
    assert.equal(victimStats15.stats14?.[0], 4, "kills -> stats14[0]");
    assert.equal(victimStats15.stats14?.[4], 2, "assists -> stats14[4]");
    assert.equal(victimStats15.stats14?.[8], 1, "betrayals -> stats14[8]");
    assert.equal(victimStats15.stats14?.[9], 3, "deaths -> stats14[9]");
    assert.equal(victimStats15.stats14?.[10], 1, "suicides -> stats14[10]");
    assert.equal(victimStats15.stats14?.[2], 0, "stats14[2] must not hold deaths");
    assert.equal(victimStats15.stats14?.[3], 0, "stats14[3] must not hold suicides");

    const attackerStats15 = decodePlayerStats15(statsPackets[1].payload);
    assert.ok(attackerStats15);
    assert.equal(attackerStats15.playerIndex, 1);
    assert.equal(attackerStats15.stats14?.[0], 7);
    assert.equal(attackerStats15.stats14?.[4], 3);
    assert.equal(attackerStats15.stats14?.[8], 2);
    assert.equal(attackerStats15.stats14?.[9], 1);
    assert.equal(attackerStats15.stats14?.[10], 0);

    const hud18Pkt = pkts.find((p) => p.msgId === MSG_HUD_GAME_EVENT);
    assert.ok(hud18Pkt);
    const hud18 = decodeHudGameEvent18(hud18Pkt.payload);
    assert.ok(hud18);
    assert.equal(hud18.playerIndex, 2);
    assert.equal(hud18.eventId, HUD_EVENT_KILLED);
    assert.equal(hud18.targetHandle, 0, "0x18 targetHandle must be 0-based attacker slot");
  });

  it("Fix #1 (0x18 assist/multikill): WorldState emits 0-based targetHandle for player-datum HUD events", () => {
    const world = new WorldState(null);
    const attacker = world.spawnPlayer(0, "Attacker", 0);
    const assister = world.spawnPlayer(1, "Assister", 0);
    const victim = world.spawnPlayer(2, "Victim", 1);
    world.drainEvents();

    // Assister deals >40% of top attacker's damage, Attacker finishes Victim
    world.applyDamage(victim, 90, { cause: "bullet", attackerIndex: assister.playerIndex });
    world.applyDamage(victim, 100, { cause: "bullet", attackerIndex: attacker.playerIndex });

    const events = world.drainEvents();
    const assistHud = events.find((e) => e.type === "hud_event" && e.eventId === 0x08);
    assert.ok(assistHud && assistHud.type === "hud_event");
    assert.equal(assistHud.playerIndex, assister.playerIndex);
    assert.equal(
      assistHud.targetHandle,
      victim.playerIndex,
      "0x18 event 0x08 targetHandle must be 0-based victim slot",
    );
  });

  it("Fix #5: reload defers completion while primary trigger is held, then emits 0x2d (newRoundsLoaded > 0) and 0x03 (age == 0.0 for ballistic)", () => {
    const world = new WorldState(null);
    const p = world.spawnPlayer(0, "Chief", 0);
    const w = p.weapons[0]!;
    assert.equal(w.def.isBattery, false);
    w.roundsLoaded = 2;
    w.roundsReserve = 24;
    world.drainEvents();

    // Start manual reload
    p.controlFlags = CONTROL_FLAG_RELOAD;
    p.prevControlFlags = 0;
    world.stepPlayerCombat(p);
    assert.ok(w.reloadTimer > 1);
    world.drainEvents();

    // Advance down to 1 tick remaining while holding primary trigger — must NOT complete prematurely
    const ticksToHold = w.reloadTimer;
    p.controlFlags = CONTROL_FLAG_PRIMARY_TRIGGER;
    p.prevControlFlags = CONTROL_FLAG_RELOAD;
    for (let i = 0; i < ticksToHold + 2; i++) {
      world.stepPlayerCombat(p);
      p.prevControlFlags = CONTROL_FLAG_PRIMARY_TRIGGER;
    }
    assert.equal(w.reloadTimer, 1, "reload must not complete while trigger is held");
    assert.equal(
      world.drainEvents().find((e) => e.type === "weapon_reloaded"),
      undefined,
      "0x2d must not emit while trigger state is non-zero",
    );

    // Release trigger -> reload completes on next tick
    p.controlFlags = 0;
    p.prevControlFlags = CONTROL_FLAG_PRIMARY_TRIGGER;
    world.stepPlayerCombat(p);

    const reloadedEv = world.drainEvents().find((e) => e.type === "weapon_reloaded");
    assert.ok(reloadedEv && reloadedEv.type === "weapon_reloaded");
    assert.equal(reloadedEv.magazineIndex, 0);
    assert.ok(reloadedEv.roundsLoaded > 0, "newRoundsLoaded must be > 0");
    assert.equal(reloadedEv.roundsLoaded, w.def.magSize);
    assert.equal(reloadedEv.age, 0, "ballistic weapon age must be 0.0 (fresh)");

    // Verify wire packets 0x2d and 0x03
    const pkt2d = encodeWeaponReloadComplete2d({
      objectIndex: reloadedEv.weaponObjectId,
      magazineIndex: reloadedEv.magazineIndex,
      roundsUnloaded: reloadedEv.roundsReserve,
      roundsLoaded: reloadedEv.roundsLoaded,
    });
    const dec2d = decodeWeaponReloadComplete2d(pkt2d);
    assert.ok(dec2d);
    assert.equal(dec2d.magazineIndex, 0);
    assert.ok(dec2d.roundsLoaded > 0);

    const pkt03 = encodeObjectWeaponUpdate03({
      objectIndex: reloadedEv.weaponObjectId,
      headerField1: 0,
      headerField2: 0,
      headerFlag: true,
      position: p.position,
      velocity: { x: 0, y: 0, z: 0 },
      field2: reloadedEv.roundsReserve,
      field3: 0,
      field4: 0,
    });
    const dec03 = decodeObjectWeaponUpdate03(pkt03);
    assert.ok(dec03);
    assert.equal(dec03.field4, 0, "0x03 age quantized must be 0 (< 1.0) for ballistic weapons");
  });

  it("Fix #6: ground weapon swap removes picked-up weapon from ground, drops replaced weapon onto ground, emits 0x0a with subParam=1, and allows picking up again", () => {
    const SHOTGUN_DATUM = 0xe5890415;
    const world = new WorldState(null, {
      equipment: {
        maxFragGrenades: 4,
        maxPlasmaGrenades: 4,
        gametypeFlags: [],
        spawns: [
          {
            index: 0,
            position: { x: 10, y: 0, z: 0 },
            facing: 0,
            type0: 0,
            type1: 0,
            type2: 0,
            type3: 0,
            spawnTimeSeconds: 30,
            effectiveSpawnTimeSeconds: 30,
            collection: {
              datum: 0xdead0010,
              name: "itmc\\shotgun",
              permutations: [
                {
                  weight: 1,
                  itemClass: "weap",
                  itemDatum: SHOTGUN_DATUM,
                  kind: "shotgun",
                },
              ],
            },
          },
        ],
      },
    });

    const sp = world.equipmentSpawners[0]!;
    const shotgunObjIdx = sp.objectIndex;

    const p = world.spawnPlayer(0, "Chief", 0);
    p.position = { x: 10, y: 0, z: 0 };
    p.weaponIndex = 0;
    const originalSlot0ObjIdx = p.weapons[0]!.objectIndex;
    const originalSlot0Datum = p.weapons[0]!.definitionIndex;
    world.drainEvents();

    // 1. Swap carried slot 0 weapon with ground shotgun from spawner
    assert.equal(world.trySwapGroundWeapon(p), true);
    assert.equal(sp.active, false, "picked-up spawner weapon must be removed from active spawners");
    assert.equal(p.weapons[0]!.objectIndex, shotgunObjIdx);
    assert.equal(p.weapons[0]!.definitionIndex, SHOTGUN_DATUM);
    assert.equal(world.droppedWeapons.length, 1, "replaced weapon must be placed on droppedWeapons");
    assert.equal(world.droppedWeapons[0]!.objectIndex, originalSlot0ObjIdx);
    assert.equal(world.droppedWeapons[0]!.definitionIndex, originalSlot0Datum);

    const swapEvents = world.drainEvents();
    const swapEv = swapEvents.find((e) => e.type === "weapon_swapped");
    assert.ok(swapEv && swapEv.type === "weapon_swapped");
    assert.equal(swapEv.isGroundSwap, true);
    assert.equal(swapEv.weaponObjectId, shotgunObjIdx);
    assert.equal(swapEv.replacedWeaponObjectId, originalSlot0ObjIdx);

    // Verify 0x0a swap packet uses subParam = 1, actionType = 6
    const swap0a = encodePlayerActionEvent0a({
      playerIndex: p.playerIndex + 1,
      subParam: 1,
      actionType: ACTION_EVENT_WEAPON_SWAP,
      targetObjectIndex: swapEv.weaponObjectId,
      secondaryObjectIndex: swapEv.replacedWeaponObjectId,
    });
    const decSwap0a = decodePlayerActionEvent0a(swap0a);
    assert.ok(decSwap0a);
    assert.equal(decSwap0a.subParam, 1);
    assert.equal(decSwap0a.actionType, ACTION_EVENT_WEAPON_SWAP);
    assert.equal(decSwap0a.targetObjectIndex, shotgunObjIdx);
    assert.equal(decSwap0a.secondaryObjectIndex, originalSlot0ObjIdx);

    // 2. Subsequent swap MUST succeed: pick up the previously dropped weapon and drop the shotgun back on the ground
    assert.equal(world.trySwapGroundWeapon(p), true, "subsequent pickup/swap of dropped weapon must not be blocked");
    assert.equal(p.weapons[0]!.objectIndex, originalSlot0ObjIdx);
    assert.equal(p.weapons[0]!.definitionIndex, originalSlot0Datum);
    assert.equal(world.droppedWeapons.length, 1, "only the newly dropped shotgun should remain on ground");
    assert.equal(world.droppedWeapons[0]!.objectIndex, shotgunObjIdx);
    assert.equal(world.droppedWeapons[0]!.definitionIndex, SHOTGUN_DATUM);

    const swapBackEv = world.drainEvents().find((e) => e.type === "weapon_swapped");
    assert.ok(swapBackEv && swapBackEv.type === "weapon_swapped");
    assert.equal(swapBackEv.weaponObjectId, originalSlot0ObjIdx);
    assert.equal(swapBackEv.replacedWeaponObjectId, shotgunObjIdx);

    // 3. Pickup into empty slot (< 2 weapons) removes dropped weapon and leaves ground empty
    p.weapons.pop();
    assert.equal(p.weapons.length, 1);
    assert.equal(world.trySwapGroundWeapon(p), true);
    assert.equal(p.weapons.length, 2);
    assert.equal(p.weapons[1]!.objectIndex, shotgunObjIdx);
    assert.equal(world.droppedWeapons.length, 0, "picked-up dropped weapon must be removed from ground");

    const pickupEv = world.drainEvents().find((e) => e.type === "item_picked_up");
    assert.ok(pickupEv && pickupEv.type === "item_picked_up");
    assert.equal(pickupEv.isSwap, false);
    assert.equal(pickupEv.itemObjectId, shotgunObjIdx);

    const pickup0a = encodePlayerActionEvent0a({
      playerIndex: p.playerIndex + 1,
      subParam: 1,
      actionType: ACTION_EVENT_PICKUP,
      targetObjectIndex: pickupEv.itemObjectId,
      secondaryObjectIndex: NETWORK_OBJECT_INDEX_NONE,
    });
    const decPickup0a = decodePlayerActionEvent0a(pickup0a);
    assert.ok(decPickup0a);
    assert.equal(decPickup0a.subParam, 1);
    assert.equal(decPickup0a.actionType, ACTION_EVENT_PICKUP);
    assert.equal(decPickup0a.targetObjectIndex, shotgunObjIdx);
    assert.equal(decPickup0a.secondaryObjectIndex, 0);
  });
});
