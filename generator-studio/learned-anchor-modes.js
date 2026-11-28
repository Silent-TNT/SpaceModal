(function(root){
  'use strict';
  function prepare(profile,length,width,budget) {
    if(profile?.schema!=='learned_entry_stair_modes_v1')return [];
    const reference=Math.min(profile.validationBaselineBrier,profile.validationLegacyBrier??Infinity);
    if(profile.selection.validationBrier>=reference)return [];
    const area=length*width/1e6,aspect=Math.max(length,width)/Math.min(length,width);
    const distance=o=>Math.abs(Math.log(o.houseArea/area))+Math.abs(o.houseAspect-aspect);
    const nearby=profile.modes.flatMap(mode=>mode.observations.map(o=>({o,id:mode.id,d:distance(o)})))
      .sort((a,b)=>a.d-b.d||a.o.case-b.o.case).slice(0,80);
    const modes=profile.modes.map(mode=>({id:mode.id,
      weight:1+nearby.filter(r=>r.id===mode.id).length,
      observations:[...mode.observations].sort((a,b)=>distance(a)-distance(b)||a.case-b.case).slice(0,24)}));
    const total=modes.reduce((n,m)=>n+m.weight,0);
    const shares=modes.map(mode=>({...mode,share:Math.floor(budget*mode.weight/total)}));
    const remaining=budget-shares.reduce((n,m)=>n+m.share,0);
    [...shares].sort((a,b)=>(budget*b.weight/total-b.share)-(budget*a.weight/total-a.share))
      .slice(0,remaining).forEach(mode=>mode.share++);
    return shares.filter(mode=>mode.share>0);
  }

  function sample(nx,ny,r,mode,entryRoom) {
    const clamp=(x,max)=>Math.max(0,Math.min(max,x));
    const i=Math.floor(r()*mode.observations.length);
    const reflect=r()<.5;
    for(let j=0;j<mode.observations.length;j++){
      const o=mode.observations[(i+j)%mode.observations.length];
      const [sx,sy,stairW,stairH]=o.stair,[ex,ey,ew,eh]=o.entry;
      if(stairW>nx||stairH>ny||!entryRoom)continue;
      const minimum=Math.ceil(Math.max(1.2,entryRoom.minWidth)/.3);
      // Sample position from the observed pair; fit the entrance rectangle to the current program.
      const cap=Math.min(entryRoom.resourceMaxArea??Infinity,
        Math.max(4.86,entryRoom.preferredAreaMax??entryRoom.targetArea*1.5),
        Math.max(4.86,nx*ny*.09*.12));
      const entryW=Math.min(nx,Math.max(minimum,Math.min(ew,Math.floor(cap/(.09*minimum)))));
      const entryH=Math.min(ny,Math.max(minimum,Math.min(eh,Math.floor(cap/(.09*entryW)))));
      if(entryW<minimum||entryH<minimum||entryW*entryH*.09>cap+1e-8||
         entryW*entryH*.09<(entryRoom.resourceMinArea??entryRoom.minArea)-1e-8)continue;
      let stairX=o.edgeX===-1?0:o.edgeX===1?nx-stairW:clamp(Math.round(sx*nx),nx-stairW);
      const stairY=o.edgeY===-1?0:o.edgeY===1?ny-stairH:clamp(Math.round(sy*ny),ny-stairH);
      let entryX=clamp(Math.round(ex*nx),nx-entryW);
      const entryY=clamp(Math.round(ey*ny),ny-entryH);
      if(reflect){stairX=nx-stairW-stairX;entryX=nx-entryW-entryX;}
      if(entryX<stairX+stairW&&stairX<entryX+entryW&&entryY<stairY+stairH&&stairY<entryY+entryH)continue;
      return {stairX,stairY,stairW,stairH,entryX,entryY,entryW,entryH,
        stairEvidence:{revision:'learned_entry_stair_modes_v1',mode:mode.id,sourceCase:o.case,templateMm:[stairW*300,stairH*300]}};
    }
    return null;
  }

  const api={prepare,sample};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.LearnedAnchorModes=api;
})(globalThis);

