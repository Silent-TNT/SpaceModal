(function (root) {
  'use strict';
  const CELL = 300, LEVELS = 2, STOREY = 10;
  const TYPES = ['entryway', 'living_room', 'dining_room', 'kitchen', 'bedroom', 'bathroom',
    'corridor', 'stairs', 'utility', 'balcony', 'multi_purpose'];

  function isModularDimension(value) {
    return Number.isSafeInteger(value) && value > 0 && value % CELL === 0;
  }

  function encode(document) {
    const {x, y, z} = document.metadata.building_size;
    if (![x, y].every(isModularDimension) || z !== CELL * STOREY * LEVELS)
      throw Error('建筑尺寸须对齐300 mm模数，并包含两个3000 mm楼层');
    const groups = new Map();
    function add(key, type, source) {
      const group = groups.get(key) ?? {key, type, parts: []};
      if (group.type !== type) throw Error('功能组包含不同类型：' + key);
      const min = source.box_min.map(v => v / CELL), max = source.box_max.map(v => v / CELL);
      if ([...min, ...max].some(v => !Number.isInteger(v)) ||
          min.some((v, i) => v < 0 || v >= max[i] || max[i] > [x / CELL, y / CELL, z / CELL][i]) ||
          min[2] % STOREY || max[2] % STOREY)
        throw Error('体块越界、楼层高度错误或不满足模数：' + key);
      const floors = [1, 2].filter(f => min[2] < f * STOREY && max[2] >= f * STOREY);
      if (source.floors && (source.floors.length !== floors.length || floors.some(f => !source.floors.includes(f))))
        throw Error('楼层标注与体块高度不符：' + key);
      group.parts.push({id: source.id ?? source.part_id, min, max});
      groups.set(key, group);
    }
    for (const room of document.rooms) {
      if (!TYPES.includes(room.type)) throw Error('未知的功能类型：' + room.type);
      add(room.functional_group_id ?? room.id, room.type, room);
    }
    for (const reserve of document.undefined_reserve_regions ?? [])
      for (const part of reserve.parts ?? [reserve]) add(reserve.id, 'undefined_reserve', part);
    return {nx: x / CELL, ny: y / CELL, groups: [...groups.values()]};
  }

  function decode(graph) {
    const owners = Array.from({length: LEVELS}, () => new Int32Array(graph.nx * graph.ny).fill(-1));
    const conflicts = new Set();
    graph.groups.forEach((group, id) => {
      for (const {min, max} of group.parts)
        for (let f = min[2] / STOREY; f < max[2] / STOREY; f++)
          for (let y = min[1]; y < max[1]; y++)
            for (let x = min[0]; x < max[0]; x++) {
              const at = y * graph.nx + x, owner = owners[f][at];
              if (owner !== -1)
                conflicts.add(owner === id ? group.key : [graph.groups[owner].key, group.key].sort().join(' / '));
              owners[f][at] = id;
            }
    });
    return {owners, conflicts: [...conflicts]};
  }

  function describe(graph) {
    return graph.groups.map(group => {
      const floors = [0, 1].flatMap(floor => {
        const parts = group.parts.filter(p => p.min[2] <= floor * STOREY && p.max[2] >= (floor + 1) * STOREY);
        return parts.length ? [{floor, parts: parts.map(p => p.id)}] : [];
      });
      return {...group, floors, voidParts: group.type === 'living_room' ?
        group.parts.filter(p => p.min[2] === 0 && p.max[2] === 2 * STOREY).map(p => p.id) : []};
    });
  }

  function exportBoxes(graph) {
    return graph.groups.flatMap(group => group.parts.map(({id, min, max}) =>
      ({id, group: group.key, type: group.type, min: min.map(v => v * CELL), max: max.map(v => v * CELL)})));
  }

  function connected(owners, nx, ny, id) {
    const slab = nx * ny, occupancy = new Set();
    owners.forEach((floor, f) => floor.forEach((owner, i) => { if (owner === id) occupancy.add(i + slab * f); }));
    if (!occupancy.size) return false;
    const start = occupancy.values().next().value, pending = [start];
    occupancy.delete(start);
    for (let head = 0; head < pending.length; head++) {
      const i = pending[head], local = i % slab, x = local % nx, y = Math.floor(local / nx);
      const visit = n => { if (occupancy.delete(n)) pending.push(n); };
      if (x) visit(i - 1);
      if (x + 1 < nx) visit(i + 1);
      if (y) visit(i - nx);
      if (y + 1 < ny) visit(i + nx);
      visit(i < slab ? i + slab : i - slab);
    }
    return !occupancy.size;
  }

  function validate(graph) {
    const {owners, conflicts} = decode(graph);
    const disconnected = graph.groups.flatMap((group, id) => group.type !== 'undefined_reserve' &&
      !connected(owners, graph.nx, graph.ny, id) ? [group.key] : []);
    const stairs = describe(graph).filter(group => group.type === 'stairs');
    const spanningStairs = stairs.filter(group => group.floors.length === 2).length;
    return {accepted: !conflicts.length && !disconnected.length && spanningStairs > 0,
      conflicts, disconnected, spanningStairs,
      reservedCells: owners.reduce((sum, floor) => sum + floor.reduce((n, id) =>
        n + Number(graph.groups[id]?.type === 'undefined_reserve'), 0), 0)};
  }

  const api = {isModularDimension, encode, decode, describe, exportBoxes, validate};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DatasetSpace = api;
})(globalThis);
