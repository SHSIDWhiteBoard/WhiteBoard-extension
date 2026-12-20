/* Chrome can stop the MV3 worker between accepting a message and replying.
   Both the school page and the dashboard must reconnect independently. */
globalThis.WBMessaging = (() => {
  // A repeated lease from its owning tab returns the same ownership. Ready
  // only exposes the existing frame. Never replay a save, tab open or refresh.
  const repeatable = new Set(['mode', 'load', 'lease', 'peer-progress']);
  const repeatableUI = new Set(['/api/state', '/api/ready', '/api/progress', '/api/session',
    '/api/content', '/api/content/search-text', '/api/course', '/api/notification', '/api/links-displayed']);
  const disconnected = /message (?:channel|port) closed|receiving end does not exist|disconnected port|could not establish connection/i;
  const delays = [100, 300, 900];

  // Chrome can keep a channel open without ever resolving the request.
  // Bound the reads that block startup and the idempotent ready signal.
  // The initial state request may legitimately wait for school sign-in.
  async function request(message) {
    const timeout = message.type === 'mode' ? 2500 : message.type === 'load' ? 8000 :
      message.type === 'ui' && message.path === '/api/ready' ? 2500 : 0;
    const reply = chrome.runtime.sendMessage(message);
    if (!timeout) return reply;
    let timer;
    try {
      return await Promise.race([reply, new Promise(resolve => { timer = setTimeout(resolve, timeout); })]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function send(message) {
    const ui = message.type === 'ui';
    const safe = ui ? repeatableUI.has(message.path) : repeatable.has(message.type);
    for (let attempt = 0; ; attempt++) {
      try {
        const result = await request(message);
        // A missing reply and an explicit null (no saved account) differ.
        if (result != null) {
          if (!result.ok) throw Error(result.error || 'WhiteBoard could not complete this request.');
          if (ui && result.value?.__wbError) throw Error(result.value.error);
          if (result.value !== undefined) return result.value;
        }
      } catch (error) {
        if (/extension context invalidated/i.test(error.message)) {
          throw Error('WhiteBoard was reloaded. Refresh this Blackboard tab to reconnect.');
        }
        // A worker can also relay a channel failure from the school tab.
        // Keep authentication, validation and other application errors intact.
        if (!disconnected.test(error.message)) throw error;
      }
      if (!safe) throw Error('WhiteBoard lost its connection. Check the result before trying again.');
      if (attempt === delays.length) throw Error('WhiteBoard could not reconnect. Refresh this Blackboard tab to try again.');
      await new Promise(resolve => setTimeout(resolve, delays[attempt]));
    }
  }
  return {send};
})();
