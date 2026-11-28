(function (root) {
  'use strict';

  const sigmoid = x => 1 / (1 + Math.exp(-x));
  const silu = x => x * sigmoid(x);

  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function sampleNormal(rand, dim) {
    const out = new Array(dim);
    for (let i = 0; i < dim; i += 2) {
      const u1 = Math.max(1e-12, rand());
      const u2 = rand();
      const mag = Math.sqrt(-2 * Math.log(u1));
      out[i] = mag * Math.cos(2 * Math.PI * u2);
      if (i + 1 < dim) out[i + 1] = mag * Math.sin(2 * Math.PI * u2);
    }
    return out;
  }

  class TopologyCVAE {
    constructor(payload) {
      this.meta = payload;
      this.weights = payload.weights;
      this.hidden = payload.hidden || 64;
      this.latentDim = payload.latent || 16;
    }

    linear(row, name) {
      const w = this.weights[name + '.weight'];
      const b = this.weights[name + '.bias'].data;
      const inDim = row.length;
      const out = new Array(b.length);
      for (let i = 0; i < b.length; i++) {
        let v = b[i];
        const offset = i * inDim;
        for (let j = 0; j < inDim; j++) v += w.data[offset + j] * row[j];
        out[i] = Math.fround(v);
      }
      return out;
    }

    norm(row, name) {
      let mean = 0;
      for (let i = 0; i < row.length; i++) mean += row[i];
      mean /= row.length;
      let variance = 0;
      for (let i = 0; i < row.length; i++) variance += (row[i] - mean) ** 2;
      variance /= row.length;
      const invStd = 1 / Math.sqrt(variance + 1e-5);
      const w = this.weights[name + '.weight'].data;
      const b = this.weights[name + '.bias'].data;
      return row.map((v, i) => Math.fround((v - mean) * invStd * w[i] + b[i]));
    }

    prepareQuery(program, length, width) {
      const nx = Math.round(length / 300);
      const ny = Math.round(width / 300);
      const raw = [
        { key: 'stairs', label: 7, floors: [1, 1] },
        ...program.map(r => ({
          key: r.key,
          label: r.label,
          floors: [r.floor === 0 ? 1 : 0, r.floor === 1 ? 1 : 0],
        })),
      ];
      raw.sort((a, b) =>
        a.label - b.label ||
        a.floors[0] - b.floors[0] ||
        a.floors[1] - b.floors[1] ||
        (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
      );
      const counts = {};
      const x = raw.map(r => {
        const ck = `${r.label}:${r.floors[0]}:${r.floors[1]}`;
        const ord = counts[ck] || 0;
        counts[ck] = ord + 1;
        const feat = new Array(16).fill(0);
        feat[r.label] = 1;
        feat[11] = r.floors[0];
        feat[12] = r.floors[1];
        feat[13] = Math.fround(ord / 8);
        feat[14] = Math.fround(nx / 60);
        feat[15] = Math.fround(ny / 60);
        return feat;
      });
      return { query: raw, x, nx, ny };
    }

    encodeCondition(program, length, width) {
      const { query, x, nx, ny } = this.prepareQuery(program, length, width);
      const boundary = [Math.fround(nx / 60), Math.fround(ny / 60)];
      let h = x.map(row => this.linear(row, 'room_0').map(silu));
      let house = this.linear(boundary, 'house_0').map(silu);
      let floors = [0, 1].map(f => this.linear([...boundary, f], 'floor_0').map(silu));

      for (let k = 0; k < 2; k++) {
        const pool = [0, 1].map(f => {
          const inc = query.map((r, i) => (r.floors[f] ? i : -1)).filter(i => i >= 0);
          const den = Math.max(1, inc.length);
          const avg = new Array(this.hidden).fill(0);
          for (const idx of inc) for (let j = 0; j < this.hidden; j++) avg[j] += h[idx][j];
          for (let j = 0; j < this.hidden; j++) avg[j] = Math.fround(avg[j] / den);
          return avg;
        });
        const houseMsg = this.linear(house, `house_to_floor.${k}`);
        floors = floors.map((row, f) => {
          const roomMsg = this.linear(pool[f], `room_to_floor.${k}`);
          return row.map((v, j) => Math.fround(silu(v + roomMsg[j] + houseMsg[j])));
        });
        const meanFl = floors[0].map((v, j) => Math.fround((v + floors[1][j]) / 2));
        const houseIn = this.linear(meanFl, `floor_to_house.${k}`);
        house = house.map((v, j) => Math.fround(silu(v + houseIn[j])));

        const flRoom = floors.map(row => this.linear(row, `floor_to_room.${k}`));
        h = h.map((row, i) => {
          const fs = [0, 1].filter(f => query[i].floors[f]);
          const den = Math.max(1, fs.length);
          const inc = new Array(this.hidden).fill(0);
          const peers = new Array(this.hidden).fill(0);
          for (const f of fs) {
            for (let j = 0; j < this.hidden; j++) {
              inc[j] += flRoom[f][j];
              peers[j] += pool[f][j];
            }
          }
          for (let j = 0; j < this.hidden; j++) {
            inc[j] /= den;
            peers[j] /= den;
          }
          const peerMsg = this.linear(peers, `peer.${k}`);
          return this.norm(row.map((v, j) => Math.fround(v + inc[j] + peerMsg[j])), `norm.${k}`);
        });
      }
      return { query, h };
    }

    decodeTopology(encoded, z) {
      const { query, h } = encoded;
      const zProj = this.linear(z, 'latent_proj');
      const hz = h.map(row => row.map((v, j) => Math.fround(v + zProj[j])));
      const floorDec = this.weights.floor_dec;
      const H = this.hidden;

      const edges = [];
      const edgeMap = new Map();
      const vec = [];

      for (let f = 0; f < 2; f++) {
        const fOffset = f * H;
        for (let i = 0; i < query.length; i++) {
          if (!query[i].floors[f]) continue;
          for (let j = i + 1; j < query.length; j++) {
            if (!query[j].floors[f]) continue;
            const feat = new Array(H * 3);
            for (let d = 0; d < H; d++) {
              feat[d] = Math.fround(hz[i][d] + hz[j][d]);
              feat[H + d] = Math.fround(hz[i][d] * hz[j][d]);
              feat[2 * H + d] = floorDec.data[fOffset + d];
            }
            const h1 = this.linear(feat, 'edge_mlp.0').map(silu);
            const h2 = this.linear(h1, 'edge_mlp.2').map(silu);
            const out = this.linear(h2, 'edge_mlp.4');
            const adjProb = sigmoid(out[0]);
            const doorProb = sigmoid(out[1]);
            vec.push(adjProb);

            const ka = query[i].key, kb = query[j].key;
            const pairKey = ka < kb ? `${f}:${ka}:${kb}` : `${f}:${kb}:${ka}`;
            const item = { floor: f, a: ka, b: kb, adjProb, doorProb, active: adjProb > 0.5, doorActive: doorProb > 0.5 };
            edgeMap.set(pairKey, item);
            if (item.active) edges.push(item);
          }
        }
      }

      return { edges, edgeMap, vec };
    }

    sampleDiverseTopologies(program, length, width, { numSamples = 16, keep = 3, seed = 20261128 } = {}) {
      const encoded = this.encodeCondition(program, length, width);
      const rand = mulberry32(seed);
      const pool = [];
      for (let s = 0; s < numSamples; s++) {
        const z = sampleNormal(rand, this.latentDim);
        const topo = this.decodeTopology(encoded, z);
        pool.push({ id: `topo-${s}`, z, ...topo });
      }
      if (pool.length <= keep) return pool;

      // Farthest Point Sampling (FPS) on edge probability vectors
      const dist = (a, b) => {
        let sum = 0;
        for (let i = 0; i < a.vec.length; i++) sum += (a.vec[i] - b.vec[i]) ** 2;
        return Math.sqrt(sum);
      };
      const selected = [pool[0]];
      const minDists = pool.map(p => dist(p, selected[0]));
      while (selected.length < keep) {
        let bestIdx = 0;
        let bestDist = -1;
        for (let i = 0; i < pool.length; i++) {
          if (minDists[i] > bestDist) {
            bestDist = minDists[i];
            bestIdx = i;
          }
        }
        const next = pool[bestIdx];
        selected.push(next);
        for (let i = 0; i < pool.length; i++) {
          const d = dist(pool[i], next);
          if (d < minDists[i]) minDists[i] = d;
        }
      }
      return selected;
    }
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = TopologyCVAE;
  else root.TopologyCVAE = TopologyCVAE;
})(globalThis);
