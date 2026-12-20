/* Mount on browsing routes only. Never remove the real Blackboard document. */
(()=>{
  if(window.top!==window||location.origin!==WB_CONFIG.origin)return;
  let root,frame,ready=false,timeout,shown=false,wanted=false,engine,originalOverflow,changed=[];
  const remote=WBMessaging.send;
  function supported(){
    const p=location.pathname;
    if(/login|logout|assessment|assignment|discussion|attempt|grade|bbcswebdav|\/learn\/api\//i.test(p))return false;
    return p==='/'||/^\/webapps\/portal\//.test(p)||p==='/ultra'||p==='/ultra/'||/^\/ultra\/(stream|course$|calendar$)/.test(p)||
      /^\/webapps\/blackboard\/(content\/listContent.jsp|execute\/(launcher|modulepage\/view))$/.test(p);
  }
  function restore(){
    shown=false;if(frame){frame.hidden=true;frame.style.display='none';}
    for(const [element,inert] of changed)element.inert=inert;changed=[];
    if(originalOverflow!==undefined)document.documentElement.style.overflow=originalOverflow;
    if(root){root.style.height='38px';root.querySelector('button').textContent='Open WhiteBoard';}
  }
  async function native(){wanted=false;engine?.cancel();restore();await remote({type:'mode-set',native:true});}
  function cover(){
    if(!frame||!ready||!wanted||!supported()||engine?.job.auth_required)return;
    if(!shown){changed=[...document.body.children].filter(e=>e!==root).map(e=>[e,e.inert]);for(const [element]of changed)element.inert=true;}
    originalOverflow??=document.documentElement.style.overflow;document.documentElement.style.overflow='hidden';
    root.style.height='100vh';frame.hidden=false;frame.style.display='block';root.querySelector('button').textContent='Original Blackboard';shown=true;
  }
  function prepareFrame(){
    if(frame||!root||!supported())return;
    frame=document.createElement('iframe');
    frame.src=chrome.runtime.getURL('ui/index.html')+'?view='+crypto.randomUUID();
    frame.title='WhiteBoard dashboard';frame.hidden=true;
    frame.style.cssText='width:100%;height:calc(100% - 38px);border:0;background:white;display:none;';
    root.append(frame);
  }
  async function show(automatic=false){
    if(!supported()){await remote({type:'dashboard'});return;}
    if(!engine){await start(true);return;}
    if(engine.job.auth_required){location.reload();return;}
    const retry=wanted&&!automatic;
    // A retry in dashboard mode does not need another storage round trip.
    if(!automatic&&!retry)await remote({type:'mode-set',native:false});
    wanted=true;
    if(retry&&frame&&!ready){
      // If the last ready signal was lost, a click can replace the hidden
      // frame immediately. The verified account and running crawl stay put.
      frame.remove();frame=null;
      root.querySelector('span').textContent='WhiteBoard · browser preview';
    }
    prepareFrame();
    if(!ready){
      clearTimeout(timeout);
      timeout=setTimeout(()=>{
        if(ready||!wanted)return;
        // The original page is still usable. Keep a late frame and the
        // account's active refresh alive instead of discarding both.
        root.querySelector('span').textContent='WhiteBoard is still starting. Original Blackboard is available.';
        root.querySelector('button').textContent='Retry WhiteBoard';
      },20000);
    }else cover();
  }
  function toolbar(message='WhiteBoard · browser preview'){
    if(root)return;root=document.createElement('div');root.id='whiteboard-extension-root';
    root.style.cssText='position:fixed;top:0;left:0;width:100%;height:38px;z-index:2147483647;background:#0f172a;color:#fff;font:13px system-ui;box-shadow:0 1px 8px #0003;';
    const bar=document.createElement('div');bar.style.cssText='display:flex;align-items:center;justify-content:space-between;height:38px;padding:0 12px;';
    const text=document.createElement('span');text.textContent=message;
    const button=document.createElement('button');button.type='button';button.textContent='Open WhiteBoard';button.style.cssText='border:1px solid #64748b;background:#1e293b;color:white;border-radius:6px;padding:4px 12px;font:13px system-ui;cursor:pointer';button.addEventListener('click',()=>{(shown?native():show()).catch(error=>text.textContent=error.message);});
    bar.append(text,button);root.append(bar);document.body.append(root);
  }
  let starting;
  async function start(force=false){
    if(starting)return starting;
    starting=(async()=>{
      if(!supported()&&!force)return;
      // Build the hidden interface in parallel with the account check.
      // Its first state request waits for verified data. Native-only tabs
      // and unsupported routes never create the dashboard.
      let preload=false;
      const mounted=(document.body?Promise.resolve():new Promise(done=>
        document.addEventListener('DOMContentLoaded',done,{once:true}))).then(()=>{
          if(supported()){
            toolbar();
            if(preload)prepareFrame();
          }
        });
      try{
        const nativeOnly=await remote({type:'mode'});
        if(nativeOnly&&!force){await mounted;return;}
        preload=!nativeOnly;
        if(preload)prepareFrame();
        const candidate=new WBCrawler(WB_CONFIG.origin,remote,{dashboard:true});
        await candidate.initialize();
        if(!supported())return;
        engine=candidate;
        // Let the portal finish rendering while course and calendar requests
        // run. A new or retried frame always joins this same refresh.
        candidate.refresh({initial:true}).catch(async error=>{
          if(error.auth){wanted=false;restore();}
          await mounted;
          if(root)root.querySelector('span').textContent=error.message;
        });
        await mounted;
        if(supported()&&!candidate.job.auth_required)await show(!nativeOnly);
      }
      catch(error){
        preload=false;
        await mounted;restore();
        if(!engine&&frame){frame.remove();frame=null;ready=false;}
        if(root)root.querySelector('span').textContent=error.message;
      }
    })().finally(()=>starting=null);return starting;
  }
  chrome.runtime.onMessage.addListener((message,sender,reply)=>{
    if(sender.id!==chrome.runtime.id)return;
    if(message.type==='lease-status'){reply({busy:engine?.user===message.user&&!!(engine?.running||engine?.starting)});return;}
    if(message.type==='peer-progress'){reply(engine?.user===message.user?engine.job:null);return;}
    if(message.type==='peer-priority'){
      if(engine?.user===message.user&&engine.running)engine.setFocus(message.focus);
      reply(true);return;
    }
    if(message.type==='show'){show().catch(()=>{});reply(true);return;}
    if(message.type!=='action')return;
    (async()=>{
      if(message.path==='/api/ready'){
        if(!frame?.isConnected||message.frameURL!==frame.src)return {ok:false};
        ready=true;clearTimeout(timeout);
        if(root)root.querySelector('span').textContent='WhiteBoard · browser preview';
        cover();return {ok:true};
      }
      if(message.path==='/api/native'){await native();return {ok:true};}
      if(!engine&&starting&&message.path==='/api/state')await starting;
      if(!engine)throw Error('Sign in on Blackboard first.');
      try{return await engine.action(message.path,message.body||{});}
      catch(error){if(error.auth){wanted=false;engine.expire();restore();if(root)root.querySelector('span').textContent=error.message;if(message.path==='/api/session')return {auth_required:true,message:error.message};}throw error;}
    })().then(reply,error=>reply({__wbError:true,error:error.message}));return true;
  });
  let lastURL=location.href;
  setInterval(()=>{
    if(location.href===lastURL)return;lastURL=location.href;
    if(!supported()){engine?.cancel();restore();}else if(!shown)start().catch(()=>{});
  },1000);
  window.addEventListener('pagehide',()=>engine?.cancel());
  // Wake the extension while the user signs in normally. No form access,
  // account lookup, or network requests are needed on the login page.
  if(/^\/webapps\/login\/?$/.test(location.pathname))remote({type:'prepare'}).catch(()=>{});
  start().catch(()=>{});
})();
