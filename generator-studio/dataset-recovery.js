(function (root) {
  'use strict';
  const Space = typeof module !== 'undefined' && module.exports ? require('./dataset-space.js') : root.DatasetSpace;

  function shape(group) {
    const x = Math.min(...group.parts.map(p => p.min[0])), y = Math.min(...group.parts.map(p => p.min[1]));
    const w = Math.max(...group.parts.map(p => p.max[0])) - x, h = Math.max(...group.parts.map(p => p.max[1])) - y;
    const parts = group.parts.map(({id, min, max}) => ({
      id, min: [min[0] - x, min[1] - y, min[2]], max: [max[0] - x, max[1] - y, max[2]]
    }));
    return {x, y, w, h, parts};
  }

  function anchor(graph) {
    const entry = graph.groups.find(group => group.type === 'entryway');
    if (!entry) return [.5, 0];
    const {x, y, w, h} = shape(entry);
    return [(x + w / 2) / graph.nx, (y + h / 2) / graph.ny];
  }

  function learn(graphs) {
    const templates = [];
    for (const graph of graphs) {
      const [ex, ey] = anchor(graph);
      for (const group of Space.describe(graph)) {
        if (!['stairs', 'living_room'].includes(group.type) || group.floors.length !== 2) continue;
        const template = shape(group);
        const local = {nx: template.w, ny: template.h, groups: [{...group, parts: template.parts}]};
        if (Space.validate(local).disconnected.length) continue;
        templates.push({...template, type: group.type, nx: graph.nx, ny: graph.ny, ex, ey,
          dx: (template.x + template.w / 2) / graph.nx - ex,
          dy: (template.y + template.h / 2) / graph.ny - ey});
      }
    }
    return templates;
  }

  function occupancyPrefix(owners, nx, ny) {
    const stride = nx + 1;
    const sums = owners.map(grid => {
      const table = new Int32Array(stride * (ny + 1));
      for (let y = 1; y <= ny; y++) for (let x = 1; x <= nx; x++) {
        const at = y * stride + x;
        table[at] = table[at - 1] + table[at - stride] - table[at - stride - 1] + Number(grid[(y - 1) * nx + x - 1] >= 0);
      }
      return table;
    });
    return (floor, x0, y0, x1, y1) => {
      const table = sums[floor];
      return table[y1 * stride + x1] - table[y1 * stride + x0] - table[y0 * stride + x1] + table[y0 * stride + x0];
    };
  }

  function components(mask, nx, ny) {
    const seen = new Uint8Array(mask.length), result = [];
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i] || seen[i]) continue;
      const cells = [i];
      seen[i] = 1;
      for (let head = 0; head < cells.length; head++) {
        const at = cells[head], x = at % nx, y = Math.floor(at / nx);
        const visit = j => { if (mask[j] && !seen[j]) {seen[j] = 1; cells.push(j);} };
        if (x) visit(at - 1);
        if (x < nx - 1) visit(at + 1);
        if (y) visit(at - nx);
        if (y < ny - 1) visit(at + nx);
      }
      result.push(cells);
    }
    return result;
  }

  function rowBoxes(cells, nx, z0, z1) {
    cells.sort((a, b) => a - b);
    const parts = [], active = new Map();
    for (let i = 0; i < cells.length;) {
      const start = cells[i], y = Math.floor(start / nx);
      let end = start;
      while (cells[++i] === end + 1 && Math.floor(cells[i] / nx) === y) end++;
      const x0 = start % nx, x1 = end % nx + 1, key = x0 + ':' + x1;
      const previous = active.get(key);
      if (previous?.max[1] === y) previous.max[1]++;
      else {
        const box = {min:[x0,y,z0], max:[x1,y+1,z1]};
        active.set(key, box);
        parts.push(box);
      }
    }
    return parts;
  }

  function gapPlacements(owners, nx, ny, type, templates) {
    if (!templates.length) return [];
    const common = owners[0].map((id, i) => Number(id < 0 && owners[1][i] < 0));
    const shared = components(common, nx, ny);
    const reasonable = cells => cells.length >= 4 && cells.length <= Math.max(...templates.map(t => t.w * t.h)) * 2;
    const shapes = [];
    if (type === 'stairs') {
      for (const cells of shared.filter(reasonable)) shapes.push(rowBoxes(cells, nx, 0, 20));
    } else {
      const lower = components(owners[0].map(id => Number(id < 0)), nx, ny);
      const upperIds = new Int32Array(nx * ny).fill(-1);
      for (const [i, cells] of shared.entries()) for (const cell of cells) upperIds[cell] = i;
      for (const lowerCells of lower.filter(reasonable)) {
        const upperIdsInRoom = new Set(lowerCells.map(cell => upperIds[cell]).filter(id => id >= 0));
        for (const id of upperIdsInRoom) {
          const upper = new Set(shared[id]);
          if (!reasonable(shared[id])) continue;
          shapes.push([...rowBoxes([...upper], nx, 0, 20),
            ...rowBoxes(lowerCells.filter(cell => !upper.has(cell)), nx, 0, 10)]);
        }
      }
    }
    return shapes;
  }

  // The larger storey footprint contains the through-height part and a single
  // storey wing. Pick the cut plane and the storey that carries the wing.
  function livingSections(graph, occupied, priors, lowerFootprint, baseFloor) {
    const {nx, ny} = graph;
    if (!priors.length) return [];
    const otherFloor = 1-baseFloor;
    const [ex, ey] = anchor(graph);
    const lines = [[0, nx], [0, ny]].map((edges, axis) => [...new Set(edges.concat(graph.groups.flatMap(
      group => group.parts.flatMap(part => [part.min[axis], part.max[axis]]))))].sort((a, b) => a - b));
    const support = (floor, [x0,y0,x1,y1]) => (
      (x0 === 0 ? y1-y0 : occupied(floor,x0-1,y0,x0,y1)) +
      (x1 === nx ? y1-y0 : occupied(floor,x1,y0,x1+1,y1)) +
      (y0 === 0 ? x1-x0 : occupied(floor,x0,y0-1,x1,y0)) +
      (y1 === ny ? x1-x0 : occupied(floor,x0,y1,x1,y1+1))
    ) / (2*(x1-x0+y1-y0));
    const area = ([x0,y0,x1,y1]) => (x1-x0)*(y1-y0);
    const box = ([x0,y0,x1,y1], z0, z1) => ({min:[x0,y0,z0], max:[x1,y1,z1]});
    const ref = priors.map(sample => {
      const footprint = sample.parts.filter(p => p.min[2] <= baseFloor*10 && p.max[2] >= (baseFloor+1)*10);
      const base = footprint.reduce((sum,p) => sum + area([p.min[0],p.min[1],p.max[0],p.max[1]]), 0);
      const raised = footprint.filter(p => p.min[2] === 0 && p.max[2] === 20).reduce((sum,p) =>
        sum + area([p.min[0],p.min[1],p.max[0],p.max[1]]), 0);
      return {base, fraction:raised/base, cx:ex+sample.dx, cy:ey+sample.dy};
    }).filter(p => p.fraction > 0 && (baseFloor === 0 || p.fraction < 1));
    if (!ref.length) return [];
    const minArea = Math.min(...ref.map(p => p.base))*.5, maxArea = Math.max(...ref.map(p => p.base))*1.7;
    const footprints = [];
    function addFootprint(rect) {
      const [x0,y0,x1,y1] = rect, cells = area(rect);
      if (occupied(baseFloor,...rect) || occupied(otherFloor,...rect) === cells) return;
      const fit = ref.map(p => .10*Math.abs(Math.log(cells/p.base)) +
        .10*(((x0+x1)/(2*nx)-p.cx)**2 + ((y0+y1)/(2*ny)-p.cy)**2));
      const baseScore = .32*(1-support(baseFloor,rect));
      footprints.push({rect,cells,fit,baseScore,score:baseScore+Math.min(...fit)});
    }
    if (lowerFootprint) {
      if (!Array.isArray(lowerFootprint) || lowerFootprint.length !== 4 ||
          !lowerFootprint.every(Number.isInteger) || lowerFootprint[0] < 0 || lowerFootprint[1] < 0 ||
          lowerFootprint[2] > nx || lowerFootprint[3] > ny || lowerFootprint[0] >= lowerFootprint[2] ||
          lowerFootprint[1] >= lowerFootprint[3]) throw Error('已知一层客厅范围无效');
      addFootprint(lowerFootprint);
    } else {
      const [xs,ys] = lines;
      for (let l=0;l<xs.length;l++) for (let r=l+1;r<xs.length;r++) {
        const w = xs[r]-xs[l];
        if (w < 3) continue;
        for (let b=0;b<ys.length;b++) for (let t=b+1;t<ys.length;t++) {
          const h = ys[t]-ys[b];
          if (w*h > maxArea) break;
          if (h < 3 || w*h < minArea) continue;
          addFootprint([xs[l],ys[b],xs[r],ys[t]]);
        }
      }
    }
    footprints.sort((a,b) => a.score-b.score);
    const placements = [];
    for (const {rect,cells,fit,baseScore} of footprints.slice(0,192)) {
      const [x0,y0,x1,y1] = rect;
      function addSection(through, wing) {
        if (occupied(otherFloor,...through)) return;
        const fraction = area(through)/cells;
        let interfaceSupport = 0;
        if (wing) {
          const [a,b,c,d] = through;
          const strip = wing[2] === a ? [a-1,b,a,d] : wing[0] === c ? [c,b,c+1,d] :
            wing[3] === b ? [a,b-1,c,b] : [a,d,c,d+1];
          interfaceSupport = occupied(otherFloor,...strip)/area(strip);
        }
        const score = baseScore + .22*(1-support(otherFloor,through)) +
          (wing ? .13*(1-interfaceSupport) : 0) +
          Math.min(...ref.map((p,i) => fit[i] + .14*Math.abs(fraction-p.fraction)));
        const t = shape({parts:[box(through,0,20), ...(wing ? [box(wing,baseFloor*10,(baseFloor+1)*10)] : [])]});
        placements.push({t,x:t.x,y:t.y,score});
      }
      if (!baseFloor) addSection(rect);
      for (let x=x0+1;x<x1;x++) {
        const left = [x0,y0,x,y1], right = [x,y0,x1,y1];
        addSection(left,right);
        addSection(right,left);
      }
      for (let y=y0+1;y<y1;y++) {
        const bottom = [x0,y0,x1,y], top = [x0,y,x1,y1];
        addSection(bottom,top);
        addSection(top,bottom);
      }
    }
    return placements;
  }

  function recover({graph, target, templates, method = 'joint', budget = 480, lowerFootprint}) {
    if (!['learned', 'rectangle', 'joint', 'section'].includes(method) || !Number.isInteger(budget) || budget < 1 || budget > 4800)
      throw Error('恢复方式或候选预算无效');
    if (!['stairs', 'living_room'].includes(target.type) || graph.groups.some(group => group.key === target.key))
      throw Error('待恢复功能组须为未输入几何的楼梯或挑空客厅');
    const {nx, ny} = graph, [ex, ey] = anchor(graph);
    const {owners, conflicts} = Space.decode(graph);
    if (conflicts.length) throw Error('已知空间存在占位冲突');
    if ((method === 'section' && target.type !== 'living_room') || (lowerFootprint && method !== 'section'))
      throw Error('剖面搜索及已知首层轮廓仅用于挑空客厅');
    const occupied = occupancyPrefix(owners, nx, ny);
    const distance = t => Math.abs(Math.log(t.nx / nx)) + Math.abs(Math.log(t.ny / ny)) +
      Math.abs(t.ex - ex) + Math.abs(t.ey - ey);
    const selected = [], unique = new Set();
    for (const sample of templates.filter(t => t.type === target.type).sort((a, b) => distance(a) - distance(b))) {
      const parts = method === 'rectangle' ? [{min: [0, 0, 0], max: [sample.w, sample.h, 20]}] : sample.parts;
      const signature = JSON.stringify(parts.map(p => [p.min, p.max]).sort());
      if (unique.has(signature)) continue;
      unique.add(signature);
      selected.push({...sample, parts});
      if (selected.length === 8) break;
    }
    const placements = method === 'section' ? livingSections(graph, occupied, selected, lowerFootprint, 0) : [];
    if (method === 'section' && !lowerFootprint)
      for (const proposal of livingSections(graph, occupied, selected, undefined, 1)) placements.push(proposal);
    if (method !== 'section') for (const t of selected) {
      const cx = (ex + t.dx) * nx - t.w / 2, cy = (ey + t.dy) * ny - t.h / 2;
      for (let y = 0; y <= ny - t.h; y++) for (let x = 0; x <= nx - t.w; x++) {
        const score = distance(t) / 10 + ((x - cx) / nx) ** 2 + ((y - cy) / ny) ** 2;
        placements.push({t, x, y, score});
      }
    }
    if (method === 'joint') for (const parts of gapPlacements(owners, nx, ny, target.type, selected)) {
      const t = shape({parts}), x = t.x, y = t.y;
      const score = Math.min(...selected.map(sample => distance(sample) / 10 +
        ((x + t.w / 2) / nx - ex - sample.dx) ** 2 + ((y + t.h / 2) / ny - ey - sample.dy) ** 2 +
        .035 * Math.abs(Math.log(t.w * t.h / (sample.w * sample.h)))));
      placements.push({t, x, y, score});
    }
    placements.sort((a, b) => a.score - b.score);
    const candidates = [];
    let attempted = 0;
    for (const {t, x, y, score} of placements.slice(0, budget)) {
      attempted++;
      const fits = t.parts.every(({min, max}) => {
        for (let f = min[2] / 10; f < max[2] / 10; f++)
          if (occupied(f, x + min[0], y + min[1], x + max[0], y + max[1])) return false;
        return true;
      });
      if (!fits) continue;
      const parts = t.parts.map(({min, max}, index) => ({
        id: target.key + ':' + index,
        min: [x + min[0], y + min[1], min[2]], max: [x + max[0], y + max[1], max[2]]
      }));
      candidates.push({score, group: {...target, parts}});
    }
    return {attempted, candidates};
  }

  const api = {learn, recover};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DatasetRecovery = api;
})(globalThis);
