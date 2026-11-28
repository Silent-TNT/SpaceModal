(function (root) {
  'use strict';

  function prepare(profile, length, width, budget) {
    if (profile?.schema !== 'skeleton_anchor_modes_v1' || !profile.clusters?.length) return [];
    const area = (length * width) / 1e6;
    const aspect = Math.max(length, width) / Math.min(length, width);
    const distance = o => Math.abs(Math.log(o.houseArea / area)) + Math.abs(o.houseAspect - aspect);

    // Filter clusters with usable rectangular stair observations; sort observations by envelope similarity
    const modes = profile.clusters.map(cluster => {
      const usable = cluster.observations
        .filter(o => Math.min(o.stair[2], o.stair[3]) >= 7 && Math.max(o.stair[2], o.stair[3]) <= 18)
        .sort((a, b) => distance(a) - distance(b) || a.case - b.case);
      const nearestD = usable.length ? distance(usable[0]) : 99;
      // Combine cluster prior frequency with local envelope similarity
      const weight = (1 + cluster.count) / (1 + nearestD);
      return {
        id: cluster.id,
        title: cluster.title,
        dominantDir: cluster.dominantDir,
        touchStairRate: cluster.touchStairRate,
        medians: cluster.medians,
        weight,
        observations: usable.slice(0, 24),
      };
    }).filter(m => m.observations.length > 0);

    if (!modes.length) return [];
    const total = modes.reduce((s, m) => s + m.weight, 0);
    const shares = modes.map(m => ({ ...m, share: Math.floor((budget * m.weight) / total) }));
    let rem = budget - shares.reduce((s, m) => s + m.share, 0);
    [...shares]
      .sort((a, b) => (budget * b.weight) / total - b.share - ((budget * a.weight) / total - a.share))
      .slice(0, rem)
      .forEach(m => m.share++);
    return shares.filter(m => m.share > 0);
  }

  function sample(nx, ny, r, mode, entryRoom) {
    if (!entryRoom || !mode?.observations?.length) return null;
    const clamp = (x, max) => Math.max(0, Math.min(max, x));
    const start = Math.floor(r() * mode.observations.length);
    const reflect = r() < 0.5;

    for (let j = 0; j < mode.observations.length; j++) {
      const o = mode.observations[(start + j) % mode.observations.length];
      const [sx, sy, rawSw, rawSh] = o.stair;
      const [ex, ey, rawEw, rawEh] = o.entry;
      const stairW = Math.min(nx - 4, Math.max(8, rawSw));
      const stairH = Math.min(ny - 4, Math.max(8, rawSh));
      if (stairW > nx || stairH > ny) continue;

      const minimum = Math.ceil(Math.max(1.2, entryRoom.minWidth) / 0.3);
      const targetCells = Math.max(minimum * minimum, Math.round((entryRoom.targetArea || 4.0) / 0.09));
      const cap = Math.min(
        entryRoom.resourceMaxArea ?? Infinity,
        Math.max(4.86, entryRoom.preferredAreaMax ?? entryRoom.targetArea * 1.25),
        Math.max(4.86, nx * ny * 0.09 * 0.09)
      );
      const maxCells = Math.floor(cap / 0.09);
      const entryW = Math.min(nx - 8, Math.max(minimum, Math.min(10, Math.round(Math.sqrt(targetCells * 1.2)))));
      const entryH = Math.min(ny - 8, Math.max(minimum, Math.min(8, Math.floor(Math.min(maxCells, targetCells) / entryW))));
      if (
        entryW < minimum || entryH < minimum ||
        entryW * entryH * 0.09 > cap + 1e-8 ||
        entryW * entryH * 0.09 < (entryRoom.resourceMinArea ?? entryRoom.minArea) - 1e-8
      ) continue;

      let stairX = clamp(Math.round(sx * nx), nx - stairW);
      let stairY = clamp(Math.round(sy * ny), ny - stairH);
      const side = 8;
      if (stairX > 0 && stairX < side) stairX = 0;
      if (nx - stairX - stairW > 0 && nx - stairX - stairW < side) stairX = nx - stairW;
      if (stairY > 0 && stairY < side) stairY = 0;
      if (ny - stairY - stairH > 0 && ny - stairY - stairH < side) stairY = ny - stairH;

      let entryX = clamp(Math.round(ex * nx), nx - entryW);
      let entryY = clamp(Math.round(ey * ny), ny - entryH);

      // Snap entryway to the outer boundary matching its true entry direction
      // so a solid-rectangle plan never traps the entryway inside other rooms.
      const dir = o.entryDir || 'S';
      if (dir === 'S') entryY = 0;
      else if (dir === 'N') entryY = ny - entryH;
      else if (dir === 'W') entryX = 0;
      else if (dir === 'E') entryX = nx - entryW;

      if (dir === 'S' || dir === 'N') {
        if (entryX > 0 && entryX < side) entryX = 0;
        if (nx - entryX - entryW > 0 && nx - entryX - entryW < side) entryX = nx - entryW;
      } else {
        if (entryY > 0 && entryY < side) entryY = 0;
        if (ny - entryY - entryH > 0 && ny - entryY - entryH < side) entryY = ny - entryH;
      }

      if (reflect) {
        if (dir === 'S' || dir === 'N') {
          stairX = nx - stairW - stairX;
          entryX = nx - entryW - entryX;
        } else {
          stairY = ny - stairH - stairY;
          entryY = ny - entryH - entryY;
        }
      }

      // Prevent overlap between entry and stairs
      if (entryX < stairX + stairW && stairX < entryX + entryW && entryY < stairY + stairH && stairY < entryY + entryH) {
        continue;
      }

      return {
        stairX,
        stairY,
        stairW,
        stairH,
        entryX,
        entryY,
        entryW,
        entryH,
        entryDir: dir,
        stairEvidence: {
          revision: 'skeleton_anchor_modes_v1',
          mode: mode.id,
          title: mode.title,
          entryDir: dir,
          sourceCase: o.case,
          templateMm: [stairW * 300, stairH * 300],
        },
      };
    }
    return null;
  }

  const api = { prepare, sample };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SkeletonAnchorModes = api;
})(globalThis);
