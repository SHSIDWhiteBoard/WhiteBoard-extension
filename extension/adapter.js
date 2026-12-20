/* Adapt the existing desktop UI's request contract to MV3 messaging. */
window.chrome ||= {};
const listeners=[];
window.chrome.webview={
  addEventListener(name,fn){if(name==='message')listeners.push(fn);},
  async postMessage(raw){
    let request;
    try {
      request=JSON.parse(raw);
      const result=await WBMessaging.send({type:'ui',path:request.path,body:request.body || {}});
      listeners.forEach(fn=>fn({data:{id:request.id,body:result}}));
    } catch(error){listeners.forEach(fn=>fn({data:{id:request?.id,error:error.message}}));}
  }
};
