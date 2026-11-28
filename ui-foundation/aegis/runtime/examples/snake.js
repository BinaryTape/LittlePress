// A second delivered game exercises the same Frame, tick, targets and artifact contract.
(() => {
  const COLS=20,ROWS=14;
  let revision=0,width=640,height=400,locale='en',title='Snake Garden',phase='ready';
  let body=[],food,dir={x:1,y:0},next=dir,score=0,elapsed=0,seed=17;
  const text=(en,zh)=>locale.startsWith('zh')?zh:en;
  function random(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;}
  function feed(){const free=[];for(let y=0;y<ROWS;y++)for(let x=0;x<COLS;x++)if(!body.some(p=>p.x===x&&p.y===y))free.push({x,y});if(!free.length){phase='won';food=null;}else food=free[Math.floor(random()*free.length)];}
  function reset(){body=[{x:7,y:7},{x:6,y:7},{x:5,y:7}];dir={x:1,y:0};next=dir;score=0;elapsed=0;phase='ready';feed();}
  function steer(x,y){if(x!==-dir.x||y!==-dir.y)next={x,y};}
  function advance(){dir=next;const h={x:body[0].x+dir.x,y:body[0].y+dir.y};const eat=food&&h.x===food.x&&h.y===food.y;const occupied=eat?body:body.slice(0,-1);if(h.x<0||h.y<0||h.x>=COLS||h.y>=ROWS||occupied.some(p=>p.x===h.x&&p.y===h.y)){phase='over';return;}body.unshift(h);if(eat){score+=10;feed();}else body.pop();}
  function present(){
    const p=[],size=Math.min((width-24)/COLS,(height-92)/ROWS),ox=(width-COLS*size)/2,oy=66;
    const round=value=>Math.round(value*100)/100;
    const rect=(x,y,w,h,color)=>p.push({type:'rect',x:round(x),y:round(y),width:round(w),height:round(h),color});
    const label=(x,y,value,color='foreground',size=16)=>p.push({type:'text',x,y,text:value,color,size});
    label(width/2,22,title,'foreground',20);label(width/2,48,`${text('SCORE','得分')} ${score}  ·  ${text('LENGTH','长度')} ${body.length}`,'positive');
    for(let y=0;y<=ROWS;y++)rect(ox,oy+y*size,COLS*size,.5,'muted');
    for(let x=0;x<=COLS;x++)rect(ox+x*size,oy,.5,ROWS*size,'muted');
    body.forEach((b,i)=>rect(ox+b.x*size+1,oy+b.y*size+1,size-2,size-2,i?'positive':'accent'));
    if(food)p.push({type:'circle',x:ox+(food.x+.5)*size,y:oy+(food.y+.5)*size,radius:size*.34,color:'danger'});
    if(phase!=='playing'){label(width/2,height-12,phase==='over'?text('GAME OVER','游戏结束'):phase==='won'?text('GARDEN COMPLETE','填满花园'):phase==='paused'?text('PAUSED','已暂停'):text('READY TO GROW','准备出发'),'foreground',18);}
    const target=(id,label,x,y,w,h,movable=false)=>({id,label,x,y,width:w,height:h,selected:false,movable});
    lp.present({state_revision:revision,summary:`${title}. ${text('Score','得分')} ${score}. ${text('Length','长度')} ${body.length}. ${phase}.`,animate:phase==='playing',primitives:p,targets:[
      target('board',text('Board · arrow keys or swipe','棋盘 · 方向键或滑动'),ox,oy,COLS*size,ROWS*size,true),
      ...[['up',text('Up','向上')],['left',text('Left','向左')],['down',text('Down','向下')],['right',text('Right','向右')],['control',phase==='playing'?text('Pause','暂停'):text('Start / continue','开始／继续')],['restart',text('New game','重新开局')]].map(([id,label],i)=>target(id,label,Math.min(width-45,i*45),height-24,44,24)),
    ]});
  }
  lp.onState(({inputs,revision:r})=>{revision=r;locale=String(inputs.locale||locale);title=String(locale.startsWith('zh')?inputs.titleZh||inputs.title:inputs.title||title);present();});
  lp.onInput(e=>{
    width=Math.max(240,e.width);height=Math.max(180,e.height);
    if(e.type==='tick'&&phase==='playing'){elapsed+=e.elapsed_ms;const delay=Math.max(95,190-score/5);while(elapsed>=delay&&phase==='playing'){advance();elapsed-=delay;}}
    else if(e.type==='activate'){
      if(e.target_id==='restart')reset();
      else if(e.target_id==='control'){if(phase==='over'||phase==='won')reset();phase=phase==='playing'?'paused':'playing';elapsed=0;}
      else if(e.target_id==='left')steer(-1,0);else if(e.target_id==='right')steer(1,0);else if(e.target_id==='up')steer(0,-1);else if(e.target_id==='down')steer(0,1);
    }else if(e.type==='move'||e.type==='pointermove'){if(Math.abs(e.dx)>Math.abs(e.dy))steer(Math.sign(e.dx),0);else if(e.dy)steer(0,Math.sign(e.dy));}
    present();
  });
  lp.ready().then(({state,environment})=>{revision=state.revision;locale=String(state.inputs.locale||environment.locale);title=String(locale.startsWith('zh')?state.inputs.titleZh||state.inputs.title:state.inputs.title||title);seed=Number(state.inputs.seed)||17;reset();present();});
})();
