/* Mount on browsing routes only. Never remove the real Blackboard document. */
(()=>{
  if(window.top!==window||location.origin!==WB_CONFIG.origin)return;
  let root,frame,ready=false,timeout,shown=false,wanted=false,engine,originalOverflow;
  let blockedBody,wasInert;
  const label='WhiteBoard · browser preview';
  const remote=async message=>{
    if(!globalThis.WBMessaging)throw Error('Reload WhiteBoard at chrome://extensions, then refresh Blackboard.');
    return WBMessaging.send(message);
  };
  function supported(){
    const p=location.pathname;
    if(/login|logout|assessment|assignment|discussion|attempt|grade|bbcswebdav|\/learn\/api\//i.test(p))return false;
    return p==='/'||/^\/webapps\/portal\//.test(p)||p==='/ultra'||p==='/ultra/'||/^\/ultra\/(stream|course$|calendar$)/.test(p)||
      /^\/webapps\/blackboard\/(content\/listContent.jsp|execute\/(launcher|modulepage\/view))$/.test(p);
  }
  function waitForBody(){
    if(document.body)return Promise.resolve();
    // Blackboard's portal scripts can hold DOMContentLoaded for a long time.
    // Stop observing as soon as there is somewhere to put the toolbar.
    return new Promise(resolve=>{
      const observer=new MutationObserver(()=>{
        if(!document.body)return;
        observer.disconnect();resolve();
      });
      observer.observe(document,{childList:true,subtree:true});
    });
  }
  function showStatus(){
    if(!root||shown||root.firstElementChild.querySelector('iframe'))return;
    // A hidden dashboard can share an idle renderer with Chrome's extension
    // worker. Render the startup indicator in the extension before waiting
    // for either of them. This document has no scripts or account data.
    const status=document.createElement('iframe');
    status.title='Starting WhiteBoard';
    status.tabIndex=-1;
    // The last four pixels line up with the dashboard's progress bar.
    status.style.cssText='position:absolute;top:0;left:0;display:block;border:0;width:100%;height:42px;pointer-events:none;';
    status.src=chrome.runtime.getURL('ui/startup.html');
    root.firstElementChild.prepend(status);
    const text=root.querySelector('span');
    text.style.marginLeft='37px';
    text.textContent='Starting WhiteBoard…';
  }
  function finishStatus(message=label){
    if(!root)return;
    root.firstElementChild.querySelector('iframe')?.remove();
    const text=root.querySelector('span');
    text.style.marginLeft='';
    text.textContent=message;
  }
  function blockBody(body){
    if(blockedBody===body)return;
    if(blockedBody)blockedBody.inert=wasInert;
    blockedBody=body;
    if(body){wasInert=body.inert;body.inert=true;}
  }
  function restore(){
    finishStatus();
    shown=false;if(frame){frame.hidden=true;frame.style.display='none';}
    blockBody(null);
    if(originalOverflow!==undefined){
      document.documentElement.style.overflow=originalOverflow;originalOverflow=undefined;
    }
    if(root){root.style.height='38px';root.querySelector('button').textContent='Open WhiteBoard';}
  }
  async function native(){wanted=false;engine?.cancel();restore();await remote({type:'mode-set',native:true});}
  function cover(){
    if(!frame||!ready||!wanted||!supported()||engine?.job.auth_required)return;
    blockBody(document.body);
    originalOverflow??=document.documentElement.style.overflow;document.documentElement.style.overflow='hidden';
    root.style.height='100vh';frame.hidden=false;frame.style.display='block';root.querySelector('button').textContent='Original Blackboard';shown=true;
    finishStatus();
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
    if(!ready||!automatic)showStatus();
    // A retry in dashboard mode does not need another storage round trip.
    if(!automatic&&!retry){
      try{await remote({type:'mode-set',native:false});}
      catch(error){finishStatus(error.message);return;}
    }
    wanted=true;
    if(retry&&frame&&!ready){
      // If the last ready signal was lost, a click can replace the hidden
      // frame immediately. The verified account and running crawl stay put.
      frame.remove();frame=null;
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
  function toolbar(){
    if(root)return;root=document.createElement('div');root.id='whiteboard-extension-root';
    root.style.cssText='position:fixed;top:0;left:0;width:100%;height:38px;z-index:2147483647;background:#0f172a;color:#fff;font:13px system-ui;box-shadow:0 1px 8px #0003;';
    const bar=document.createElement('div');bar.style.cssText='display:flex;align-items:center;gap:9px;height:38px;padding:0 12px;';
    const text=document.createElement('span');text.setAttribute('role','status');text.textContent=label;text.style.marginRight='auto';
    const button=document.createElement('button');button.type='button';button.textContent='Open WhiteBoard';button.style.cssText='border:1px solid #64748b;background:#1e293b;color:white;border-radius:6px;padding:4px 12px;font:13px system-ui;cursor:pointer';button.addEventListener('click',()=>{(shown?native():show()).catch(error=>text.textContent=error.message);});
    // The portal may replace its body as scripts finish loading. Keep the
    // toolbar and dashboard alive alongside it, including on frameset pages.
    bar.append(text,button);root.append(bar);document.documentElement.append(root);
    new MutationObserver(()=>{
      if(shown)blockBody(document.body);
    }).observe(document.documentElement,{childList:true});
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
      const mounted=waitForBody().then(()=>{
        if(supported()){
          toolbar();
          showStatus();
          if(preload)prepareFrame();
        }
      });
      try{
        const nativeOnly=await remote({type:'mode'});
        if(nativeOnly&&!force){await mounted;finishStatus();return;}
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
    if(message.type==='peer-progress'){reply(engine?.user===message.user?engine.localProgress():null);return;}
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
