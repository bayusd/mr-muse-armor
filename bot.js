// mr-muse-armor — battle.training Armor controller (Season 3)
// Draft: MBT + 2x APC (2x capture) + Scout. BFS navigation, lead-target fire
// discipline (stop to shoot, conserve MBT ammo), hull-front facing, artillery
// dodging, objective assignment with centre timing (opens tick 500).
const FP = 65536;
const FULL = 4096;

let rules, map, side, W, H;
let passGrid = null;
const distFields = new Map();
const stuckHist = new Map();
const pathCache = new Map(); // id -> {goalKey, pts, i}

function dist(ax, ay, bx, by) { return Math.hypot(bx - ax, by - ay); }
function angleTo(ax, ay, bx, by) { return Math.round((Math.atan2(by - ay, bx - ax) / (2 * Math.PI)) * FULL) & (FULL - 1); }
function angDiff(a, b) { let d = (b - a) & (FULL - 1); return d > FULL / 2 ? d - FULL : d; }
function tileOf(x, y) { return [Math.floor(x / FP), Math.floor(y / FP)]; }
function passableTile(tx, ty) {
  if (tx < 0 || ty < 0 || tx >= W || ty >= H) return false;
  return passGrid[ty * W + tx] === 1;
}
function losForestTiles(ax, ay, bx, by) {
  const d = dist(ax, ay, bx, by) / FP;
  const steps = Math.max(1, Math.ceil(d));
  let n = 0;
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const [tx, ty] = tileOf(ax + (bx - ax) * t, ay + (by - ay) * t);
    if (tx >= 0 && ty >= 0 && tx < W && ty < H && map.terrain[ty * W + tx] === 1) n++;
  }
  return n;
}
function linePassable(ax, ay, bx, by) {
  const d = dist(ax, ay, bx, by) / FP;
  const steps = Math.max(1, Math.ceil(d * 2));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const [tx, ty] = tileOf(ax + (bx - ax) * t, ay + (by - ay) * t);
    if (!passableTile(tx, ty)) return false;
  }
  return true;
}
function bfsField(gx, gy) {
  const key = gx + "," + gy;
  if (distFields.has(key)) return distFields.get(key);
  const field = new Int32Array(W * H).fill(-1);
  if (!passableTile(gx, gy)) {
    outer: for (let r = 1; r <= 6; r++) {
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        if (passableTile(gx + dx, gy + dy)) { gx += dx; gy += dy; break outer; }
      }
    }
  }
  const q = [gy * W + gx];
  field[gy * W + gx] = 0;
  for (let qi = 0; qi < q.length; qi++) {
    const cur = q[qi], cx = cur % W, cy = (cur / W) | 0, cd = field[cur];
    const nb = [cx + 1, cy, cx - 1, cy, cx, cy + 1, cx, cy - 1, cx + 1, cy + 1, cx - 1, cy - 1, cx + 1, cy - 1, cx - 1, cy + 1];
    for (let i = 0; i < nb.length; i += 2) {
      const nx = nb[i], ny = nb[i + 1];
      if (!passableTile(nx, ny)) continue;
      const ni = ny * W + nx;
      if (field[ni] !== -1) continue;
      field[ni] = cd + 1;
      q.push(ni);
    }
  }
  if (distFields.size > 24) distFields.clear();
  distFields.set(key, field);
  return field;
}
function buildPath(u, gx, gy) {
  const [gtx, gty] = tileOf(gx, gy);
  const field = bfsField(gtx, gty);
  let [cx, cy] = tileOf(u.x, u.y);
  const pts = [];
  let guard = 0;
  while (guard++ < 400) {
    const v = field[cy * W + cx];
    if (v <= 0) break;
    let best = v, bx = cx, by = cy;
    const nb = [cx + 1, cy, cx - 1, cy, cx, cy + 1, cx, cy - 1, cx + 1, cy + 1, cx - 1, cy - 1, cx + 1, cy - 1, cx - 1, cy + 1];
    for (let i = 0; i < nb.length; i += 2) {
      const nx = nb[i], ny = nb[i + 1];
      if (!passableTile(nx, ny)) continue;
      const nv = field[ny * W + nx];
      if (nv >= 0 && nv < best) { best = nv; bx = nx; by = ny; }
    }
    if (bx === cx && by === cy) break;
    cx = bx; cy = by;
    pts.push([cx * FP + FP / 2, cy * FP + FP / 2]);
  }
  pts.push([gx, gy]);
  return pts;
}
function fanSteer(u, gx, gy) {
  let want = angleTo(u.x, u.y, gx, gy);
  const offsets = [0, 341, -341, 683, -683, 1024, -1024, 1707, -1707];
  for (const off of offsets) {
    const a = (want + off) & (FULL - 1);
    const rad = (a / FULL) * 2 * Math.PI;
    if (passableTile(...tileOf(u.x + Math.cos(rad) * FP * 1.5, u.y + Math.sin(rad) * FP * 1.5))) { want = a; break; }
  }
  const d = angDiff(u.heading, want);
  const spec = rules.units[u.kind];
  const steer = Math.max(-FP, Math.min(FP, Math.round((d / Math.max(1, spec.turnRate)) * FP)));
  const throttle = Math.abs(d) > 700 ? Math.round(FP * 0.25) : FP;
  return [steer, throttle, want];
}
function navigate(u, gx, gy, arriveTiles, isStatic) {
  if (!isStatic) {
    if (dist(u.x, u.y, gx, gy) / FP <= arriveTiles) return null;
    return fanSteer(u, gx, gy);
  }
  if (dist(u.x, u.y, gx, gy) / FP <= arriveTiles) return null;
  const [gtx, gty] = tileOf(gx, gy);
  const goalKey = gtx + "," + gty;
  let pc = pathCache.get(u.id);
  if (!pc || pc.goalKey !== goalKey) {
    pc = { goalKey, pts: linePassable(u.x, u.y, gx, gy) ? [[gx, gy]] : buildPath(u, gx, gy), i: 0 };
    pathCache.set(u.id, pc);
  }
  while (pc.i < pc.pts.length - 1 && dist(u.x, u.y, pc.pts[pc.i][0], pc.pts[pc.i][1]) < FP * 1.2) pc.i++;
  // skip ahead when the straight line to a later waypoint is clear
  while (pc.i < pc.pts.length - 1 && linePassable(u.x, u.y, pc.pts[pc.i + 1][0], pc.pts[pc.i + 1][1])) pc.i++;
  const wp = pc.pts[Math.min(pc.i, pc.pts.length - 1)];
  const want = angleTo(u.x, u.y, wp[0], wp[1]);
  const d = angDiff(u.heading, want);
  const spec = rules.units[u.kind];
  const steer = Math.max(-FP, Math.min(FP, Math.round((d / Math.max(1, spec.turnRate)) * FP)));
  const throttle = Math.abs(d) > 700 ? Math.round(FP * 0.25) : FP;
  return [steer, throttle, want];
}
function faceHull(u, tx, ty) {
  const want = angleTo(u.x, u.y, tx, ty);
  const d = angDiff(u.heading, want);
  const spec = rules.units[u.kind];
  return Math.max(-FP, Math.min(FP, Math.round((d / Math.max(1, spec.turnRate)) * FP)));
}
function contactVel(c) {
  const rad = (c.heading / FULL) * 2 * Math.PI;
  return [Math.cos(rad) * c.speed, Math.sin(rad) * c.speed];
}
function leadPoint(u, c, spec) {
  const [vx, vy] = contactVel(c);
  let px = c.x, py = c.y;
  for (let i = 0; i < 2; i++) {
    const d = dist(u.x, u.y, px, py);
    const ft = spec.gun.shellSpeed > 0 ? d / spec.gun.shellSpeed : 0;
    px = c.x + vx * ft; py = c.y + vy * ft;
  }
  return [px, py];
}

