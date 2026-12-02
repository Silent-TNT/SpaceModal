importScripts('dataset-space.js?v=dataset-space-v1','spatial-recovery-model.js?v=spatial-training-v1','dataset-recovery.js?v=section-recovery-v1','circulation.js?v=circulation-facade-joint-v1','functional-rules.js?v=circulation-facade-joint-v1','meal-routing.js?v=meal-public-route-v1','meal-geometry.js?v=meal-joint-v1','daylight.js?v=tiered-facade-v2','organization.js?v=circulation-facade-joint-v1','planning-rules.js?v=demand-program-v1','joint-planner.js?v=living-shape-v1','room-program-graph.js?v=adaptive-program-v1','learned-anchor-modes.js?v=learned-graph-v1','skeleton-anchor-modes.js?v=skeleton-v1','layout-core.js?v=guillotine-bsp-v2','inference.js?v=learned-graph-v1','topology-cvae.js?v=topology-cvae-v1','area-prior.js?v=adaptive-program-v1','joint-area.js?v=adaptive-program-v1');
let modelPromise,topoModelPromise,skeletonPromise,areaPromise,stairPromise,mealPromise,jointPromise,functionalPromise,trafficPromise,anchorsPromise;
self.onmessage=async ({data})=>{
  try {
    if (data.datasetRecovery) {
      const {graph,target,spatialModel}=data.datasetRecovery;
      const prediction=spatialModel ? SpatialRecoveryModel.predictGraph(graph,target,spatialModel) : null;
      postMessage({...LayoutCore.buildLayoutOptions(data), spatialPrediction:prediction && {nx:prediction.nx,ny:prediction.ny,states:prediction.states}, done:true});
      return;
    }
    modelPromise ||= fetch('model.json').then(r=>{if(!r.ok)throw Error('模型加载失败，请刷新重试');return r.json();}).then(j=>new BrowserModel(j));
    postMessage({phase:'正在加载模型与预测空间偏好'});
    areaPromise ||= fetch('area-prior.json').then(r=>{if(!r.ok)throw Error('面积统计加载失败');return r.json();});
    stairPromise ||= fetch('stair-prior.json?v=stair-joint-v1').then(r=>{if(!r.ok)throw Error('楼梯联合统计加载失败');return r.json();});
    mealPromise ||= fetch('meal-prior.json?v=meal-joint-v1').then(r=>{if(!r.ok)throw Error('餐厨联合统计加载失败');return r.json();});
    jointPromise ||= fetch('joint-area-model.json?v=joint-area-v1').then(r=>{if(!r.ok)throw Error('联合面积模型加载失败');return r.json();}).then(j=>new JointArea.JointAreaModel(j));
    functionalPromise ||= fetch('functional-prior.json?v=circulation-facade-joint-v1').then(r=>{if(!r.ok)throw Error('全功能训练统计加载失败');return r.json();});
    trafficPromise ||= fetch('circulation-prior.json?v=circulation-facade-joint-v1').then(r=>{if(!r.ok)throw Error('交通统计加载失败');return r.json();});
    anchorsPromise ||= fetch('learned-anchor-modes.json?v=learned-graph-v1').then(r=>{if(!r.ok)throw Error('学习布局模式加载失败，请刷新重试');return r.json();});
    const [neural,areaProfile,stairProfile,mealProfile,joint,functionalProfile,trafficProfile,learnedProfile]=await Promise.all([modelPromise,areaPromise,stairPromise,mealPromise,jointPromise,functionalPromise,trafficPromise,anchorsPromise]);
    if(learnedProfile.sourceSha256!==areaProfile.source_sha256)throw Error('学习布局模式与训练集来源不一致');
    self.CirculationPriorProfile=trafficProfile;
    if(trafficProfile.sourceSha256!==areaProfile.source_sha256||trafficProfile.trainingCaseCount!==300)throw Error('交通统计来源不一致');
    self.FunctionalPriorProfile=functionalProfile;
    if(functionalProfile.sourceSha256!==areaProfile.source_sha256||functionalProfile.trainingCaseCount!==300)throw Error('全功能统计与面积模型来源不一致');
    self.StairPriorProfile=stairProfile;
    self.MealPriorProfile=mealProfile;
    if(stairProfile.sourceSha256!==areaProfile.source_sha256)throw Error('楼梯统计与面积统计来源不一致');
    if(mealProfile.sourceSha256!==areaProfile.source_sha256||mealProfile.trainingCaseCount!==300)throw Error('餐厨统计与面积统计来源不一致');
    const start=performance.now();
    const experiment=data.layoutExperiment;
    const usesLearnedAnchors=experiment==='learned'||experiment==='feedback';
    const usesSkeletonModes=experiment!=='cva'&&!usesLearnedAnchors;
    const usesTopologyCvae=experiment!=='cva'&&!usesLearnedAnchors;
    const skeletonProfile=usesSkeletonModes?(await (skeletonPromise ||= fetch('skeleton-anchor-modes.json').then(r=>{if(!r.ok)throw Error('3D骨架模式加载失败');return r.json();}))):null;
    const topoModel=usesTopologyCvae?(await (topoModelPromise ||= fetch('topology-cvae-model.json').then(r=>{if(!r.ok)throw Error('拓扑 CVAE 模型加载失败');return r.json();}).then(j=>new TopologyCVAE(j)))):null;
    const skeletonNames=Object.fromEntries((skeletonProfile?.clusters||[]).map(c=>[c.id,c.title]));
    const names={...skeletonNames,near:'入门近梯',hall:'侧向错位',public:'前后分离'};
    // Typed grids are retained; bulky voxel arrays and candidate lists are not needed for display.
    const pack=m=>({nx:m.nx,ny:m.ny,cell:m.cell,floorCount:2,floorHeight:3000,seed:m.seed,
      floors:m.floors.map(g=>Array.from(g)),floorSpaces:m.floorSpaces.map(g=>Array.from(g)),spaces:m.spaces,connections:m.connections,kitchenDining:m.kitchenDining,mealPolicy:m.mealPolicy,mealGeometry:m.mealGeometry,daylightPolicy:m.daylightPolicy,daylight:m.daylight,
      validation:m.validation,traffic:m.traffic,functional:m.functional,functionalRelations:m.functionalRelations,circulation:m.circulation,programValidation:m.programValidation,anchorValidation:m.anchorValidation,organization:m.organization,organizationPolicy:m.organizationPolicy,publicShapePolicy:m.publicShapePolicy,corridorWidth:m.corridorWidth,
      generation:{...m.generation,candidateScores:undefined}});

    const planSet=AreaPrior.planAdaptivePrograms(data,areaProfile,data.sources||{});
    const feedbackHistory=[];
    const buildPass=(cfg,passBudget,seedOffset=0)=>{
      const balconyCounts=[cfg.balconies0,cfg.balconies1];
      const referenceProgram=AreaPrior.apply(LayoutCore.createRoomProgram(cfg.bedrooms,cfg.bathrooms,balconyCounts,cfg),areaProfile,cfg.length*cfg.width/1e6,cfg);
      const referenceGraph=RoomProgramGraph.create(referenceProgram,cfg.length,cfg.width);
      const {program,budget:areaBudget}=JointArea.allocate(referenceProgram,joint,cfg.length,cfg.width,areaProfile);
      const roomGraph=RoomProgramGraph.create(program,cfg.length,cfg.width);
      const forecast=neural.predict(referenceProgram,cfg.length,cfg.width,referenceGraph);
      const topologyPriors=topoModel?topoModel.sampleDiverseTopologies(referenceProgram,cfg.length,cfg.width,{numSamples:16,keep:3,seed:(cfg.seed??20261128)+seedOffset}):null;
      const meta={
        roomGraph:{nodes:roomGraph.nodes,edges:roomGraph.edges},
        anchorLearning:learnedProfile.selection,
        areaPrior:{schema:areaProfile.schema,trainingCaseCount:areaProfile.training_case_count,sourceSha256:areaProfile.source_sha256,grouping:areaProfile.grouping,balconyStatistics:areaProfile.balcony_statistics,balconyCounts,program,areaBudget,programTier:planSet.tier,feedbackHistory,jointTrainingCases:joint.meta.provenance.usable_counts.training},
        forecast:{assignments:forecast.assignments,query:forecast.query,priors:forecast.priors},
        meta:{architecture:usesSkeletonModes?'Skeleton_8+Topology_CVAE':usesTopologyCvae?'HGNN_CVA+Topology_CVAE':neural.meta.architecture,epoch:neural.meta.epoch,source_sha256:neural.meta.source_sha256,areaArchitecture:joint.meta.architecture,areaEpoch:joint.meta.epoch,areaCheckpointSha256:joint.meta.checkpoint_sha256}
      };
      const publish=(models,searchSummary,done)=>postMessage({...meta,done,partial:!done,model:pack(models[0]),alternatives:models.slice(1).map(pack),searchSummary,elapsedSeconds:(performance.now()-start)/1000});
      const res=LayoutCore.buildLayoutOptions({...cfg,roomProgram:program,searchMode:'free',plan:null,corridorWidth:1.2,candidateBudget:passBudget,neuralPrior:forecast.priors,influence:usesTopologyCvae?.45:.65,topologyPriors,skeletonAnchorProfile:skeletonProfile,roomGraph,graphFeedback:true,learnedAnchorProfile:usesLearnedAnchors?learnedProfile:null,
        onLayout:(models,summary)=>publish(models,summary,false),
        onCandidateProgress:(mode,done,total)=>postMessage({phase:`正在生成并校验布局：${names[mode]||'学习模式 '+mode.slice(8)} · ${done}/${total}`})},(mode,index,total)=>postMessage({phase:`正在生成并校验布局 ${index}/${total}：${names[mode]||'学习模式 '+mode.slice(8)}`}));
      return {...res,meta,referenceProgram,program};
    };

    const hasVariant=planSet.variants.length>0&&data.budget>=240;
    const primaryBudget=hasVariant?Math.max(120,Math.round(data.budget*0.75)):data.budget;
    let primaryRes=null,primaryErr=null;
    try{
      primaryRes=buildPass(planSet.primary,primaryBudget,0);
    }catch(e){
      primaryErr=e;
    }

    const pool=[],allSearches=[];
    let activeMeta=primaryRes?.meta;
    let activeRef=primaryRes?.referenceProgram;
    if(primaryRes){
      pool.push(primaryRes.model,...(primaryRes.model.alternatives||[]));
      allSearches.push(...primaryRes.searchSummary.searches);
    }

    if(hasVariant){
      try{
        const varRes=buildPass(planSet.variants[0],Math.max(80,data.budget-primaryBudget),1009);
        pool.push(varRes.model,...(varRes.model.alternatives||[]));
        allSearches.push(...varRes.searchSummary.searches);
        if(!activeMeta){activeMeta=varRes.meta;activeRef=varRes.referenceProgram;}
      }catch(_e){}
    }

    if(!pool.length|| (primaryRes && primaryRes.searchSummary.validCandidateCount<4)){
      const diag=RoomProgramGraph.diagnoseBottleneck(primaryRes?.searchSummary||primaryErr?.searchSummary,planSet.primary,data.sources||{});
      if(diag){
        feedbackHistory.push({stage:'failure-replan',reason:diag.reason,patch:diag.patch});
        postMessage({phase:`生成反馈重规划清单：${diag.reason}`});
        try{
          const relaxedRes=buildPass({...planSet.primary,...diag.patch},Math.max(160,Math.round(data.budget*0.5)),3007);
          pool.push(relaxedRes.model,...(relaxedRes.model.alternatives||[]));
          allSearches.push(...relaxedRes.searchSummary.searches);
          if(!activeMeta){activeMeta=relaxedRes.meta;activeRef=relaxedRes.referenceProgram;}
        }catch(_e){}
      }
    }

    if(!pool.length)throw primaryErr||Error('当前预算内未找到合格方案，请调整尺寸、卧室数或增加预算。');
    const chosen=LayoutCore.selectPortfolio(pool,4);
    chosen.sort((a,b)=>a.generation.score-b.generation.score);
    for(const m of chosen){delete m.alternatives;m.generation.comparisonScores=chosen.map(x=>x.generation.score);}
    chosen[0].alternatives=chosen.slice(1);

    // Actual-overhead feedback: calibrate JointArea with observed stair & corridor footprints from the top scheme.
    const top=chosen[0],fp=data.length*data.width/1e6,g=top.generation?.geometry;
    if(activeRef&&g?.stairW&&g?.stairH){
      const actualStair=g.stairW*g.stairH*0.09;
      const actualCorridors=[0,1].map(f=>top.spaces.filter(s=>s.floor===f&&s.label===6).reduce((s,r)=>s+top.floorSpaces[f].filter(id=>id===r.id).length*0.09,0));
      try{
        const calibrated=JointArea.allocate(activeRef,joint,data.length,data.width,areaProfile,{stairArea:actualStair,corridorAreas:actualCorridors});
        feedbackHistory.push({stage:'actual-overhead-calibration',actualStair:Number(actualStair.toFixed(2)),actualCorridors:actualCorridors.map(v=>Number(v.toFixed(2)))});
        activeMeta.areaPrior.calibratedProgram=calibrated.program;
        activeMeta.areaPrior.calibratedBudget=calibrated.budget;
      }catch(_e){}
    }
    activeMeta.areaPrior.feedbackHistory=feedbackHistory;

    const finalSummary={
      policy:'all-anchor-modes',
      budget:data.budget,
      validCandidateCount:allSearches.reduce((s,x)=>s+(x.validCandidateCount||0),0),
      selectedCount:chosen.length,
      selectedRelations:[...new Set(chosen.map(m=>m.anchorValidation.relation))],
      selectionPolicy:'adaptive-program-portfolio; free-bsp-priority; comparable-score',
      searches:allSearches,
    };
    postMessage({...activeMeta,done:true,partial:false,model:pack(chosen[0]),alternatives:chosen.slice(1).map(pack),searchSummary:finalSummary,elapsedSeconds:(performance.now()-start)/1000});
  }catch(e){postMessage({error:e.message,searchSummary:e.searchSummary});}
};
