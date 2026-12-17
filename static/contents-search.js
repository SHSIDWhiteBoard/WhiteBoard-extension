/* Local Contents search. The index belongs to a single dashboard snapshot. */
globalThis.WBSearch = (() => {
  const segmenter = new Intl.Segmenter('zh', {granularity:'word'});
  const han = /\p{Script=Han}/u;

  // Keep original offsets so highlighting never inserts markup into raw HTML.
  function scan(text, emit) {
    for (const match of text.matchAll(/\p{Script=Han}+|(?:(?!\p{Script=Han})\p{L})+|\p{N}+/gu)) {
      const raw = match[0], start = match.index;
      if (han.test(raw)) {
        for (const {segment,index} of segmenter.segment(raw)) emit(segment, start+index, start+index+segment.length);
      } else {
        let offset = start;
        for (const piece of raw.split(/(?<=[a-z])(?=[A-Z]{2})|(?<=[A-Z])(?=[A-Z][a-z])/)) {
          emit(piece.normalize('NFKC').toLowerCase(), offset, offset+piece.length);
          offset+=piece.length;
        }
      }
    }
  }
  function words(text) {
    const tokens = [];
    scan(text, word => tokens.push(word));
    return tokens;
  }

  // Recognize the longest alias first, e.g. "internal assessment" is one
  // concept and can match IA in either direction.
  const aliases = new Map();
  for (const group of WBSearchSynonyms) {
    const phrases = group.map(words);
    for (const phrase of phrases) {
      const first = phrase[0];
      if (!aliases.has(first)) aliases.set(first, []);
      aliases.get(first).push({phrase,phrases});
    }
  }
  for (const choices of aliases.values()) choices.sort((a,b) => b.phrase.length-a.phrase.length);
  const at = (tokens,i,phrase) => phrase[0]===tokens[i] && phrase.every((word,j) => tokens[i+j] === word);

  function parse(query) {
    const terms = new Map();
    for (const part of query.matchAll(/"([^"]*)"|“([^”]*)”|[^"“”]+/gu)) {
      const quoted = part[1] != null || part[2] != null;
      const tokens = words(part[1] ?? part[2] ?? part[0]);
      for (let i=0; i<tokens.length;) {
        const group = !quoted && aliases.get(tokens[i])?.find(entry => at(tokens,i,entry.phrase));
        const literal = quoted ? tokens : group ? group.phrase : [tokens[i]];
        const variants = group ? group.phrases : [literal];
        const key = (quoted ? '"' : '') + variants[0].join(' ');
        if (!terms.has(key)) terms.set(key,{literal,variants,quoted,singles:new Map()});
        i += literal.length;
      }
    }
    return [...terms.values()];
  }

  // A single insertion, deletion, substitution or adjacent transposition.
  function typo(a,b) {
    if (a.length < 5 || a.length > 48 || Math.abs(a.length-b.length)>1 || !/^[a-z]+$/.test(a)) return false;
    if (a.length>b.length) [a,b]=[b,a];
    let i=0;
    while (i<a.length && a[i]===b[i]) i++;
    if (a.length!==b.length) return a.slice(i)===b.slice(i+1);
    return a.slice(i+1)===b.slice(i+1) ||
      (a[i]===b[i+1] && a[i+1]===b[i] && a.slice(i+2)===b.slice(i+2));
  }

  function match(tokens,i,term) {
    const word = tokens[i];
    if (at(tokens,i,term.literal)) return {quality:1, length:term.literal.length};
    if (term.quoted) return null;
    for (const phrase of term.variants) {
      if (at(tokens,i,phrase)) return {quality:0.95,length:phrase.length};
    }
    if (term.singles.has(word)) return term.singles.get(word);
    let best = 0;
    for (const phrase of term.variants) {
      if (phrase.length!==1) continue;
      const target = phrase[0];
      if (target.length>=3 && (target+'s'===word || word+'s'===target)) best=Math.max(best,0.92);
      else if ((target.length>=3 || han.test(target)) && word.includes(target)) best=Math.max(best,0.65);
      else if (typo(target,word)) best=Math.max(best,0.7);
    }
    const result = best ? {quality:best,length:1} : null;
    term.singles.set(word,result);
    return result;
  }

  function highlight(text,terms,escape) {
    if (!terms) return escape(text);
    const tokens=[], spans=[];
    scan(text,(word,start,end) => { tokens.push(word); spans.push({start,end}); });
    let html='', offset=0;
    for (let i=0;i<tokens.length;i++) {
      let length=0;
      for (const term of terms) length=Math.max(length, match(tokens,i,term)?.length || 0);
      if (!length) continue;
      const start=spans[i].start, end=spans[i+length-1].end;
      html+=escape(text.slice(offset,start))+'<mark>'+escape(text.slice(start,end))+'</mark>';
      offset=end;
      i+=length-1;
    }
    return html+escape(text.slice(offset));
  }

  // Filename, course, immediate parent, other ancestors, description, body.
  const weights=[6,5,4,3,2,1];
  function fields(hit,shared) {
    const node=hit.node, ext=(node?.extension || '').replace(/^\./,'');
    const folders=hit.folders || [];
    // Include the extension once so a quoted filename can match across the dot.
    const name=ext && !hit.name.toLowerCase().endsWith('.'+ext.toLowerCase()) ? hit.name+'.'+ext : hit.name;
    const tokens=words(name);
    const stem=ext ? tokens.slice(0,-1) : tokens;
    const context=[node ? hit.course : '',folders.at(-1),folders.slice(0,-1).join(' ')].map(value=>{
      if (!shared.has(value)) shared.set(value,words(value || ''));
      return shared.get(value);
    });
    return {fields:[tokens,...context,words(node?.description || hit.description || ''),words(hit.text || '')],
      title:tokens.join(' '),stem:stem.join(' ')};
  }

  function rank(hits,query,cache,now=Date.now()) {
    const terms=parse(query);
    if (!terms.length || !hits.length) return [];
    const totals=weights.map(()=>0), frequency=terms.map(()=>0);
    const shared=new Map();
    const docs=hits.map(hit => {
      let doc=cache.get(hit.key);
      if (!doc) { doc=fields(hit,shared); cache.set(hit.key,doc); }
      doc.fields.forEach((field,j)=>totals[j]+=field.length);
      return doc;
    });
    const average=totals.map(total=>total/hits.length || 1);
    const results=[];
    const exact=words(query).join(' ');
    for (let d=0;d<docs.length;d++) {
      const doc=docs[d].fields, tf=terms.map(()=>0), quality=terms.map(()=>0);
      let description=false, body=false;
      for (let j=0;j<doc.length;j++) {
        const field=doc[j];
        if (!field.length) continue;
        // BM25F combines field frequencies after length normalization.
        const weight=weights[j]/(0.5+0.5*field.length/average[j]);
        for (let t=0;t<terms.length;t++) {
          for (let i=0;i<field.length;i++) {
            const found=match(field,i,terms[t]);
            if (!found) continue;
            tf[t]+=weight*found.quality;
            quality[t]=Math.max(quality[t],found.quality);
            if (j===4) description=true;
            if (j===5) body=true;
            i+=found.length-1;
          }
        }
      }
      if (!tf.some(Boolean) || terms.some((term,t)=>term.quoted && !tf[t])) continue;
      tf.forEach((value,t)=>{if (value) frequency[t]++;});
      const exactName=docs[d].title===exact || docs[d].stem===exact;
      results.push({hit:hits[d],tf,quality,description,body,exactName});
    }
    const idf=frequency.map(n=>Math.log(1+(hits.length-n+0.5)/(n+0.5)));
    return results.map(({hit,tf,quality,description,body,exactName})=>{
      const coverage=tf.filter(Boolean).length/terms.length;
      let score=0;
      for (let i=0;i<tf.length;i++) score+=idf[i]*quality[i]*tf[i]*3/(2+tf[i]);
      score*=coverage;
      if (coverage===1) score+=6;
      if (exactName) score+=10;
      const uploaded=hit.node?.date_ts;
      if (uploaded) score+=0.15/(1+Math.max(0,now/1000-uploaded)/2592000);
      return {...hit,terms,score,matchLabel:body ? 'File text' : description ? 'Description' : ''};
    });
  }
  return {rank,highlight};
})();
