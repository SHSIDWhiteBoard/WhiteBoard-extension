/* Shared by all school reads in a tab. Priorities are evaluated when a slot
   opens, so a click can jump ahead of background work already in the queue. */
globalThis.WBRequestQueue = class {
  constructor(priority) {
    this.priority=priority;
    this.limit=6;
    this.active=0;
    this.waiting=[];
    this.pauseUntil=0;
    this.fast=0;
    this.slow=0;
    this.resetMetrics();
  }
  resetMetrics() {
    this.metrics={requests:0,cache_hits:0,peak:0,limit:this.limit,classes:{}};
    this.seen=new Set();
  }
  describe(url,kind) {
    const course=/\/courses\/([^/]+)/.exec(url.pathname);
    const content=/\/contents\/([^/]+)/.exec(url.pathname);
    const cid=course ? decodeURIComponent(course[1]) : url.searchParams.get('course_id') || '';
    const iid=content ? decodeURIComponent(content[1]) : url.searchParams.get('content_id') || '';
    if (!kind) {
      const path=url.pathname;
      kind=/\/users\/me$/.test(path) ? 'identity' :
        /\/calendars\//.test(path) ? 'calendar' :
        /\/memberships$|\/users\/[^/]+\/courses$/.test(path) ? 'courses' :
        /myGrades|\/gradebook\//.test(path) ? 'grades' :
        /\/attachments$/.test(path) ? 'attachments' :
        url.searchParams.has('modified') ? 'changes' :
        /\/children$|\/contents$/.test(path) ? 'inventory' : 'details';
    }
    return {kind,cid,iid};
  }
  acquire(info) {
    return new Promise((resolve,reject)=>{
      this.waiting.push({info,resolve,reject});
      this.drain();
    });
  }
  drain() {
    if (!this.waiting.length || this.active>=this.limit) return;
    const delay=this.pauseUntil-Date.now();
    if (delay>0) {
      if (!this.timer) this.timer=setTimeout(()=>{this.timer=null;this.drain();},Math.min(delay,2147483647));
      return;
    }
    while (this.waiting.length && this.active<this.limit) {
      let best=0,score=Infinity;
      for (let i=0;i<this.waiting.length;i++) {
        const value=this.priority(this.waiting[i].info);
        if (value<score) {score=value;best=i;}
      }
      const [next]=this.waiting.splice(best,1);
      this.active++;
      this.metrics.peak=Math.max(this.active,this.metrics.peak);
      next.resolve();
    }
  }
  pause(ms) {
    this.pauseUntil=Math.max(this.pauseUntil,Date.now()+ms);
    this.limit=3;
    this.fast=this.slow=0;
  }
  release({kind},key,attempt,status,elapsed) {
    const metrics=this.metrics;
    const row=metrics.classes[kind]||={requests:0,retries:0,failures:0,repeated_urls:0,elapsed_ms:0};
    row.requests++;metrics.requests++;
    row.elapsed_ms+=Math.round(elapsed);
    if (attempt) row.retries++;
    if (this.seen.has(key)) row.repeated_urls++;
    this.seen.add(key);
    if (!status || status>=400) row.failures++;
    // Slow or timed-out requests shrink the window. Only a run of successful,
    // responsive requests raises it. A Retry-After pause applies to all workers.
    if (elapsed>1500 || !status) {
      this.fast=0;
      if (++this.slow>=3) {this.limit=Math.max(3,this.limit-1);this.slow=0;}
    } else if (status<400 && status>0 && this.pauseUntil<=Date.now()) {
      this.slow=0;
      if (elapsed<450 || (this.limit<6 && elapsed<950)) {
        // Grow by one only after a full window of quick responses. File
        // size probes also have their own lower ceiling in checkSizes().
        if (++this.fast>=this.limit) {this.limit=Math.min(16,this.limit+1);this.fast=0;}
      } else this.fast=0;
    }
    metrics.limit=this.limit;
    this.active--;
    this.drain();
  }
  cancel() {
    clearTimeout(this.timer);this.timer=null;
    for (const pending of this.waiting.splice(0)) pending.reject(Error('Refresh cancelled.'));
  }
};
