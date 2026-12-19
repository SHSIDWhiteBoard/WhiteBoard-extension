/* Only extension frames may dispatch UI actions; only the school content script
   may access cached account data. Never bridge arbitrary page postMessages. */
importScripts('config.js','core.js');
const ORIGIN = WB_CONFIG.origin;
const UI = chrome.runtime.getURL('ui/index.html');
const UI_ROUTES = new Set(['/api/state','/api/session','/api/progress','/api/refresh','/api/cancel',
  '/api/content','/api/content/search-text','/api/priority','/api/course','/api/settings','/api/assignments','/api/open','/api/storage','/api/notification',
  '/api/storage/clear','/api/native','/api/ready','/api/download','/api/download/cancel']);
let dbPromise;
function database() {
  return dbPromise ||= new Promise((resolve,reject) => {
    const request = indexedDB.open('whiteboard',1);
    request.onupgradeneeded = () => request.result.createObjectStore('accounts');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(Error('Could not open extension storage.'));
  });
}
async function record(action, key, value) {
  const db = await database();
  return new Promise((resolve,reject) => {
    const tx = db.transaction('accounts',action === 'get' ? 'readonly' : 'readwrite');
    const store = tx.objectStore('accounts');
    const request = action === 'get' ? store.get(key) : action === 'put' ? store.put(value,key) : store.delete(key);
    tx.oncomplete = () => resolve(request.result ?? null);
    tx.onerror = () => reject(Error('Could not save extension data.'));
    tx.onabort = tx.onerror;
  });
}
function school(sender) {
  try {return sender.id === chrome.runtime.id && sender.tab && sender.frameId === 0 && new URL(sender.url).origin === ORIGIN;}
  catch {return false;}
}
function ui(sender) {
  try {return sender.id === chrome.runtime.id && sender.tab && sender.frameId > 0 && sender.url.split(/[?#]/)[0] === UI && new URL(sender.tab.url).origin === ORIGIN;}
  catch {return false;}
}
function keyFor(user) {
  if (typeof user !== 'string' || !user || user.length > 512) throw Error('Invalid account.');
  return ORIGIN + '\n' + user;
}
let queue = Promise.resolve();
function serialize(fn) {const next = queue.then(fn,fn);queue = next.catch(()=>{});return next;}
// Keep tab events ordered, including across service-worker restarts. A moved tab
// loses its return target; shifts caused by inserting other tabs do not count.
let tabQueue = Promise.resolve();
function serializeTabs(fn) {const next = tabQueue.then(fn,fn);tabQueue = next.catch(()=>{});return next;}
chrome.tabs.onActivated.addListener(info=>{
  serializeTabs(()=>chrome.storage.session.set({['activeTab:'+info.windowId]:info.tabId}));
});
function forgetTabReturn(tabId) {
  serializeTabs(()=>chrome.storage.session.remove('returnToWhiteBoard:'+tabId));
}
chrome.tabs.onMoved.addListener(forgetTabReturn);
chrome.tabs.onDetached.addListener(forgetTabReturn);
chrome.tabs.onRemoved.addListener((tabId,info)=>{
  serializeTabs(async()=>{
    const returnKey='returnToWhiteBoard:'+tabId,activeKey='activeTab:'+info.windowId;
    const saved=await chrome.storage.session.get([returnKey,activeKey]);
    await chrome.storage.session.remove(['native:'+tabId,returnKey]);
    if(info.isWindowClosing){await chrome.storage.session.remove(activeKey);return;}
    const parentId=saved[returnKey];
    if(parentId===undefined||saved[activeKey]!==tabId)return;
    try {
      const parent=await chrome.tabs.get(parentId);
      if(parent.windowId===info.windowId&&new URL(parent.url).origin===ORIGIN)
        await chrome.tabs.update(parent.id,{active:true});
    } catch { /* The original WhiteBoard tab may have closed or navigated away. */ }
  });
});
// Updating the URL before Chrome commits the initial about:blank can abort
// the destination navigation. Subscribe first so a fast load is not missed.
function blankTabReady(tabId) {
  return new Promise((resolve,reject)=>{
    function finish(error) {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(updated);
      if(error)reject(error);else resolve();
    }
    function updated(id,change) {
      if(id===tabId&&change.status==='complete')finish();
    }
    // A browser that omits the event can still navigate after this grace period.
    const timer=setTimeout(finish,5000);
    chrome.tabs.onUpdated.addListener(updated);
    chrome.tabs.get(tabId).then(tab=>{if(tab.status==='complete')finish();},finish);
  });
}
async function dispatch(message,sender) {
  if (!message || JSON.stringify(message).length > 40 * 1024 * 1024) throw Error('Invalid message size.');
  if (message.type === 'ui' && ui(sender)) {
    if (!UI_ROUTES.has(message.path) || !message.body || typeof message.body !== 'object' || Array.isArray(message.body) || JSON.stringify(message.body).length > 1024 * 1024) throw Error('Invalid action.');
    return chrome.tabs.sendMessage(sender.tab.id, {type:'action',path:message.path,body:message.body}, {frameId:0});
  }
  if (!school(sender)) throw Error('This action requires the school page.');
  if (message.type === 'dashboard') {await chrome.tabs.create({url:ORIGIN+'/webapps/portal/execute/tabs/tabAction?tab_tab_group_id=_1_1'});return {ok:true};}
  if (message.type === 'load' || message.type === 'prune') return serialize(async()=>{
    const key=keyFor(message.user),saved=await record('get',key);
    if(saved&&WBCore.pruneNotifications(saved))await record('put',key,saved);
    return message.type==='load'?saved:null;
  });
  if (message.type === 'save') {
    if (message.value?.user !== message.user || message.value?.origin !== ORIGIN) throw Error('Account mismatch.');
    return serialize(async()=>{
      const key=keyFor(message.user),previous=await record('get',key),next=message.value;
      // Read state is monotonic: a stale tab or an in-flight crawl must not
      // undo an explicit acknowledgment made elsewhere in this account.
      const acknowledged=[...new Set([...(previous?.settings?.acknowledged_notifications||[]),...(next.settings?.acknowledged_notifications||[])])];
      // Keep only the ID and original detection time until normal expiry so
      // an older crawl cannot restore a deleted notice or its comparison.
      const deleted={...previous?.settings?.deleted_notifications};
      if(message.deleteNotification){
        const notice=next.model.content_notifications?.find(n=>n.id===message.deleteNotification);
        if(!notice)throw Error('Unknown notification.');
        deleted[notice.id]=notice.detected;
      }
      // A preference edit in a second tab must not replace the owner's crawl.
      if(message.settingsOnly&&previous){next.model=previous.model;}
      if(previous&&(previous.settingsUpdated||0)>(next.settingsUpdated||0)){
        next.settings=previous.settings;next.settingsUpdated=previous.settingsUpdated;
      }
      next.settings||={};next.settings.acknowledged_notifications=acknowledged;
      next.settings.deleted_notifications=deleted;
      WBCore.pruneNotifications(next);
      await record('put',key,next);
      return {settings:next.settings,settingsUpdated:next.settingsUpdated||0};
    });
  }
  if (message.type === 'clear') return record('delete',keyFor(message.user));
  if (message.type === 'open') {
    const url = new URL(message.url);
    if (!['https:','http:'].includes(url.protocol) || url.username || url.password || /[\x00-\x1f\\]/.test(message.url)) throw Error('Invalid link.');
    // Register the native-only tab BEFORE navigating so its content script cannot
    // replace the destination. Keep the exact URL and fragment intact.
    const source = await chrome.tabs.get(sender.tab.id);
    const tab = await chrome.tabs.create({url:'about:blank',active:false,
      windowId:source.windowId,index:source.index+1});
    await serializeTabs(()=>chrome.storage.session.set({['native:'+tab.id]:true,['returnToWhiteBoard:'+tab.id]:source.id}));
    await blankTabReady(tab.id);
    await chrome.tabs.update(tab.id,{url:url.href,active:true});
    return {ok:true};
  }
  if (message.type === 'mode') return (await chrome.storage.session.get('native:'+sender.tab.id))['native:'+sender.tab.id] || false;
  if (message.type === 'mode-set') {await chrome.storage.session.set({['native:'+sender.tab.id]:!!message.native});return true;}
  if (message.type === 'lease' || message.type === 'release') return serialize(async()=>{
    const key='lease:'+keyFor(message.user), saved=(await chrome.storage.session.get(key))[key];
    if (message.type === 'release') {
      if (saved?.tab === sender.tab.id) await chrome.storage.session.remove(key);
      return true;
    }
    if (saved && saved.tab !== sender.tab.id) {
      try {
        const status=await chrome.tabs.sendMessage(saved.tab,{type:'lease-status',user:message.user},{frameId:0});
        if (status?.busy) return {acquired:false,tab:saved.tab};
      } catch { /* The old document was closed or navigated; resume from disk. */ }
    }
    await chrome.storage.session.set({[key]:{tab:sender.tab.id}});
    return {acquired:true};
  });
  if (message.type === 'peer-progress' || message.type === 'peer-priority') {
    const key='lease:'+keyFor(message.user), saved=(await chrome.storage.session.get(key))[key];
    if (saved?.tab && saved.tab !== sender.tab.id) {
      try {return await chrome.tabs.sendMessage(saved.tab,{type:message.type,user:message.user,focus:message.focus},{frameId:0});} catch {}
    }
    return null;
  }
  throw Error('Unknown extension action.');
}
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  dispatch(message,sender).then(value=>reply({ok:true,value}),error=>reply({ok:false,error:error.message || 'Extension action failed.'}));
  return true;
});
chrome.action.onClicked.addListener(async tab=>{
  try {
    if (new URL(tab.url).origin === ORIGIN) {await chrome.tabs.sendMessage(tab.id,{type:'show'},{frameId:0});return;}
  } catch {}
  await chrome.tabs.create({url:ORIGIN+'/webapps/portal/execute/tabs/tabAction?tab_tab_group_id=_1_1'});
});
