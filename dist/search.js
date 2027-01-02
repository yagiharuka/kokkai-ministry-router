(()=>{
'use strict';
const words = new Intl.Segmenter('ja', { granularity: 'word' });
const filler = new Set(['について','における','による','に関する','として','ため','政府','どのよう','どう','こと','もの','これ','それ','何','どこ','また','さらに','及び','並びに','より','から','ある','する','いる','れる','政策','対応','質問','現在','今後','我が国','日本','促進','推進','進める','検討','べき','では','ない','すべ','強化','必要','見直し','拡大','拡充','支援','改善','整備','充実','進め','いかが','でしょう','ます','ください','お願い','伺い','お伺い','お尋ね','対策','活躍']);
const normalize = value => String(value || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
// Grammar and generic scope words are not literal parts of a policy name.
// The complete question is still passed unchanged to the semantic reviewer.
for (const word of ['分野','領域','業界','あり方','在り方','どの','よう','どんな','いかなる','なぜ','行って','行う','行い','いるか','いく','図る','図って','伺う','お聞き','考えて','考える','取り組む','取り組んで','されて','されています','でしょうか','なって','なります']) filler.add(word);
const distinctive = word => word.length >= 2 && !filler.has(word) && !/^\d+$/.test(word);
function concepts(value) {
  const groups = []; let run = [], prefix = '';
  const flush = () => { if (run.length) { const text = run.join(''); groups.push({ text, parts: /^[\p{Script=Katakana}ー]+$/u.test(text) ? [text] : [...new Set(run.filter(distinctive))] }); } run = []; prefix = ''; };
  for (const part of words.segment(normalize(value))) {
    const word = part.segment.trim();
    if ((word === 'ー' || /^\p{Script=Katakana}$/u.test(word)) && run.length) { run[run.length - 1] += word; continue; }
    if (part.isWordLike && /^\p{Script=Han}$/u.test(word)) {
      if (word === '界') { flush(); continue; }
      if (run.length) run[run.length - 1] += word; else prefix = word;
      continue;
    }
    if (!part.isWordLike || !distinctive(word)) { flush(); continue; }
    run.push(prefix + word); prefix = '';
  }
  flush();
  return [...new Map(groups.filter(g => g.parts.length && g.text.length <= 80).map(g => [g.text, g])).values()].slice(0, 12);
}
function makePlan(question) {
  // Keep the requested change as a separate constraint, rather than treating
  // background discussion of the same topic as an answer to the proposal.
  let requestedAction = '';
  // Strip only a terminal request to explain the preceding topic. Segmenting
  // this wrapper can produce 教え / くだ / さい as false policy concepts.
  // Keep substantive 教える/説明 obligations and the complete model question.
  const relevanceText = normalize(question)
    .replace(/(?:について|に関して)(?:詳しく|具体的に)?教えて(?:ください|下さい)[。．.!！?？]*$/u, '')
    .replace(/を([\p{Script=Han}]{2,4})(?:する|す)?べき/gu,
    (whole, predicate) => {
      if (!/^(?:検討|議論|考慮|実施)$/.test(predicate)) requestedAction = predicate;
      return 'を進めるべき';
    });
  const groups = concepts(relevanceText);
  if (requestedAction && !groups.some(g => g.text === requestedAction)) groups.push({ text: requestedAction, parts: [requestedAction], role: 'requested_change' });
  return {groups};
}
function isChair(speech) {
  if (/委員長|議長|会長|座長/.test(`${speech.speakerRole || ''} ${speech.speakerPosition || ''}`)) return true;
  // NDL sometimes leaves the role fields empty for chairs. Read only the
  // speaker header; a lawmaker mentioning the chair in their question is not a chair.
  return /^[○〇][^\s。]{0,60}?(?:委員長|議長|会長|座長)(?:代理)?(?:\([^)]{0,50}\))?(?:\s|$)/u.test(normalize(speech.speech));
}
function isQuestioner(speech) {
  if (isChair(speech) || /大臣|副大臣|政務官|政府参考人|長官|局長|審議官|統括官/.test(
    (speech.speakerRole || '')+' '+(speech.speakerPosition || ''))) return false;
  // Some records omit the party, even though the speaker header identifies
  // a member. Keep chair, witness and government roles out of this fallback.
  return Boolean(speech.speakerGroup) ||
    /^[○〇][^\s。]{1,60}?(?:委員|議員)(?:\([^)]{1,50}\))?(?:\s|$)/u.test(normalize(speech.speech));
}
const titleRules = [
  [/経済産業|通商産業|資源エネルギー庁|中小企業庁|特許庁/, '経済産業省'],
  [/厚生労働|厚生省|労働省/, '厚生労働省'],
  [/文部科学|文部省|科学技術庁|スポーツ庁|文化庁/, '文部科学省'],
  [/総務省|総務大臣|自治省|郵政省|消防庁/, '総務省'],
  [/財務省|財務大臣|大蔵省|国税庁/, '財務省'],
  [/金融庁|金融担当|特命担当大臣[（(]金融[）)]/, '金融庁'],
  [/外務省|外務大臣/, '外務省'], [/法務省|法務大臣|出入国在留管理庁/, '法務省'],
  [/農林水産|農林省|水産庁|林野庁/, '農林水産省'],
  [/国土交通|運輸省|建設省|観光庁|気象庁|海上保安庁/, '国土交通省'],
  [/環境省|環境庁|環境大臣/, '環境省'], [/防衛省|防衛庁|自衛隊/, '防衛省'],
  [/デジタル庁|デジタル大臣/, 'デジタル庁'], [/こども家庭庁|こども政策担当|少子化対策担当/, 'こども家庭庁'],
  [/個人情報保護委員会/, '個人情報保護委員会'],
  [/内閣府|内閣官房|内閣総理大臣|官房長官|国家公安委員会|警察庁|消費者庁|公正取引委員会/, '内閣府・内閣官房等'],
];
function titleMinistries(title) {
  const normalized = normalize(title);
  return titleRules.map(([pattern, name]) => ({ name, at: normalized.search(pattern) }))
    .filter(r => r.at >= 0).sort((a, b) => a.at - b.at).map(r => r.name);
}
const $=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const tidy=q=>normalize(q).replace(/[。?？\s]+$/g,'');
let book;
const url=k=>'https://kokkai.ndl.go.jp/simple/txt/'+k;
// Keep punctuation in the source. The library's search treats the middle
// dot in Katakana names as optional, so use the same comparison for pairs.
const joinKatakana=value=>value.replace(/([\p{Script=Katakana}ー])[・·‧](?=[\p{Script=Katakana}ー])/gu,'$1');
const fold=x=>joinKatakana(normalize(x)).toLowerCase();
function termPattern(term){
 const escaped=term.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&');
 return escaped.replace(/([\p{Script=Katakana}ー])(?=[\p{Script=Katakana}ー])/gu,'$1[・･·‧]?');
}
const synonyms=[
 ['廃止','やめる','やめ','撤廃','なくす','取りやめ'],['縮小','削減','減らす','絞る'],['規制','制限','禁止'],['拡充','強化','増やす'],['無償化','無料化','無料','無料にし'],['販売','売る','売り'],['支援','補助','助成'],['見直し','見直す'],['義務化','義務付け'],['充電','充電設備','充電器','充電施設','充電インフラ'],['電気自動車','EV'],['マンション','集合住宅'],['起業','創業'],['子ども','子供','こども'],['減税','税制'],['給食費','学校給食費'],['保育所','保育園']
];
const skipWord=/^(?:政府|国会|方針|現在|現状|今後|最近|いつ|予定|問題|課題|質問|答弁|対応|必要性?|取り組み|取組|取り組む|日本|国民|自分|対策|具体的?|説明|状況|政策|なぜ|何故|どんな|どのよう|何か|ください|教え.*|.*[まい]すか|.*です|考え.*|.*どうか|.*べき.*|置く際|賛成|反対|推進|促進|実施|目的|効果|検証|賛否)$/u;
function planSearch(q){
 q=joinKatakana(q);
 const groups=makePlan(q).groups;
 const usable=t=>t.length<=36&&!skipWord.test(t)&&/[\p{Script=Han}\p{Script=Katakana}A-Za-z0-9]/u.test(t);
 const raw=groups.map(g=>g.text).filter(usable);
 const actions=synonyms.slice(0,9).filter(g=>g.some(t=>q.includes(t)));
 let focus=raw.filter(t=>!actions.some(g=>g.includes(t))&&!/^(?:する|やめ|やっ|始め|やる|進め|行う|求め|見る|聞き|知り|教え|増や|減ら|よる|置く|変え|思い|受け|取る|きく|限っ|なぜ|どう)/u.test(t));
 // Single-character subjects separated by particles disappear from compound
 // extraction. Preserve them without breaking apart an existing compound.
 const singles=[...words.segment(q)].filter(w=>w.isWordLike &&
   /^\p{Script=Han}$/u.test(w.segment) &&
   /^(?:[をやとのがはもにへ、]|$)/u.test(q.slice(w.index+1)) &&
   !/^[私我方等時今国何件点年円日月]$/u.test(w.segment) &&
   !raw.some(t=>t.includes(w.segment))).map(w=>w.segment);
 if(singles.length&&(!focus.length||q.startsWith(singles[0])||singles.length>1))
   focus=[...singles,...focus];
 if(!focus.length)focus=raw;
 if(!focus.length)focus=[...words.segment(q)].filter(w=>w.isWordLike&&usable(w.segment)).map(w=>w.segment);
 if(!focus.length)focus=[q.slice(0,36)];
 const simplify=t=>t.replace(/(?:すべき|する|した|して|させる|について|すれば|したい|したら|できる|ください|できます|なのか|いかが|どうなる|でしょうか)$/u,'').replace(/(充電)(?:器|設備|施設|インフラ)$/u,'$1').replace(/^(EV|ＥＶ)充電$/i,'充電');
 const main=[...new Set(focus.map(simplify).filter(Boolean))];
 if(!main.length)main.push(focus[0]);
 const parts=t=>groups.find(g=>g.text===t)?.parts.filter(v=>v.length>1&&usable(v))||[];
 const breakUp=t=>parts(t).length>=2?parts(t).slice(0,3).join(' '):t;
 const primary=main[0],sub=main[1],act=actions[0]?.[0];
 const routes=[];
 const add=(...a)=>{let v=[...new Set(a.filter(Boolean))].join(' ').trim();if(v&&!routes.includes(v))routes.push(v)};
 if(singles.length&&primary===singles[0]){
   // Keep the concrete objects and normalize the verb of the requested change.
   // For a chain of verbs the action nearest the object comes first.
   const predicates=actions.map(g=>({noun:g[0],at:Math.min(...g.map(w=>q.indexOf(w)).filter(i=>i>=0))})).sort((a,b)=>a.at-b.at);
   for(const {noun} of predicates.slice(0,2))add(primary,sub,noun);
 }
 if(sub){
   add(primary,sub,main[2]);
   if(main[2]&&!/[いしるた]..?$/.test(main[2]))add(primary,main[2]);
   add(primary,sub);
   if(parts(sub).length>=2)add(primary,parts(sub)[0]);

 }else if(act)add(primary,act);
 for(const g of synonyms.slice(9)){
   const from=g.find(t=>primary.includes(t));
   if(from&&primary.includes(g.find(t=>t!==from)))continue;
   if(from&&(!act||sub))add(primary.replace(from,g.find(t=>t!==from)),sub);
 }
 if(sub&&parts(primary).length>=2)add(breakUp(primary),sub);
 add(primary);
 if(act&&!sub)for(const g of synonyms.slice(9)){const from=g.find(t=>primary.includes(t));if(from)add(primary.replace(from,g.find(t=>t!==from)),act)}
 add(breakUp(primary));
 const terms=[...new Set([...main,...routes.flatMap(t=>t.split(' ')),...actions.flat(),...groups.flatMap(g=>g.parts).filter(t=>usable(t)&&t.length>1)])];
 return {routes:routes.slice(0,6),terms};
}
// Start a literal lookup only when the question names a specific policy.
function earlySource(question, route){
 const [subject,...qualifiers]=route.split(' ');
 const name=subject.match(/^([\p{Script=Han}\p{Script=Katakana}A-Za-z0-9々ー]{3,})(?:税制|制度|法|計画|条例|協定)$/u)?.[1];
 if(!name||/^(?:この|その|どの|現在|現行|新しい|新規|既存|新たな|いわゆる|支援|助成|優遇|給付|補助|行政|新設|以下)/u.test(name)||
   !fold(question).includes(fold(subject)))return null;
 const focused=qualifiers.length===1&&synonyms.slice(0,9).some(words=>words[0]===qualifiers[0]);
 return {route:focused?route:subject,start:1};
}
function together(x,y,terms,{radius=330,wordAnchor=false}={}){
 if(terms.length===1)return true;
 const local=t=>{
   let at=-1;
   while((at=t.indexOf(terms[0],at+1))>=0){
    if(wordAnchor&&/^[a-z0-9]+$/u.test(terms[0])&&
     /[a-z0-9]/u.test((t[at-1]??'')+(t[at+terms[0].length]??'')))continue;
    const near=t.slice(Math.max(0,at-radius),at+radius);
    if(terms.every(w=>near.includes(w)))return true;
   }
   return false;
 };
 const edge=Math.min(radius,300);
 return local(x)||local(y)||local(x.slice(-edge)+' '+y.slice(0,edge));
}
function orderedTerms(text,terms){
 if(terms.length<2)return false;
 return text.split(/[。！？!?\r\n]/u).some(line=>{
  let cursor=0;
  for(const t of terms){
   const pos=line.indexOf(t,cursor);
   if(pos<0)return false;
   cursor=pos+t.length;
  }
  return true;
 });
}
function extract(data,route,terms,broad=false,alternatives=[]){
 const required=fold(route).split(' '),signals=[...new Set(terms.map(fold).filter(t=>t.length>=2))],out=[],idx=new Map();
 for(const m of data.meetingRecord||[]){
  if(!/^[0-9a-z]{21}$/i.test(m.issueID)||!Array.isArray(m.speechRecord))continue;
  let ask=null,last=-1,sequence=0;
  for(const s of m.speechRecord.slice().sort((a,b)=>a.speechOrder-b.speechOrder)){
   let ord=Number(s.speechOrder);
   if(!Number.isSafeInteger(ord)||ord<=0||!s.speaker||!s.speech){ask=null;continue}
   if(last+1!==ord)ask=null;
   last=ord;
   if(isChair(s))continue;
   const title=s.speakerPosition||'';
   const gov=/大臣|政務官|政務次官|政府参考人|政府委員|長官|局長|審議官|統括官|内閣官房|公正取引委員会|国家公安委員会/.test(title)||titleMinistries(title).length>0||/^○(?:政府参考人|政府委員|国務大臣|内閣総理大臣|副大臣|大臣政務官)/.test(s.speech);
   const key=m.issueID+'/'+ord;
   const row=[m.nameOfHouse,m.nameOfMeeting,s.speaker,title,s.speakerRole,s.speakerGroup,s.speech];
   if(!gov){
    ask=isQuestioner(s)&&!s.speakerRole?{key,row,text:fold(s.speech)}:null;
    sequence=0;continue
   }
   if(!ask||s.speaker===ask.row[2]||s.speech.length<8)continue;
   const x=ask.text,y=fold(s.speech),literal=x.includes(required[0])||y.includes(required[0]);
   sequence++;
   // A question can cover several issues. Require the reply to retain one
   // of the two cues before an alternate name admits a new candidate.
   const alias=broad&&!literal?alternatives.find(([name,cue])=>
    (y.includes(name)||y.includes(cue))&&(x.includes(name)||y.includes(name))&&
    together(x,y,[name,cue],{radius:160,wordAnchor:true})):null;
   const matched=alias??required;
   const a=matched.filter(t=>x.includes(t)),b=matched.filter(t=>y.includes(t));
   if(broad){
    if(!literal&&!alias)continue;
    if(sequence>1&&!b.length&&!signals.some(t=>y.includes(t)))continue;
   }else{
    if(!required.every(t=>x.includes(t)||y.includes(t)))continue;
    if(sequence>1&&!b.length)continue;
    // A long intervention may switch topics before asking the minister.
    if(!b.length&&x.length>850&&!required.some(t=>x.slice(-500).includes(t)))continue;
    if(!together(x,y,required))continue;
    if(m.nameOfMeeting==='本会議'&&x.length>1600&&!b.length&&y.length>1200)continue;
   }
   let score=(alias?0:4)+(a.length===matched.length?4:0)+(b.length===matched.length?5:0);
   if(a.length&&b.length)score+=4;
   if(orderedTerms(y,matched))score+=19;
   if(orderedTerms(x,matched))score+=16;
   if(orderedTerms(x.slice(-500),matched))score+=4;
   if(a.some(t=>x.slice(-300).includes(t)))score+=2;
   if(!a.length&&x.length>2000)score-=2;
   if(/[かで]。|伺|お尋ね|質問|お答え|いかが|願い/.test(x.slice(-220)))score+=2;
   for(const t of signals){
    score+=Math.min(t.length,6)*((x.includes(t)?.6:0)+(y.includes(t)?.65:0));
   }
   idx.set(ask.key,ask.row);idx.set(key,row);
   if(broad&&m.nameOfMeeting==='本会議')score-=9;
   out.push({score,q:ask.key,a:key,date:m.date,route,alias});
  }
 }
 return {out,idx};
}
const candidateLimit=24;
function rankPool(chunks){
 const best=new Map();
 for(const {out,idx} of chunks)for(const row of out){
  const previous=best.get(row.a)?.row;
  if(!previous||(Boolean(row.alias)===Boolean(previous.alias)?row.score>previous.score:!row.alias)){
   best.set(row.a,{row,question:idx.get(row.q),answer:idx.get(row.a)});
  }
 }
 const sorted=[...best.values()].sort(({row:a},{row:b})=>b.score-a.score||b.date.localeCompare(a.date)||a.a.localeCompare(b.a));
 if(sorted.length<=candidateLimit)return sorted;
 const first=[],later=[],meetings=new Map(),questions=new Map();
 for(const candidate of sorted){
  const {row}=candidate,meeting=row.a.split('/')[0];
  const meetingCount=meetings.get(meeting)||0,questionCount=questions.get(row.q)||0;
  // Keep the strongest results. Then make room for other meetings and
  // interventions. Entries not selected here stay available in later pages.
  if(first.length>=candidateLimit||(first.length>=8&&(meetingCount>=4||questionCount>=2))){
   later.push(candidate);
   continue;
  }
  meetings.set(meeting,meetingCount+1);
  questions.set(row.q,questionCount+1);
  first.push(candidate);
 }
 return [...first,...later];
}
function candidatePage(pool,offset=0){
 const entries=pool.slice(offset,offset+candidateLimit);
 const pairs=entries.map(({row})=>[row.q,row.a]);
 const book=Object.fromEntries(entries.flatMap(({row,question,answer})=>[[row.q,question],[row.a,answer]]));
 const sources=Object.fromEntries(entries.map(({row})=>[row.a,row.route]));
 const alternateTerms=Object.fromEntries(entries.filter(({row})=>row.alias).map(({row})=>[row.a,row.alias]));
 const nextOffset=offset+pairs.length;
 return {pairs,book,sources,alternateTerms,pool,nextOffset:nextOffset<pool.length?nextOffset:0};
}

// Select up to two bounded, verbatim windows from each speaker. A second
// window can retain the reply opening or show the distinct qualifying phrase.
function focusExcerpt(text, terms, limit, scope){
 const source=text.trim();
 if(source.length<=limit)return source;
 const features=[...new Set(terms.map(fold).filter(t=>t.length>=2))];
 const width=Math.floor((limit-13)/2), starts=new Set([0,Math.max(0,source.length-width)]), scopeStarts=new Set();
 // Capture locations in the original text. NFKC and whitespace folding
 // can change character offsets, especially in long multi-topic speeches.
 for(const term of features){
  let count=0;
  for(const hit of source.matchAll(new RegExp(termPattern(term),'giu'))){
   starts.add(Math.min(source.length-width,Math.max(0,hit.index-58)));
   if(++count===8)break;
  }
 }
 // Preserve matches that need width normalization (e.g. fullwidth Latin).
 for(const line of source.matchAll(/[^。！？\r\n]+/gu)){
  const normalizedLine=fold(line[0]);
  if(features.some(term=>normalizedLine.includes(term)))starts.add(line.index);
  if(scope?.conditions.some(term=>normalizedLine.includes(term))){
   scopeStarts.add(Math.min(source.length-width,line.index));
   // Try the whole sentence from either edge so a late condition can
   // survive a long speech and still keep the words around it.
   scopeStarts.add(Math.max(0,line.index+line[0].length+1-width));
  }
 }
 const windows=[...new Set([...starts,...scopeStarts])].map(start=>{
  const quote=source.slice(start,start+width), normalized=fold(quote);
  const matching=features.filter(term=>normalized.includes(term));
  const conditions=scope?.conditions.filter(term=>normalized.includes(term))??[];
  const requested=scope?.requested.filter(term=>normalized.includes(term))??[];
  let scoped=0;
  const qualified=new Set();
  if(conditions.length){
   for(const value of quote.matchAll(/[^。！？\r\n]+[。！？]?/gu)){
    const sentence=fold(value[0]);
    if(!scope.anchors.some(term=>sentence.includes(term)))continue;
    const relevant=conditions.filter(term=>sentence.includes(term));
    if(!relevant.length)continue;
    // Prefer a complete statement and leave room for the adjacent question
    // or explanation when several windows cover the same condition.
    const complete=(value.index>0||start===0||/[。！？\r\n]/u.test(source[start-1]))&&
     (value.index+value[0].length<quote.length||/[。！？]$/u.test(value[0]));
    const contextAfter=quote.length-value.index-value[0].length>=30;
    if(complete)for(const term of relevant)qualified.add(term);
    scoped=Math.max(scoped,18+Math.min(relevant.length,4)*6+(complete?4:0)+(contextAfter?4:0));
   }
  }
  const termScore=matching.reduce((sum,term)=>sum+Math.min(term.length,8),0);
  return {start,quote,matching,conditions,requested,qualified,termScore,score:termScore+(conditions.length?14:0)+scoped+(requested.length?16:0)};
 });
 // Retain the best topical window even when the other window favors a
 // constraint elsewhere. Some replies only name the policy near the start.
 const first=windows.filter(window=>starts.has(window.start)).sort((a,b)=>b.termScore-a.termScore||a.start-b.start)[0];
 const extendsScope=window=>[...window.qualified].some(term=>!first.conditions.includes(term));
 const second=windows.filter(w=>Math.abs(w.start-first.start)>=width).sort((a,b)=>{
  const added=w=>w.matching.filter(t=>!first.matching.includes(t)).length*4+w.score+
   (w.conditions.some(term=>!first.conditions.includes(term))?12:0)+
   (!first.requested.length&&w.requested.length?16:0);
  return Number(extendsScope(b))-Number(extendsScope(a))||added(b)-added(a)||a.start-b.start;
 })[0];
 if(!second)return source.slice(first.start,first.start+limit);
 return [first,second].sort((a,b)=>a.start-b.start).map(w=>w.quote).join('\n[…省略…]\n');
}

// Divide the exact excerpts into numbered passages, keeping omitted gaps
// outside the ranges. The model only returns passage numbers.
function passageRanges(excerpt){
 const ranges=[];
 for(const window of excerpt.matchAll(/(?:^|\n\[…省略…\]\n)([\s\S]*?)(?=\n\[…省略…\]\n|$)/gu)){
  const text=window[1],start=window.index+window[0].length-text.length;
  let first=0;
  for(const sentence of text.matchAll(/[^。！？\n]*[。！？\n]+|[^。！？\n]+$/gu)){
   const end=sentence.index+sentence[0].length;
   if(end-first>=75&&text.length-end>=35){
    ranges.push([start+first,start+end]);
    first=end;
   }
  }
  if(first<text.length)ranges.push([start+first,start+text.length]);
 }
 return ranges;
}
function evidenceExcerpt(candidate,key,index,source){
 const range=Number.isInteger(index)&&candidate[key+'_ranges'][index-1];
 if(!range)return '';
 const quote=candidate[key].slice(...range).trim();
 return quote&&source.includes(quote)?quote:'';
}

function highlightTerms(row){return [...new Set(row.terms.flatMap(t=>t.split(' ')).filter(t=>t.length>0&&t.length<=26&&!/^\d{9}[A-Z]/.test(t)))].sort((a,b)=>b.length-a.length)}
function highlight(text,terms){
 const re=[...new Set(terms.map(fold).filter(Boolean))].map(termPattern).join('|');
 if(!re)return esc(text);
 return text.split(new RegExp('('+re+')','giu')).map((v,i)=>i%2?'<mark>'+esc(v)+'</mark>':esc(v)).join('')
}
function turn(k,ans,terms,route,excerpt){
 const s=book[k],text=s[6].trim();
 const part=excerpt??focusExcerpt(text,[...route.split(' '),...terms],295);
 return '<div class="turn '+(ans?'answer':'')+'"><div class="who"><b>'+(ans?'答弁':'質問')+' '+k.split('/')[1]+'</b>'+esc(s[2])+'<a target="_blank" rel="noopener noreferrer" href="'+url(k)+'">原文を開く</a></div><div class="utter">'+highlight(part,terms)+(text===part?'':'<button class="more" type="button" data-more="'+k+'">発言を全文表示</button>')+'</div></div>'
}
function renderEvidence(evidence){
 if(!evidence)return '<p class="evidence-note">AIが参照した箇所は表示できません。</p>';
 return '<details class="pair-evidence"><summary>AIが参照した原文</summary>'+
  '<div class="evidence-quote"><b>質問</b><blockquote>'+esc(evidence.question)+'</blockquote></div>'+
  '<div class="evidence-quote"><b>答弁</b><blockquote>'+esc(evidence.answer)+'</blockquote></div></details>';
}
function render(r){
 const pairs=r.showRetrieved?r.retrievedPairs:r.pairs;
 const headline=r.showRetrieved?'取得した質疑　'+pairs.length+'組':r.judgments
  ?'直接関連 '+r.direct+'組 ／ 参考 '+r.related+'組'+(r.uncertain?' ／ 保留 '+r.uncertain+'組':'')+(r.unreviewed?.length?' ／ 未確認 '+r.unreviewed.length+'組':'')
  :'質疑の候補　'+pairs.length+'組'+(r.unreviewed?.length?' ／ 未確認 '+r.unreviewed.length+'組':'');
 const resultNotice=[r.notice,r.failedSources?.length?'一部の会議録を取得できませんでした。':'',
  r.retryNotice,r.showRetrieved?'AIで除外した候補も含みます。':''].filter(Boolean).join(' ');
 const notice=resultNotice?'<p class="result-note">'+esc(resultNotice)+'</p>':'';
 $('content').innerHTML='<div class="tools"><h2>'+headline+'</h2></div><div class="sub">'+esc(r.q)+'</div>'+notice+'<div id="list"></div>';
 const terms=highlightTerms(r);
 let visible=0;
 $('list').innerHTML=pairs.map(([q,a])=>{
   const s=book[a],d=a.split('/')[0].slice(-8);
   const open=visible++===0;
   const sourceRoute=r.sources?.[a]??r.route;
   const label={direct:'直接関連',related:'参考',uncertain:'判断保留'}[r.judgments?.[a]]??
    (r.unreviewed?.includes(a)?'関連性未確認':r.showRetrieved?'AIで除外':'');
   const verdict=r.judgments?.[a];
   const evidence=verdict==='direct'||verdict==='related'?renderEvidence(r.evidence?.[a]):'';
   return '<article><details '+(open?'open':'')+'><summary><div class="meta"><span>'+d.slice(0,4)+'年'+Number(d.slice(4,6))+'月'+Number(d.slice(-2))+'日</span><span>'+esc(s[0])+' '+esc(s[1])+'</span>'+(label?'<span>'+label+'</span>':'')+'</div><div class="people"><strong>'+esc(book[q][2])+' の質問</strong><span>／</span><strong>'+esc(s[2])+' の答弁</strong><small>'+esc(s[3])+'</small></div></summary>'+evidence+turn(q,false,terms,sourceRoute,r.excerpts?.[a]?.question)+turn(a,true,terms,sourceRoute,r.excerpts?.[a]?.answer)+'</details></article>'
  }).join('')||'<div class="empty">'+(r.judgments?'取得した質疑に、この質問に関連すると確認できたものはありませんでした。':'今回確認した範囲では質疑の組を特定できませんでした。')+'検索語や会議の続きもお試しください。</div>';
  for(const b of $('list').querySelectorAll('[data-more]')){
   const elem=b.parentNode,snippet=elem.innerHTML.slice(0,elem.innerHTML.lastIndexOf('<button'));
   b.onclick=()=>{const expanded=b.textContent==='発言を全文表示';elem.innerHTML=expanded?highlight(book[b.dataset.more][6].trim(),terms):snippet;b.textContent=expanded?'抜粋に戻す':'発言を全文表示';elem.append(b);if(!expanded)elem.scrollIntoView({block:'nearest'})};
  }
 }
let nextTime=0,active=null,session=null;
const tell=msg=>{$('live-status').hidden=!msg;$('live-status').textContent=msg};
const nfmt=n=>Number(n).toLocaleString('ja-JP');
function updatePreview(){
 let q=tidy($('question').value);
 $('preview').textContent=q?'元の検索語　'+planSearch(q).routes[0]:'';
}
$('question').oninput=updatePreview;
$('question').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing&&(e.metaKey||e.ctrlKey)){e.preventDefault();
 if(!$('analysis-panel').hidden){if(!$('submit').disabled)$('form').requestSubmit($('submit'))}
 else if(!active)$('search').requestSubmit()}};
