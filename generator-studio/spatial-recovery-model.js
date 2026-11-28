(function (root) {
  'use strict';
  const Space = typeof module !== 'undefined' && module.exports ? require('./dataset-space.js') : root.DatasetSpace;
  const types = ['entryway','living_room','dining_room','kitchen','bedroom','bathroom',
    'corridor','stairs','utility','balcony','multi_purpose'];

  function predict({owners,labels,label}, model) {
    if (model?.schema !== 'masked-occupancy-300-v2') throw Error('不支持的遮挡恢复模型');
    const ny = owners[0].length, nx = owners[0][0].length, size = nx*ny;
    let features = Array.from({length:28}, () => new Float32Array(size));
    const occupied = [new Uint8Array(size),new Uint8Array(size)];
    for (let y=0;y<ny;y++) for (let x=0;x<nx;x++) {
      const i = y*nx+x;
      for (let f=0;f<2;f++) {
        const type = labels[owners[f][y][x]];
        if (type >= 0) {
          features[f*11+type][i] = 1;
          occupied[f][i] = 1;
        }
      }
      features[22][i] = (x+.5)/nx;
      features[23][i] = (y+.5)/ny;
      features[24][i] = nx/60;
      features[25][i] = ny/60;
      features[26][i] = Number(label === 7);
      features[27][i] = 1;
    }
    for (let li=0;li<model.layers.length;li++) {
      const {weights,bias,dilation} = model.layers[li], radius = (weights[0][0].length-1)/2;
      const hidden = li < model.layers.length-1;
      features = weights.map((channels,k) => {
        const values = new Float32Array(size);
        for (let y=0;y<ny;y++) for (let x=0;x<nx;x++) {
          let value = bias[k];
          for (let c=0;c<channels.length;c++) {
            const filter = channels[c], plane = features[c];
            for (let ry=-radius;ry<=radius;ry++) {
              const py = y+ry*dilation;
              if (py < 0 || py >= ny) continue;
              for (let rx=-radius;rx<=radius;rx++) {
                const px = x+rx*dilation;
                if (px >= 0 && px < nx) value += filter[ry+radius][rx+radius]*plane[py*nx+px];
              }
            }
          }
          values[y*nx+x] = hidden ? Math.max(0,value) : value;
        }
        return values;
      });
    }
    const doubled = model.shared ? features[0].map(x=>2*x) : null;
    const logits = model.shared ? [new Float32Array(size),features[0],features[0].slice(),doubled,doubled.slice()] : features;
    const states = new Uint8Array(size);
    for (let i=0;i<size;i++) {
      if (occupied[0][i]) logits[1][i] = -1e4;
      if (occupied[1][i]) logits[2][i] = -1e4;
      if (occupied[0][i] || occupied[1][i]) logits[3][i] = logits[4][i] = -1e4;
      for (let k=1;k<5;k++) if (logits[k][i]>logits[states[i]][i]) states[i] = k;
    }
    return {nx,ny,states,logits};
  }

  function predictGraph(graph, target, model) {
    const {owners,conflicts} = Space.decode(graph);
    if (conflicts.length) throw Error('已知空间存在占位冲突');
    const rows = owners.map(floor => Array.from({length:graph.ny}, (_,y) =>
      floor.subarray(y*graph.nx,(y+1)*graph.nx)));
    return predict({owners:rows,labels:graph.groups.map(g=>types.indexOf(g.type)),label:types.indexOf(target.type)},model);
  }

  const api = {predict,predictGraph};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SpatialRecoveryModel = api;
})(globalThis);
