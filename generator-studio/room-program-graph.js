(function(root){
  'use strict';

  function create(program,length,width) {
    const floorIds=['floor-0','floor-1'];
    const stairs={key:'stairs',label:7,floors:[0,1],targetArea:5.76};
    const rooms=[stairs,...program.map(room=>({...room,floors:[room.floor]}))];
    const nodes=[{id:'house',type:'house',length,width},
      ...floorIds.map((id,floor)=>({id,type:'floor',floor})),
      ...rooms.map(room=>({id:room.key,type:room.label===7?'stairs':'room',floor:room.floor,
        label:room.label,minimumArea:room.resourceMinArea??room.minArea,maximumArea:room.resourceMaxArea,
        targetArea:room.targetArea,functionalRole:room.functionalRole,programRole:room.programRole||'core',swappableFloor:!!room.swappableFloor}))];
    const edges=[
      ...floorIds.map(id=>({from:'house',to:id,type:'contains'})),
      ...rooms.flatMap(room=>room.floors.map(floor=>({from:floorIds[floor],to:room.key,type:room.label===7?'vertical-access':'contains'}))),
    ];
    if(rooms.some(r=>r.key==='entry'))edges.push({from:'entry',to:'stairs',type:'entry-to-vertical-access'});
    for(const kitchen of rooms.filter(r=>r.label===3))for(const dining of rooms.filter(r=>r.label===2&&r.floor===kitchen.floor)){
      edges.push({from:kitchen.key,to:dining.key,type:'service-link'});
    }
    for(const u of rooms.filter(r=>r.label===8)){
      const targets=rooms.filter(r=>r.floor===u.floor&&(u.floor===0?[3,5].includes(r.label):[5,9].includes(r.label)));
      for(const t of targets)edges.push({from:u.key,to:t.key,type:'service-link'});
    }
    if(rooms.some(r=>r.key==='living-1')&&rooms.some(r=>r.key==='multi'))edges.push({from:'living-1',to:'multi',type:'public-link'});
    return {nodes,edges,rooms};
  }

  function fromDataset(graph) {
    const space = typeof module !== 'undefined' && module.exports ? require('./dataset-space.js') : root.DatasetSpace;
    const rooms = space.describe(graph);
    const nodes = [{id:'house', type:'house', length:graph.nx * 300, width:graph.ny * 300},
      ...[0, 1].map(floor => ({id:'floor-' + floor, type:'floor', floor}))];
    const edges = [0, 1].map(floor => ({from:'house', to:'floor-' + floor, type:'contains'}));
    for (const room of rooms) {
      nodes.push({id:room.key, type:'functional-group', function:room.type});
      for (let i = 0; i < room.parts.length; i++) {
        const part = room.parts[i], id = JSON.stringify([room.key, i]);
        nodes.push({id, type:'part', sourceId:part.id, min:part.min, max:part.max});
        edges.push({from:room.key, to:id, type:'contains'});
        for (const floor of room.floors) if (floor.parts.includes(part.id))
          edges.push({from:'floor-' + floor.floor, to:id, type:floor.floor === 1 &&
            room.voidParts.includes(part.id) ? 'void-above' : 'occupies'});
      }
      if (room.type === 'stairs' && room.floors.length === 2)
        edges.push({from:'floor-0', to:'floor-1', type:'vertical-access', via:room.key});
    }
    return {nodes, edges, rooms};
  }

  function toDataset({nodes, edges}) {
    const house = nodes.find(node => node.type === 'house');
    const parts = new Map(nodes.filter(node => node.type === 'part').map(node => [node.id, node]));
    const byGroup = new Map(nodes.filter(node => node.type === 'functional-group')
      .map(node => [node.id, {key:node.id, type:node.function, parts:[]}]));
    for (const edge of edges) if (edge.type === 'contains' && byGroup.has(edge.from) && parts.has(edge.to)) {
      const {sourceId, min, max} = parts.get(edge.to);
      byGroup.get(edge.from).parts.push({id:sourceId, min, max});
    }
    return {nx:house.length / 300, ny:house.width / 300, groups:[...byGroup.values()]};
  }

  function observed(model,graph) {
    if(!graph)return null;
    const keys=new Set(graph.rooms.map(room=>room.key));
    return {nodes:model.spaces.filter(space=>!keys.has(space.key)).map(space=>({id:space.key,type:'circulation',floor:space.floor})),
      edges:model.connections.map(edge=>({from:model.spaces[edge.a].key,to:model.spaces[edge.b].key,
        floor:edge.floor,type:'planned-access'}))};
  }

  function feedback(graph,initial,enabled) {
    const rooms=new Map(graph.rooms.map(room=>[room.key,room]));
    const summary={revision:'room-feedback-v1',enabled,events:0,updates:0,rooms:{}};
    let current=initial,pending=new Map();
    const reported=new Set();
    function report(stage,issues) {
      if(!enabled)return;
      for(const issue of issues){
        const kind=/采光|外墙|外边界/u.test(issue)?'frontage':/接入公共网络|无法通行|通路受阻/u.test(issue)?'access':null;
        const id=(issue.match(/[a-z][a-z0-9]*(?:-\d+)?/gi)||[]).find(key=>rooms.has(key));
        if(!kind||!id||!initial?.[id])continue;
        const key=kind+':'+id;
        if(reported.has(key))continue;
        reported.add(key);
        pending.set(key,{id,kind,count:(pending.get(key)?.count||0)+1});
        summary.events++;
      }
    }
    function forCandidate(index) {
      reported.clear();
      if(!enabled||!index||index%24!==0||!pending.size)return current;
      const next={...current};
      for(const {id,kind,count} of pending.values()){
        if(count<2)continue;
        const prior=next[id],base=initial[id];
        let cx=prior.cx,cy=prior.cy;
        const alpha=.20;
        if(kind==='frontage'){
          const sides=[cx,1-cx,cy,1-cy],side=sides.indexOf(Math.min(...sides));
          if(side<2)cx+=(side===0?.08-cx:.92-cx)*alpha;
          else cy+=(side===2?.08-cy:.92-cy)*alpha;
        }else{
          const floor=rooms.get(id).floor,hub=next[floor===0?'living':'living-1']||next.multi;
          if(!hub||hub===prior)continue;
          cx+=(hub.cx-cx)*alpha;cy+=(hub.cy-cy)*alpha;
        }
        const limit=(value,origin)=>Math.max(.04,origin-.15,Math.min(.96,origin+.15,value));
        next[id]={...prior,cx:limit(cx,base.cx),cy:limit(cy,base.cy)};
        const record=summary.rooms[id]||(summary.rooms[id]={});
        record[kind]=(record[kind]||0)+count;
        record.preference={cx:next[id].cx,cy:next[id].cy};
        summary.updates++;
      }
      pending=new Map();
      current=next;
      return current;
    }
    return {summary,report,forCandidate};
  }

  function diagnoseBottleneck(searchSummary,conditions,sources={}){
    const searches=searchSummary?.searches||[];
    const issues=searches.flatMap(s=>s.diagnostics?.examples?.flatMap(e=>e.issues)||[]);
    const checks=searches.reduce((acc,s)=>{for(const [k,v] of Object.entries(s.diagnostics?.rejectionChecks||{}))acc[k]=(acc[k]||0)+v;return acc;},{});
    const upperIssues=issues.filter(t=>/2层|living-1|multi|bedroom-2|balcony-1|upper-public/.test(t)).length;
    const lowerIssues=issues.filter(t=>/1层|meal|kitchen|dining|entry|\butility\b/.test(t)).length;
    const locked=k=>sources[k]==='user_explicit';
    const patch={};const reasons=[];
    if(upperIssues>lowerIssues){
      if(!locked('balconies1')&&(conditions.balconies1??0)>1){patch.balconies1=1;reasons.push('2F 拥挤，自动收敛二层阳台为 1 个');}
      else if(!locked('multi1')&&conditions.multi1===1&&conditions.living1===1){patch.multi1=0;reasons.push('2F 拥挤，将多功能室并入起居室');}
      else if(!locked('utility1')&&conditions.utility1===1&&!locked('utility0')&&conditions.utility0===0){patch.utility1=0;patch.utility0=1;reasons.push('2F 拥挤，将家政迁移至 1F');}
      else if(!locked('utility1')&&conditions.utility1===1){patch.utility1=0;reasons.push('2F 拥挤，精简二层独立家政');}
    }else if(lowerIssues>upperIssues){
      if(!locked('utility0')&&conditions.utility0===1&&!locked('utility1')&&conditions.utility0!==conditions.utility1){patch.utility0=0;patch.utility1=1;reasons.push('1F 拥挤，将家政迁移至 2F');}
      else if(!locked('utility0')&&conditions.utility0===1){patch.utility0=0;reasons.push('1F 拥挤，精简一层独立家政');}
    }else{
      if(!locked('multi1')&&conditions.multi1===0){patch.multi1=1;reasons.push('自由划分余量不足，恢复二层多功能室平衡空间');}
      else if(!locked('balconies1')&&(conditions.balconies1??0)<2){patch.balconies1=2;reasons.push('自由划分余量不足，增加二层阳台弹性填充');}
    }
    return Object.keys(patch).length?{patch,reason:reasons.join('；'),checks}:null;
  }

  const api={create,fromDataset,toDataset,observed,feedback,diagnoseBottleneck};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.RoomProgramGraph=api;
})(globalThis);