const searchApi = 'https://kokkai-ministry-router.haru620328.workers.dev/api';
const aiReplies=new Map();
const aiCacheDuration=3*60*1000,aiCacheLimit=12;
async function searchModel(operation,body,signal,cacheable){
 const key=operation+'\n'+body,cached=aiReplies.get(key);
 if(cached?.until>Date.now())return {ok:true,data:cached.data,reused:true};
 aiReplies.delete(key);
 const response=await fetch(searchApi+'/'+operation,{
  method:'POST',body,credentials:'omit',referrerPolicy:'no-referrer',signal,
 });
 const data=await response.json();
 if(response.ok&&data?.status==='ready'&&!signal.aborted&&cacheable(data)){
  if(aiReplies.size>=aiCacheLimit)aiReplies.delete(aiReplies.keys().next().value);
  aiReplies.set(key,{data,until:Date.now()+aiCacheDuration});
 }
 return {ok:response.ok,data,reused:false};
}
function validPlanQueries(data){
 if(!Array.isArray(data?.queries))return [];
 return [...new Set(data.queries.filter(value=>typeof value==='string'&&
  value.length>=2&&value.length<=80&&/^[\p{L}\p{N}々ー・ ]+$/u.test(value)).map(normalize).filter(Boolean))].slice(0,3);
}
async function chooseSearchRoutes(state, op) {
 const control = op.planController = new AbortController();
 const timer = setTimeout(() => control.abort(), 23000);
 tell('AIが質問を読み、会議録の検索語を考えています…');
 try {
  const {ok,data,reused}=await searchModel('search-plan',state.q,control.signal,reply=>validPlanQueries(reply).length>0);
  if(op.stopped)return;
  const aiQueries=validPlanQueries(data);
  if(ok&&data?.status==='ready'&&aiQueries.length){
    state.aiRoutes = aiQueries;
    state.subject = typeof data.subject==='string'&&/^[\p{L}\p{N}々ー・]{2,16}$/u.test(data.subject)
     ?data.subject:aiQueries[0].split(' ')[0];
    state.originalRoute = state.routes[0];
    state.routes = [...new Set([...aiQueries, ...state.routes])];
    const context = Array.isArray(data.context) ? data.context.filter(value =>
      typeof value === 'string' && /^[\p{L}\p{N}々ー・]{2,32}$/u.test(value)).slice(0, 8) : [];
    state.context = context;
    state.aliases = Array.isArray(data.aliases) ? data.aliases.filter(value =>
      typeof value === 'string' && /^[\p{L}\p{N}々ー・]{2,28}$/u.test(value)).slice(0, 2) : [];
    state.terms = [...new Set([...context, ...state.terms])];
    state.notice = 'AIの検索語　' + aiQueries.join(' ／ ') + (reused?'（前回の結果を使用）':'');
    return;
  }
  state.notice = data?.status === 'quota_exhausted'
    ? 'AIの無料枠が上限に達したため、元の検索語で調べました。'
    : 'AIの検索語を取得できなかったため、元の検索語で調べました。';
 } catch {
  state.notice = 'AIの検索語を取得できなかったため、元の検索語で調べました。';
 } finally {
  clearTimeout(timer);
  op.planController = null;
 }
}
const genericScope=/^(?:制度|事業|計画|法律|条例|基準|対象|方法|理由|調整|合わせ|合わせる|変える)$/u;
function alternateEvidence(state,route){
 const [primary,...constraints]=fold(route).split(' ');
 const names=[...new Set([state.subject,...(state.aliases??[])].map(fold))]
  .filter(name=>name.length>=2&&name!==primary&&!filler.has(name)&&!skipWord.test(name)&&!genericScope.test(name));
 const subjects=[primary,fold(state.subject),...names].filter(Boolean);
 const cues=[...new Set([...constraints,...(state.context??[]),
  ...(state.aiRoutes??[]).flatMap(value=>value.split(' ').slice(1))].map(fold))]
  .filter(cue=>cue.length>=2&&!filler.has(cue)&&!skipWord.test(cue)&&!genericScope.test(cue)&&
   !subjects.some(subject=>subject.includes(cue)||cue.includes(subject)));
 return names.flatMap(name=>cues.map(cue=>[name,cue]));
}
function reviewScope(route, state, originalTerms){
 const [topic,...constraints]=route.split(' ');
 const anchors=[...new Set([topic,state.subject].map(fold))].filter(term=>term.length>=2);
 const distinct=term=>!anchors.some(anchor=>anchor.includes(term));
 const conditions=[...new Set([...constraints,...(state.context??[]),...originalTerms].map(fold))]
  .filter(term=>term.length>=2&&/[\p{Script=Han}\p{Script=Katakana}A-Za-z0-9]/u.test(term)&&
   !filler.has(term)&&!skipWord.test(term)&&!genericScope.test(term)&&distinct(term));
 const actions=synonyms.slice(0,9).filter(group=>group.some(term=>state.q.includes(term))).flat().map(fold);
 const requested=[...new Set([...originalTerms.map(fold).filter(term=>conditions.includes(term)),...actions.filter(distinct)])];
 return {anchors,conditions,requested};
}
const verdicts=new Set(['direct','related','reject','uncertain']);
function pendingReviewIds(data,candidates){
 if(Array.isArray(data.pending))return new Set(data.pending);
 // An older Worker filled missing rows with 'uncertain' and only returned
 // the total checked count. Keep any ambiguous rows available for retry.
 if(Number.isInteger(data.checked)&&data.checked<candidates.length)
  return new Set(candidates.filter(({id})=>data.decisions?.[id]==='uncertain').map(({id})=>id));
 return new Set();
}
function quoteReferences(candidate,refs){
 return Array.isArray(refs)&&refs.length===2&&refs.every(Number.isInteger)&&
  refs[0]>0&&refs[0]<=candidate.question_ranges.length&&refs[1]>0&&refs[1]<=candidate.answer_ranges.length;
}
function completeReview(data,candidates){
 const pending=pendingReviewIds(data,candidates);
 return candidates.every(candidate=>{
  const label=data.decisions?.[candidate.id];
  return verdicts.has(label)&&!pending.has(candidate.id)&&
   (label==='reject'||label==='uncertain'||quoteReferences(candidate,data.evidence?.[candidate.id]));
 });
}
async function reviewShortlist(page, state, op) {
 const retrievedPairs=page.retrievedPairs??page.pairs;
 const priorPending=new Set(page.unreviewed??[]);
 const selected=priorPending.size?retrievedPairs.filter(([,answer])=>priorPending.has(answer)):retrievedPairs;
 if(!selected.length)return page;
 const originalTerms=makePlan(state.q).groups.map(group=>group.text);
 const candidates=selected.map(([q,a],i)=>{
  const route=page.sources[a],alternate=page.alternateTerms?.[a]??[];
  const terms=[...route.split(' '),...alternate,...(state.context??[]),...state.terms];
  const scope=reviewScope(alternate.length?alternate.join(' '):route,state,originalTerms);
  const question=focusExcerpt(page.book[q][6],terms,520,scope),answer=focusExcerpt(page.book[a][6],terms,580,scope);
  return {id:String(i+1),question,answer,question_ranges:passageRanges(question),answer_ranges:passageRanges(answer)};
 });
 const control=op.ctl=new AbortController();
 const timer=setTimeout(()=>control.abort(),32000);
 tell('質問と答弁の両方を、入力された問いと照合しています…');
 const unavailable=msg=>({...page,unreviewed:selected.map(([,answer])=>answer),notice:msg+' 以下は関連性未確認の候補です。'});
 try{
  const body=JSON.stringify({question:state.q,candidates});
  const {ok,data,reused}=await searchModel('search-pairs',body,control.signal,reply=>completeReview(reply,candidates));
  if(!ok||data?.status!=='ready'||!data.decisions)return unavailable(data?.status==='quota_exhausted'
   ?'無料枠の上限に達しました。':'関連性の確認を完了できませんでした。');
  const pending=pendingReviewIds(data,candidates);
  const judgments={...page.judgments},excerpts={...page.excerpts},evidence={...page.evidence};
  for(const [i,[q,a]] of selected.entries()){
   const candidate=candidates[i],label=data.decisions[candidate.id];
   if(pending.has(candidate.id)||!verdicts.has(label))continue;
   judgments[a]=label;
   excerpts[a]=candidate;
   const refs=data.evidence?.[candidate.id];
   if((label==='direct'||label==='related')&&quoteReferences(candidate,refs)){
    const questionQuote=evidenceExcerpt(candidate,'question',refs[0],page.book[q][6]);
    const answerQuote=evidenceExcerpt(candidate,'answer',refs[1],page.book[a][6]);
    if(questionQuote&&answerQuote)evidence[a]={question:questionQuote,answer:answerQuote};
   }
  }
  const groups={direct:[],related:[],uncertain:[],unreviewed:[]};
  for(const pair of retrievedPairs){
   const label=judgments[pair[1]];
   if(label!=='reject')groups[label??'unreviewed'].push(pair);
  }
  const unreviewed=groups.unreviewed.map(([,answer])=>answer);
  const notice=unreviewed.length?'一部の質疑はAIの判定が返っていないため未確認です。':reused?'同じ質疑の前回の判定を表示しています。':'';
  return {...page,notice,judgments,excerpts,evidence,unreviewed,retrievedPairs,
   direct:groups.direct.length,related:groups.related.length,uncertain:groups.uncertain.length,
   pairs:[...groups.direct,...groups.related,...groups.uncertain,...groups.unreviewed]};
 }catch{
  return unavailable('関連性の確認を完了できませんでした。');
 }finally{clearTimeout(timer);op.ctl=null}
}
const sameSource=(a,b)=>fold(a.route)===fold(b.route)&&(a.committee??'')===(b.committee??'');
const sourceLabel=source=>source.route+(source.committee?'（'+source.committee.replaceAll(' ','・')+'）':'');
function searchSources(routes){
 const sources=[];
 for(const route of routes.filter(Boolean)){
  const source={route,start:1};
  if(!sources.some(existing=>sameSource(existing,source)))sources.push(source);
 }
 return sources;
}
function alternateWording(state,original){
 const [anchor,focus]=state.aiRoutes[0].split(' ');
 if(!focus)return '';
 const [alternateAnchor,alternateFocus]=original.route.split(' ');
 if(alternateFocus){
  const shorter=alternateFocus.replace(/(?:導入|設置|整備|拡充|促進)$/u,'');
  return shorter.length>=3&&shorter!==alternateFocus?alternateAnchor+' '+shorter:'';
 }
 if(fold(original.route).includes(fold(focus))){
  const core=state.context?.filter(term=>term.length>=3&&term.length<focus.length&&focus.includes(term))
   .sort((a,b)=>b.length-a.length)[0];
  if(core)return anchor+' '+core;
 }
 if(/に関する法律$/u.test(original.route)&&!state.q.includes(original.route)){
  const originalTerms=state.originalRoute?.split(' ')??[];
  if(originalTerms.filter(term=>term.length===1).length>=2)return state.originalRoute;
 }
 if(!original.route.includes(anchor)||!/(?:制度|対策|事業)$/u.test(original.route))return '';
 // Generic programme descriptions can obscure the condition in the
 // user's question. Use a distinct cue that the planner already proposed.
 const cue=state.context?.find(term=>term.length>=4&&term.length<=12&&
  !term.includes(anchor)&&!state.aiRoutes.some(route=>route.includes(term)));
 if(!cue)return '';
 const last=[...words.segment(cue)].at(-1);
 const shorter=last?.index>=3&&focus.includes(last.segment)?cue.slice(0,last.index):cue;
 return anchor+' '+shorter;
}
function chooseThirdSource(state,original,pages){
 if(!original)return original;
 const alternative=alternateWording(state,original);
 if(alternative){
  const broader={route:alternative,start:1};
  if(!pages.some(page=>sameSource(page.source,broader)))return broader;
 }
 const meetings=new Map(pages.flatMap(page=>page.meetings.map(m=>[m.issueID,m.nameOfMeeting])));
 const plenary=[...meetings.values()].filter(name=>name==='本会議').length;
 if(state.subject&&meetings.size>=4&&plenary*4>=meetings.size*3&&pages.some(page=>page.next)){
  // Search the same focused wording across committees. The API
  // lists plenary records first and can group results by committee.
  // Don't use a guessed committee name or discard the original condition.
  const originalWords=state.originalRoute?.split(' ')??[];
  const userTopic=originalWords.length>=2&&fold(originalWords[0])===fold(state.subject);
  const route=userTopic?state.originalRoute:pages.find(page=>page.meetings.length)?.source.route??state.subject;
  return {route,committee:'委員会',start:1};
 }
 return original;
}
function makeUrl(source){
 const params=new URLSearchParams({any:source.route,recordPacking:'json',maximumRecords:'8',startRecord:String(source.start)});
 if(source.committee)params.set('nameOfMeeting',source.committee);
 return 'https://kokkai.ndl.go.jp/api/meeting?'+params;
}
async function getBatch(source,op){
 const delay=nextTime-Date.now();
 if(delay>0)await new Promise(resolve=>setTimeout(resolve,delay));
 if(op.stopped)throw Error('中止しました。');
 tell('国会図書館の会議録を検索しています…');
 const ctl=op.ctl=new AbortController();
 const timer=setTimeout(()=>ctl.abort(),40000);
 try{
  const res=await fetch(makeUrl(source),{signal:ctl.signal,credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store'});
  if(!res.ok)throw Error('国会図書館から応答エラーが返りました（'+res.status+'）。しばらくして再検索してください。');
  const data=await res.json();
  if(!data||data.error||data.errors||data.numberOfRecords==null||!Number.isFinite(+data.numberOfRecords)||(+data.numberOfRecords>0&&!Array.isArray(data.meetingRecord)))throw Error('検索結果を取得できませんでした。条件を変えるか、時間をおいてお試しください。');
  return data;
 }finally{clearTimeout(timer);op.ctl=null;nextTime=Date.now()+3100}
}
function paintResult(r){
 book=r.book;
 render(r);
 const reviewInfo=r.judgments?'関連性を確認した候補　'+Object.keys(r.judgments).length+' / '+r.retrievedPairs.length+'組':'';
 $('stats').textContent=[r.info,reviewInfo,
  ...(r.failedSources??[]).map(source=>'「'+sourceLabel(source)+'」の取得に失敗しました。'),
  '取得した会議（累計・重複除く） '+r.seenMeetings.length+'件 ／ 今回の質疑 '+r.pool.length+'組',
 ].filter(Boolean).join('\n');
 $('matched-terms').textContent=r.terms.length?'関連語　'+r.terms.join(' ／ '):'';
 $('matched-terms').hidden=!r.terms.length;
 $('live-results').hidden=false;
}
function showResult(state,page,{replace=false}={}){
 if(!replace&&state.current){state.back.push(state.current);if(state.back.length>6)state.back.shift()}
 state.current=page;
 session=state;
 tell('');
 repaint();
}
function mergeRetriedPage(previous,recovered){
 const count=recovered.pool.length;
 const available=previous.nextOffset?0:candidateLimit-(previous.retrievedPairs??previous.pairs).length;
 const added=candidatePage(recovered.pool.slice(0,available));
 // Keep the order and decisions of the existing page. Candidates that
 // don't fit here stay in the already-retrieved continuation.
 const pool=[...previous.pool,...recovered.pool];
 const offset=previous.pool.length+added.pairs.length;
 const previousPending=previous.unreviewed??(previous.judgments?[]:previous.pairs.map(([,answer])=>answer));
 return {
  ...previous,pool,nextOffset:previous.nextOffset||(offset<pool.length?offset:0),
  pairs:[...previous.pairs,...added.pairs],book:{...previous.book,...added.book},sources:{...previous.sources,...added.sources},
  alternateTerms:{...previous.alternateTerms,...added.alternateTerms},
  retrievedPairs:previous.retrievedPairs?[...previous.retrievedPairs,...added.pairs]:undefined,
  unreviewed:[...previousPending,...added.pairs.map(([,answer])=>answer)],
  terms:[...new Set([...previous.terms,...recovered.terms])],
  info:[previous.info,recovered.info].filter(Boolean).join('\n'),
  frontier:recovered.frontier,seenMeetings:recovered.seenMeetings,seenAnswers:recovered.seenAnswers,
  failedSources:previous.failedSources.slice(1),
  retryNotice:count?'再試行で質疑を'+count+'組追加しました。':
   '再試行を完了しました。追加の質疑は0組です。',
 };
}
function repaint(){
 const state=session,r=state.current;
 paintResult(r);
 const failedSource=r.failedSources?.[0];
 $('retry').hidden=!failedSource;
 $('retry').onclick=failedSource?()=>run(state,failedSource,{retryOf:r}):null;
 $('actions').replaceChildren();
 $('route-actions').replaceChildren();
 function add(label,fun,section='actions'){
  const b=document.createElement('button');b.textContent=label;b.type='button';b.className='choice';b.onclick=fun;$(section).append(b);
 }
 if(state.back.length)add('前の結果',()=>{if(active)return;state.current=state.back.pop();tell('');repaint()});
 if(r.retrievedPairs?.length>r.pairs.length){
  add(r.showRetrieved?'AIの確認結果に戻る':'このページの全'+r.retrievedPairs.length+'組を見る',()=>{
   if(active)return;
   r.showRetrieved=!r.showRetrieved;
   repaint();
  });
 }
 if(r.unreviewed?.length)add('未確認の質疑だけを判定',()=>reviewCurrentPage(state,r));
 else if(r.stored&&r.pairs.length&&!r.judgments)add('このページの関連性を確認',()=>reviewCurrentPage(state,r));
 if(r.nextOffset)add('取得済みの次の質疑を見る',()=>{
  if(active)return;
  const {q,route,terms,info,frontier,seenMeetings,seenAnswers}=r;
  showResult(state,{...candidatePage(r.pool,r.nextOffset),q,route,terms,info,frontier,seenMeetings,seenAnswers,stored:true,
   notice:'取得済みの続きです。関連性は未確認です。'});
 });
 if(r.frontier.length)add('次の会議を調べる',()=>run(state,r.frontier[0],{continuation:r}));
 for(const route of state.routes)if(route!==r.route)add('「'+route+'」で探す',()=>run(state,{route,start:1}), 'route-actions');
 $('revise').hidden=false;$('exact').value=r.route;
}
function startOperation(){
 if(active)return null;
 const op=active={stopped:false};
 $('go').disabled=true;
 $('cancel').hidden=false;
 return op;
}
function endOperation(){
 $('go').disabled=false;
 $('cancel').hidden=true;
 active=null;
}
async function reviewCurrentPage(state,page){
 if(state.current!==page)return;
 const op=startOperation();
 if(!op)return;
 try{
  const result=await reviewShortlist(page,state,op);
  if(op.stopped)tell('関連性の確認を中止しました。');
  else showResult(state,result,{replace:true});
 }finally{endOperation()}
}
async function run(state,source,{automatic=false,continuation=null,retryOf=null}={}){
 const op=startOperation();
 if(!op)return;
 $('retry').hidden=true;
 const chunks=[],pages=[],failed=[],sidelined=[];
 const prior=retryOf??continuation;
 const seenMeetings=new Set(prior?.seenMeetings??[]);
 const earlierAnswers=new Set(prior?.seenAnswers??[]);
 let previewed=false;
 const resultPage=()=>{
  const nextSources=pages.filter(page=>page.next).map(page=>({...page.source,start:page.next}));
  const frontier=[...(retryOf?.frontier??continuation?.frontier.slice(1)??[]),...sidelined];
  for(const next of nextSources){
   if(!frontier.some(pending=>sameSource(pending,next)&&pending.start===next.start))frontier.push(next);
  }
  const results=candidatePage(rankPool(chunks).filter(({row})=>!earlierAnswers.has(row.a)));
  return {...results,q:state.q,route:pages[0].source.route,
   terms:[...new Set([...state.terms,...pages.flatMap(p=>p.source.route.split(' '))])],
   frontier,failedSources:failed.map(({source})=>source),seenMeetings:[...seenMeetings],
   seenAnswers:[...earlierAnswers,...results.pool.map(({row})=>row.a)],info:pages.map(p=>p.info).join('\n')};
 };
 const collect=async(selected,semantic,preview)=>{
  let data;
  try{data=await getBatch(selected,op);}catch(error){
   if(op.stopped||!automatic)throw error;
   failed.push({source:selected,error});
   return null;
  }
  if(op.stopped)throw Error('中止しました。');
  const meetings=data.meetingRecord||[],total=Number(data.numberOfRecords);
  // Pair each wording independently, including new exchanges in a known meeting.
  const terms=[...new Set([...selected.route.split(' '),...state.terms])];
  const chunk=extract(data,selected.route,terms,semantic,semantic?alternateEvidence(state,selected.route):[]);
  chunks.push(chunk);
  for(const m of meetings)seenMeetings.add(m.issueID);
  const next=Number(data.nextRecordPosition)||selected.start+meetings.length;
  const info='「'+sourceLabel(selected)+'」に該当する会議　'+nfmt(total)+'件'+
   (meetings.length?'　｜　'+nfmt(selected.start)+'〜'+nfmt(selected.start+meetings.length-1)+'件目を確認':'');
  pages.push({source:selected,meetings,next:meetings.length&&next>selected.start&&next<=total?next:0,info});
  if(!retryOf&&!previewed&&chunk.out.length&&preview){
   paintResult({...resultPage(),notice:'取得できた質疑を表示しています。関連性は確認中です。'});
   $('actions').replaceChildren();
   $('route-actions').replaceChildren();
   $('revise').hidden=true;
   previewed=true;
  }
  return data;
 };
 let planning;
 try{
  const early=automatic&&!state.aiRoutes?earlySource(state.q,state.routes[0]):null;
  let earlyData;
  if(automatic){
   if(!state.aiRoutes)planning=chooseSearchRoutes(state,op);
   if(early)earlyData=await collect(early,true,true);
   if(planning)await planning;
   if(op.stopped)throw Error('中止しました。');
   $('plan-note').textContent=state.notice;
  }
  const planned=Boolean(automatic&&state.aiRoutes?.length);
  if(earlyData){
   chunks[0]=extract(earlyData,early.route,[...new Set([...early.route.split(' '),...state.terms])],planned,
    planned?alternateEvidence(state,early.route):[]);
  }
  const attempts=planned?searchSources([...state.aiRoutes,state.originalRoute]).slice(0,3):
   automatic?searchSources(state.routes).slice(0,2):[source];
  const earlyMatches=early&&attempts.findIndex(attempt=>sameSource(early,attempt));
  const pending=early?attempts.filter(attempt=>!sameSource(early,attempt)):attempts;
  const limit=(planned?3:2)-Number(Boolean(early));
  sidelined.push(...pending.slice(limit));
  for(const [i,attempt] of pending.slice(0,limit).entries()){
   if(!planned&&chunks.some(chunk=>chunk.out.length))break;
   const canDiversify=i+Number(Boolean(early))===2&&(!early||earlyMatches===0||earlyMatches===1);
   source=canDiversify?chooseThirdSource(state,attempt,pages):attempt;
   if(early&&sameSource(source,early))source=attempt;
   if(source!==attempt)sidelined.push(attempt);
   await collect(source,Boolean(planned||prior&&state.aiRoutes),Boolean(state.aiRoutes));
  }
  if(!pages.length)throw failed[0]?.error??Error('会議録を取得できませんでした。');
  const page=resultPage();
  if(retryOf){
   showResult(state,mergeRetriedPage(retryOf,page),{replace:true});
   return;
  }
  const result=state.aiRoutes?await reviewShortlist(page,state,op):{...page,notice:state.notice};
  if(op.stopped)throw Error('中止しました。');
  showResult(state,result);
 }catch(e){
  if(planning&&op.stopped)await planning;
  if(!retryOf&&pages.length&&(!op.stopped||previewed)){
   showResult(state,{...resultPage(),notice:'途中までに取得した候補です。関連性は未確認です。'});
  }
  tell(op.stopped?'検索を中止しました。':e.name==='AbortError'?'応答に時間がかかっています。少し待って再検索してください。':e instanceof TypeError||e instanceof SyntaxError?'国会図書館に接続できませんでした。通信環境を確認して再検索してください。':e.message);
  $('retry').hidden=op.stopped&&!retryOf;
  $('retry').onclick=()=>run(state,source,{automatic,continuation,retryOf});
 }finally{endOperation()}
}
$('cancel').onclick=()=>{if(active){active.stopped=true;active.ctl?.abort();active.planController?.abort()}};
$('search').onsubmit=e=>{
 e.preventDefault();if(active||$('live-panel').hidden)return;
 const q=tidy($('question').value);
 if(!q||!/[0-9\p{L}]/u.test(q)){tell('検索したい質問や語句を入力してください。');return}
 const {terms,routes}=planSearch(q);
 session=null;book={};
 $('plan-note').textContent='';$('live-results').hidden=true;$('stats').textContent='';$('matched-terms').hidden=true;
 $('actions').replaceChildren();$('route-actions').replaceChildren();$('content').replaceChildren();$('revise').hidden=true;
 $('search-details').open=false;
 return run({q,terms,routes,back:[]},{route:routes[0],start:1},{automatic:true});
};
$('revise').onsubmit=e=>{
 e.preventDefault();const route=normalize($('exact').value);
 if(route&&session&&!active)return run(session,{route,start:1});
};
$('go').disabled=false;


// Changing modes does not send the question. Both forms keep their own output.
function setMode(analysis){
 $('show-search').setAttribute('aria-pressed',String(!analysis));
 $('show-analysis').setAttribute('aria-pressed',String(analysis));
 $('heading').textContent=analysis?'担当省庁の候補を調べる':'質問と答弁を探す';
 $('guidance').textContent=analysis?'対象や求める措置を含め、12文字以上で入力してください。':'調べたいことを、そのまま文章で入力してください。';
 $('analysis-panel').hidden=!analysis;
 $('live-panel').hidden=analysis;
 $('go').hidden=analysis;
 $('submit').hidden=!analysis;
 $('question').setAttribute('form',analysis?'form':'search');
}
$('show-search').onclick=()=>setMode(false);
$('show-analysis').onclick=()=>setMode(true);
$('form').addEventListener('submit',()=>{
 const q=$('question').value.trim();
 $('analysis-label').textContent=q.length>=12?'判定する質問　'+q:'';
 if(q.length<12)$('results').hidden=true;
});
})();