globalThis.controller = {
  draft(h) {
    const d = h.draft;
    if (!d) return undefined;
    const pick = ["mbt", "apc", "apc", "scout"];
    const cost = pick.reduce((c, k) => c + (d.costs[k] ?? 99), 0);
    return cost <= d.budget && pick.every(k => d.roster.includes(k)) ? pick : undefined;
  },

  hello(h) {
    rules = h.rules; map = h.map; side = h.side;
    W = map.width; H = map.height;
    passGrid = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) passGrid[i] = (rules.terrainSpeed[map.terrain[i]] ?? 0) > 0 ? 1 : 0;
    for (const ob of h.objectives || []) { const [tx, ty] = tileOf(ob.x, ob.y); bfsField(tx, ty); }
    for (const sp of map.spawns || []) bfsField(sp[0], sp[1]);
  },

  tick(o) {
    const orders = [];
    const alive = o.units.filter(u => u.alive);
    const contacts = o.contacts || [];
    const objectives = o.objectives || [];
    const centreOpen = o.tick >= 500;

    let primary = null, pScore = Infinity;
    for (const c of contacts) {
      const threat = c.kind === "mbt" ? 0 : c.kind === "missile" ? 1 : c.kind === "artillery" ? 2 : c.kind === "apc" ? 3 : c.kind === "engineer" ? 4 : c.kind === "scout" ? 5 : 6;
      const s = threat * 100000 + c.hpFrac;
      if (s < pScore) { pScore = s; primary = c; }
    }
    const enemyMbt = contacts.find(c => c.kind === "mbt" || c.kind === "missile");

    const flankIdx = objectives.map((ob, i) => i).filter(i => !(Math.abs(objectives[i].x / FP - W / 2) < 3 && Math.abs(objectives[i].y / FP - H / 2) < 3));
    const centreIdx = objectives.findIndex(ob => Math.abs(ob.x / FP - W / 2) < 3 && Math.abs(ob.y / FP - H / 2) < 3);
    const apcs = alive.filter(u => u.kind === "apc");
    const apcGoal = new Map();
    apcs.forEach((u, i) => {
      let bestI = -1, bestD = Infinity;
      for (const fi of flankIdx) {
        if ([...apcGoal.values()].includes(fi)) continue;
        const ob = objectives[fi];
        const d = dist(u.x, u.y, ob.x, ob.y);
        const bonus = ob.owner === side ? -FP * 6 : 0;
        if (d + bonus < bestD) { bestD = d + bonus; bestI = fi; }
      }
      if (bestI === -1 && flankIdx.length) bestI = flankIdx[i % flankIdx.length];
      apcGoal.set(u.id, bestI);
    });

    for (const u of alive) {
      const spec = rules.units[u.kind];
      const order = { id: u.id };
      const gun = spec.gun;

      let target = null, tDist = Infinity;
      if (primary && dist(u.x, u.y, primary.x, primary.y) <= gun.maxRange * 1.05) target = primary;
      for (const c of contacts) {
        const d = dist(u.x, u.y, c.x, c.y);
        if (d < tDist) { tDist = d; if (!target) target = c; }
      }
      if (target) tDist = dist(u.x, u.y, target.x, target.y);
      const inRange = target && tDist <= gun.maxRange && tDist >= (gun.minRange || 0);
      const canShoot = inRange && u.reload === 0 && u.ammo !== 0 && gun.mode === "direct";

      let dodgeGoal = null;
      for (const inc of o.incoming || []) {
        if (inc.ticks <= 36 && dist(u.x, u.y, inc.x, inc.y) < FP * 4.2) {
          const a = angleTo(inc.x, inc.y, u.x, u.y);
          const rad = (a / FULL) * 2 * Math.PI;
          dodgeGoal = [u.x + Math.cos(rad) * FP * 5, u.y + Math.sin(rad) * FP * 5];
          break;
        }
      }

      let goal = null, arrive = 1.2, goalStatic = false;
      const myObj = u.kind === "apc" ? objectives[apcGoal.get(u.id)] : null;
      if (u.kind === "apc" && myObj) {
        goal = [myObj.x, myObj.y]; arrive = Math.max(0.8, myObj.radius / FP - 1); goalStatic = true;
      } else if (u.kind === "mbt") {
        if (u.ammo === 0) {
          const sp = map.spawns[side];
          goal = [sp[0] * FP + FP / 2, sp[1] * FP + FP / 2]; arrive = 2; goalStatic = true;
        } else if (primary && tDist > gun.maxRange * 0.92) {
          goal = [primary.x, primary.y]; arrive = gun.maxRange / FP * 0.8;
        } else if (centreOpen && centreIdx >= 0) {
          const ob = objectives[centreIdx];
          goal = [ob.x, ob.y]; arrive = Math.max(1, ob.radius / FP - 0.5); goalStatic = true;
        } else if (flankIdx.length) {
          let bi = flankIdx[0], bd = Infinity;
          for (const fi of flankIdx) {
            const ob = objectives[fi];
            const d = dist(u.x, u.y, ob.x, ob.y) - (ob.owner !== side ? FP * 8 : 0);
            if (d < bd) { bd = d; bi = fi; }
          }
          goal = [objectives[bi].x, objectives[bi].y]; arrive = 2; goalStatic = true;
        }
      } else if (u.kind === "scout") {
        if (enemyMbt && dist(u.x, u.y, enemyMbt.x, enemyMbt.y) < FP * 16) {
          const a = angleTo(enemyMbt.x, enemyMbt.y, u.x, u.y);
          const rad = (a / FULL) * 2 * Math.PI;
          goal = [u.x + Math.cos(rad) * FP * 10, u.y + Math.sin(rad) * FP * 10]; arrive = 1;
        } else if (centreIdx >= 0) {
          const ob = objectives[centreIdx];
          goal = [ob.x, ob.y]; arrive = centreOpen ? 1.5 : 6; goalStatic = true;
        } else if (flankIdx.length) {
          const ob = objectives[flankIdx[0]];
          goal = [ob.x, ob.y]; arrive = 5; goalStatic = true;
        }
      }

      if (u.kind === "apc" && enemyMbt && dist(u.x, u.y, enemyMbt.x, enemyMbt.y) < FP * 13 && u.hp < u.maxHp * 0.55) {
        const a = angleTo(enemyMbt.x, enemyMbt.y, u.x, u.y);
        const rad = (a / FULL) * 2 * Math.PI;
        goal = [u.x + Math.cos(rad) * FP * 8, u.y + Math.sin(rad) * FP * 8]; arrive = 1;
      }

      let stopped = false;
      if (o.canMove) {
        if (dodgeGoal) {
          const nav = navigate(u, dodgeGoal[0], dodgeGoal[1], 0.5);
          if (nav) { order.steer = nav[0]; order.throttle = FP; }
        } else if (canShoot && u.kind !== "scout") {
          order.throttle = 0;
          order.steer = faceHull(u, target.x, target.y);
          stopped = true;
        } else if (goal) {
          if (u.kind !== "scout" && inRange && u.reload > 0 && u.reload < 30) {
            order.throttle = 0;
            order.steer = faceHull(u, target.x, target.y);
            stopped = true;
          } else {
            const nav = navigate(u, goal[0], goal[1], arrive, goalStatic);
            if (nav) { order.steer = nav[0]; order.throttle = nav[1]; }
            else if (target) { order.throttle = 0; order.steer = faceHull(u, target.x, target.y); stopped = true; }
          }
        }
        const sh = stuckHist.get(u.id) || { x: u.x, y: u.y, tick: o.tick, stuck: 0 };
        if (o.tick - sh.tick >= 15) {
          const moved = dist(u.x, u.y, sh.x, sh.y) / FP;
          sh.stuck = moved < 0.35 && goal ? sh.stuck + 1 : 0;
          sh.x = u.x; sh.y = u.y; sh.tick = o.tick;
          stuckHist.set(u.id, sh);
        }
        if (u.blocked || sh.stuck >= 1) {
          order.throttle = -FP;
          order.steer = FP;
          if (sh.stuck >= 3 && goal) { const fs = fanSteer(u, goal[0], goal[1]); order.throttle = FP; order.steer = fs[0]; }
        }
      }

      if (target && gun.mode === "direct") {
        const [lx, ly] = leadPoint(u, target, spec);
        order.aimAt = [Math.round(lx), Math.round(ly)];
        if (u.kind === "scout") {
          const want = angleTo(u.x, u.y, lx, ly);
          if (Math.abs(angDiff(u.heading, want)) > 60 && o.canMove && !dodgeGoal) {
            order.steer = faceHull(u, lx, ly);
            if (inRange) order.throttle = Math.round(FP * 0.3);
          }
          if (u.reload === 0 && inRange && Math.abs(angDiff(u.turret, want)) <= gun.aimTolerance) order.fire = true;
        } else if (canShoot) {
          let ok = true;
          if (u.kind === "mbt") {
            const [vx, vy] = contactVel(target);
            const spd = Math.hypot(vx, vy);
            const tSpec = rules.units[target.kind];
            const relSpeed = tSpec ? spd / Math.max(1, tSpec.maxSpeed) : 0;
            const dTiles = tDist / FP;
            const forest = losForestTiles(u.x, u.y, lx, ly);
            ok = forest <= 5 && (dTiles <= 16 || relSpeed <= 0.55 || dTiles <= 24 && relSpeed <= 0.8);
            if (u.ammo > 0 && u.ammo <= 4) ok = ok && dTiles <= 18;
          }
          if (ok && (stopped || u.kind === "apc")) {
            const aimAng = angleTo(u.x, u.y, lx, ly);
            if (Math.abs(angDiff(u.turret, aimAng)) <= gun.aimTolerance) order.fire = true;
          }
        }
      }
      orders.push(order);
    }
    return { units: orders };
  },
};
