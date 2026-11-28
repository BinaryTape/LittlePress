// Hand-authored itinerary. Place facts and confirmed writes remain with the Host.
(async () => {
  const context = await lp.ready();
  const zh = context.environment.locale.startsWith('zh');
  const words = zh
    ? {title:'京都一日漫游', selected:'正在看', none:'选择一个地点', open:'查看地点与安排行程', opening:'等待行程安排', succeeded:'已加入行程', cancelled:'未更改行程', failed:'暂时无法打开，请重试', unknown:'尚未确认，请查看行程', route:'已加入', morning:'上午', afternoon:'下午'}
    : {title:'Kyoto city walk', selected:'Exploring', none:'Choose a place', open:'Explore & plan this stop', opening:'Planning your stop', succeeded:'Added to your day', cancelled:'Your day is unchanged', failed:'Could not open. Try again', unknown:'Not confirmed. Check your itinerary', route:'Planned stops', morning:'Morning', afternoon:'Afternoon'};
  let state = context.state, width = 600, height = 132, opening = false, sequence = 0, feedback = '';
  const places = () => Array.isArray(state.inputs.places) ? state.inputs.places : [];
  const itinerary = () => Array.isArray(state.inputs.itinerary) ? state.inputs.itinerary : [];
  const label = place => zh ? place.labelZh : place.label;
  function render() {
    const items = places(), planned = itinerary();
    const chosen = items.find(place => place.id === state.inputs.selectedPlaceId);
    const primitives = [], targets = [];
    const positions = items.map((place, index) => ({place, x:(index + 0.5)*width/items.length, y:22}));
    for (let index=1; index<positions.length; index++) primitives.push({type:'line',x1:positions[index-1].x+14,y1:22,x2:positions[index].x-14,y2:22,width:1,color:'muted'});
    const route = planned.map(stop => positions.find(item => item.place.id === stop.placeId)).filter(Boolean);
    for (let index=1; index<route.length; index++) primitives.push({type:'line',x1:route[index-1].x,y1:22,x2:route[index].x,y2:22,width:2,color:'positive'});
    for (const {place,x,y} of positions) {
      const selected = place.id === state.inputs.selectedPlaceId;
      const stop = planned.find(item => item.placeId === place.id);
      primitives.push({type:'circle',x,y,radius:12,color:stop?'positive':'muted'});
      primitives.push({type:'text',x,y,text:String(items.indexOf(place)+1),size:12,color:'background'});
      // Reserve room for wide glyphs and the ellipsis; full names remain in target labels.
      const title = label(place), max = Math.max(1,Math.floor((width/items.length-24)/12));
      primitives.push({type:'text',x,y:49,text:Array.from(title).length>max?`${Array.from(title).slice(0,max).join('')}…`:title,size:12,color:'foreground'});
      primitives.push({type:'text',x,y:68,text:stop?words[stop.period]:(zh?place.durationZh:place.duration),size:12,color:stop?'positive':'muted'});
      targets.push({id:place.id,label:title,x:Math.max(0,x-22),y:0,width:44,height:78,selected,movable:false});
    }
    if (chosen) {
      const text = opening ? words.opening : words.open;
      // This action uses the fixed renderer's real button, below the canvas.
      // Its target is outside the canvas so no invisible canvas hotspot is active.
      targets.push({id:'action.plan',label:text,x:0,y:height+1,width:Math.max(1,width),height:48,selected:false,movable:false});
    }
    lp.present({state_revision:state.revision,primitives,targets,
      summary:`${words.title}. ${chosen?`${words.selected}: ${label(chosen)}`:words.none}. ${words.route}: ${planned.length}. ${feedback}`});
  }
  lp.onState(next => {state=next;render();});
  lp.onInput(async event => {
    if(event.type==='resize'){width=event.width;height=event.height;render();return;}
    if(event.type!=='activate')return;
    if(event.target_id==='action.plan'){
      if(opening || !state.inputs.selectedPlaceId)return;
      const placeId=state.inputs.selectedPlaceId; opening=true;feedback='';render();
      try{const outcome=await lp.invoke('place.plan',{placeId},{invocationId:`plan-${Date.now().toString(36)}-${++sequence}`});feedback=words[outcome.status]||words.failed;}
      catch(_){feedback=words.failed;}
      opening=false;render();
    }else if(places().some(place=>place.id===event.target_id)){
      try{await lp.setOutput('selectedPlaceId',event.target_id,{expectedRevision:state.revision});}
      catch(_){/* The Host preserves the newer selection. */}
    }
  });
  render();
})();
