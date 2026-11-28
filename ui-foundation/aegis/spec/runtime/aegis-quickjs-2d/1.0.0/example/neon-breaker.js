// Delivered program: all game rules run in QuickJS; the Host only supplies inputs.
(() => {
  const W = 640, H = 440, STEP = 1 / 120;
  let revision = 0, width = 640, height = 400, language = 'en', title = 'Neon Breaker';
  let phase = 'ready', level = 1, score = 0, lives = 3, combo = 0, paddle = 320;
  let bricks = [], balls = [], drops = [], particles = [], accumulator = 0, wide = 0, seed = 71;
  const text = (en, zh) => language.startsWith('zh') ? zh : en;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  function stage() {
    bricks = [];
    for (let row = 0; row < 6; row++) for (let col = 0; col < 10; col++) {
      if (level === 2 && row % 2 && (col === 0 || col === 9)) continue;
      bricks.push({x:24+col*60, y:91+row*26, hp:row < level ? 2 : 1, row});
    }
    balls = [{x:paddle,y:385,vx:185,vy:-255}]; drops = []; particles = []; wide = 0; accumulator = 0;
  }
  function reset() { level=1;score=0;lives=3;combo=0;paddle=320;phase='ready';stage(); }
  function toggle() {
    if (phase==='playing') phase='paused';
    else if (phase==='won'||phase==='over') {reset();phase='playing';}
    else phase='playing';
    accumulator=0;
  }
  function burst(x,y,color) {
    for(let i=0;i<6;i++){if(particles.length>=36)particles.shift();particles.push({x,y,vx:(random()-.5)*110,vy:(random()-.5)*100,life:.45,color});}
  }
  function step(dt) {
    wide=Math.max(0,wide-dt);const half=wide>0?66:44;
    for(const ball of balls){
      const oldY=ball.y;ball.x+=ball.vx*dt;ball.y+=ball.vy*dt;
      if(ball.x<15||ball.x>625){ball.x=Math.max(15,Math.min(625,ball.x));ball.vx*=-1;}
      if(ball.y<78){ball.y=78;ball.vy=Math.abs(ball.vy);}
      if(ball.vy>0&&oldY<=392&&ball.y>=386&&Math.abs(ball.x-paddle)<half+7){
        const offset=(ball.x-paddle)/half;ball.y=385;ball.vx=offset*235;ball.vy=-Math.sqrt(Math.max(13000,310*310-ball.vx*ball.vx));combo=0;
      }
      for(const brick of bricks){
        if(!brick.hp||ball.x+7<brick.x||ball.x-7>brick.x+54||ball.y+7<brick.y||ball.y-7>brick.y+18)continue;
        ball.vy*=-1;ball.y+=ball.vy*dt*2;brick.hp--;score+=10*(++combo);burst(ball.x,ball.y,'accent');
        if(!brick.hp&&random()<.19)drops.push({x:brick.x+27,y:brick.y,kind:random()<.5?'multi':'wide'});
        break;
      }
    }
    balls=balls.filter(ball=>ball.y<455);
    for(const drop of drops){drop.y+=80*dt;if(drop.y>=380&&drop.y<403&&Math.abs(drop.x-paddle)<half+10){
      drop.y=500;score+=25;
      if(drop.kind==='wide')wide=10;
      else if(balls.length<3){const b=balls[0]||{x:paddle,y:380};balls.push({x:b.x,y:b.y,vx:-160,vy:-265},{x:b.x,y:b.y,vx:160,vy:-265});balls=balls.slice(0,3);}
    }}
    drops=drops.filter(drop=>drop.y<460).slice(0,8);
    for(const p of particles){p.x+=p.vx*dt;p.y+=p.vy*dt;p.life-=dt;}particles=particles.filter(p=>p.life>0);
    if(!bricks.some(brick=>brick.hp)){if(level===3)phase='won';else{level++;phase='ready';stage();}}
    else if(!balls.length){lives--;combo=0;if(lives<=0)phase='over';else{phase='ready';balls=[{x:paddle,y:385,vx:185,vy:-255}];}}
  }
  function present() {
    const sx=width/W,sy=height/H,p=[];
    const rect=(x,y,w,h,color)=>p.push({type:'rect',x:x*sx,y:y*sy,width:w*sx,height:h*sy,color});
    const circle=(x,y,r,color)=>p.push({type:'circle',x:x*sx,y:y*sy,radius:r*Math.min(sx,sy),color});
    const label=(x,y,value,color='foreground',size=16)=>p.push({type:'text',x:x*sx,y:y*sy,text:value,size:Math.max(12,Math.min(32,size*Math.min(sx,sy))),color});
    label(130,25,title,'foreground',22);label(495,24,`${text('STAGE','关卡')} ${level}/3`,'accent');
    label(112,55,`${text('SCORE','得分')} ${String(score).padStart(5,'0')}`);label(470,55,`${text('LIVES','生命')} ${lives}  ·  ×${combo}`,'positive');
    for(let x=24;x<640;x+=60)rect(x,79,1,330,'muted');
    for(const b of bricks)if(b.hp){const color=['danger','accent','positive','muted','accent','positive'][b.row];rect(b.x,b.y,54,18,color);if(b.hp>1)rect(b.x+23,b.y+6,8,5,'background');}
    for(const drop of drops){rect(drop.x-8,drop.y-8,16,16,'positive');label(drop.x,drop.y,drop.kind==='wide'?'+':'3','background',12);}
    for(const particle of particles)circle(particle.x,particle.y,2,particle.color);
    rect(paddle-(wide>0?66:44),397,wide>0?132:88,9,'accent');
    for(const ball of balls)circle(ball.x,ball.y,7,'foreground');
    if(phase!=='playing'){
      rect(108,255,424,90,'background');
      label(320,277,phase==='won'?text('ALL THREE STAGES CLEAR','三关通关'):phase==='over'?text('GAME OVER','游戏结束'):phase==='paused'?text('PAUSED','已暂停'):text('READY TO LAUNCH','准备发球'),'foreground',22);
      label(320,315,text('Choose Start below to play','点击下方开始游戏'),'accent',15);
    }
    const target=(id,label,x,y,w,h,movable=false)=>({id,label,x:x*sx,y:y*sy,width:w*sx,height:h*sy,selected:false,movable});
    lp.present({state_revision:revision,summary:`${title}. ${text('Score','得分')} ${score}. ${text('Lives','生命')} ${lives}. ${text('Stage','关卡')} ${level}. ${phase}.`,animate:phase==='playing',primitives:p,targets:[
      target('paddle',text('Paddle · arrows or drag','挡板 · 方向键或拖动'),10,76,620,355,true),
      target('control',phase==='playing'?text('Pause','暂停'):phase==='ready'?text('Start','开始'):text('Continue / play again','继续／再玩'),210,255,220,90),
      target('left',text('Move left','向左移动'),0,415,70,24),target('right',text('Move right','向右移动'),570,415,70,24),target('restart',text('New game','重新开局'),510,0,125,38),
    ]});
  }
  lp.onState(({inputs,revision:next})=>{revision=next;language=String(inputs.locale||language);title=String(language.startsWith('zh')?inputs.titleZh||inputs.title:inputs.title||title);present();});
  lp.onInput(event=>{
    width=Math.max(240,event.width);height=Math.max(180,event.height);
    if(event.type==='tick'&&phase==='playing'){accumulator+=event.elapsed_ms/1000;let count=0;while(accumulator>=STEP&&count++<30&&phase==='playing'){step(STEP);accumulator-=STEP;}}
    else if(event.type==='activate'){if(event.target_id==='control')toggle();else if(event.target_id==='restart')reset();else if(event.target_id==='left')paddle-=30;else if(event.target_id==='right')paddle+=30;}
    else if(event.target_id==='paddle'&&['pointerdown','pointermove'].includes(event.type))paddle=event.x/width*W;
    else if(event.type==='move')paddle+=event.dx/width*W;
    paddle=Math.max(70,Math.min(570,paddle));
    if(phase==='ready'&&balls[0])balls[0].x=paddle;
    present();
  });
  lp.ready().then(({state,environment})=>{revision=state.revision;language=String(state.inputs.locale||environment.locale);title=String(language.startsWith('zh')?state.inputs.titleZh||state.inputs.title:state.inputs.title||title);seed=Number(state.inputs.seed)||71;reset();present();});
})();
