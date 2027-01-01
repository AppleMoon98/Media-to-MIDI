/*
 * score.js: 검은사막 악보(v9) 파일을 만들고, 읽고, 고친다. 화면과 무관한 순수 함수만 둔다. 화면(scoreui.js)과 Node가 함께 쓴다.
 *
 *   BDO.parseMidi(bytes)            MIDI를 읽는다. 손상된 파일도 읽을 수 있는 데까지
 *   BDO.convert(midi, 옵션)          게임 악기, 옥타브, 음량을 정해 악보로 바꾼다
 *   BDO.build(score) -> bytes       악보 파일로 쓰고, 다시 풀어서 한 음씩 견줘 본다
 *   BDO.editInfo(bytes, 바꿀 것)     음표는 그대로 두고 작성자와 수정 가능 표시만 바꾼다
 *   BOOST.open(bytes), BOOST.run    음표의 세기와 악기 음량만 바꾼다
 *
 * 펄어비스와 무관한 비공식 도구다. 악보 파일의 형식은 BDO Music Composer(https://github.com/CocoaMist/BDO_Music_Composer,
 * Copyright (c) 2026 CocoaMist, MIT License)를 참고했다. 라이선스 전문은 LICENSES.md에 있다.
 */
const BDO = (() => {
'use strict';

/* ───────── 악기표 : id, 이름, 최저음, 최고음, 주법, 구분 ───────── */
const SYN = [0,1,2,3,4,5,6,7,8,17,18,19,20,21], EG = [0,6,13,14,25];
const INST = [
  [17,'플로케스트라 피아노',12,107,[0,11],'건반'],
  [16,'플로케스트라 하프',12,90,[0,9,10,16],'현'],
  [18,'플로케스트라 바이올린',43,88,[0,1,2,3,4,5,6,7,8],'현'],
  [10,'플로케스트라 어쿠스틱 기타',36,88,[0,3,12,13,14,15],'현'],
  [15,'플로케스트라 콘트라베이스',28,64,[0,3,12,13,14,23],'저음'],
  [11,'플로케스트라 플룻',48,88,[0,1,2,3,4,15],'관'],
  [39,'플로케스트라 클라리넷',24,95,[0,4,7,8,15,26,27,28],'관'],
  [40,'플로케스트라 호른',24,95,[0,3,4,12,26,27,28],'관'],
  [19,'플로케스트라 팬드럼',45,88,[],'현'],
  [13,'플로케스트라 드럼 세트',48,64,[],'타악'],
  [14,'마르니베이스',28,64,[0,3,12,13,14,16,22,23,24],'저음'],
  [36,'일렉기타 은빛물결',24,95,EG,'현'],
  [37,'일렉기타 하이웨이',24,95,EG,'현'],
  [38,'일렉기타 헥세글램',24,95,EG,'현'],
  [20,'마르니언 물결행성',12,100,SYN,'건반'],
  [24,'마르니언 환상트리',12,100,SYN,'건반'],
  [28,'마르니언 비밀노트',12,100,SYN,'건반'],
  [32,'마르니언 샌드위치',12,100,SYN,'건반'],
  [7,'초보자용 피아노',12,107,[],'건반'],
  [6,'초보자용 하프',36,95,[],'현'],
  [8,'초보자용 바이올린',36,83,[],'현'],
  [0,'초보자용 기타',12,119,[0],'현'],
  [1,'초보자용 플룻',12,107,[0],'관'],
  [2,'초보자용 리코더',36,83,[],'관'],
  [4,'초보자용 핸드드럼',60,79,[],'타악'],
  [5,'초보자용 심벌즈',60,71,[],'타악'],
].map(([id,name,lo,hi,arts,fam]) => ({id,name,lo,hi,arts,fam,drum:fam==='타악'}));
const BY_ID = new Map(INST.map(i => [i.id, i]));
const inst = id => BY_ID.get(id);

const ARTS = ['지속음','Tab','Cut','슬라이드 업','짧게','피치카토','트레몰로','단트릴','장트릴','메이저 코드','마이너 코드',
  '페달','슬라이드 다운','뮤트','하모닉스','셋잇단','글리산도','비브라토','마르카토','필터 지속','필터 브라스','필터 플럭',
  '슬랩','글리스 업','X-노트','FX','여린 지속','중간 지속','센 지속'];

const GM_NAMES = ['피아노','밝은 피아노','전자 그랜드','홍키통크','일렉 피아노 1','일렉 피아노 2','하프시코드','클라비넷','첼레스타','글로켄슈필','뮤직박스','비브라폰','마림바','실로폰','튜블러벨','덜시머','드로바 오르간','퍼커시브 오르간','락 오르간','교회 오르간','리드 오르간','아코디언','하모니카','반도네온','나일론 기타','스틸 기타','재즈 기타','클린 기타','뮤트 기타','오버드라이브 기타','디스토션 기타','기타 하모닉스','어쿠스틱 베이스','핑거 베이스','피크 베이스','프렛리스 베이스','슬랩 베이스 1','슬랩 베이스 2','신스 베이스 1','신스 베이스 2','바이올린','비올라','첼로','콘트라베이스','트레몰로 현','피치카토 현','하프','팀파니','현악 합주 1','현악 합주 2','신스 현 1','신스 현 2','합창 아','목소리 우','신스 보이스','오케스트라 히트','트럼펫','트롬본','튜바','뮤트 트럼펫','호른','브라스','신스 브라스 1','신스 브라스 2','소프라노 색소폰','알토 색소폰','테너 색소폰','바리톤 색소폰','오보에','잉글리시 호른','바순','클라리넷','피콜로','플룻','리코더','팬플룻','병 불기','샤쿠하치','휘파람','오카리나','스퀘어 리드','톱니 리드','칼리오페','치프','차랑','보이스 리드','5도 리드','베이스 리드','뉴에이지 패드','웜 패드','폴리신스','합창 패드','보우드 패드','메탈릭 패드','헤일로 패드','스윕 패드','FX 비','FX 사운드트랙','FX 크리스탈','FX 대기','FX 밝음','FX 고블린','FX 메아리','FX SF','시타르','밴조','샤미센','고토','칼림바','백파이프','피들','샤나이','방울','아고고','스틸드럼','우드블록','태고','멜로딕 탐','신스 드럼','리버스 심벌','기타 프렛음','숨소리','파도','새소리','전화벨','헬리콥터','박수','총소리'];

/* GM 프로그램 → [게임 악기, 주법]. null이면 효과음이라 기본 제외 */
function gmToGame(p) {
  if (p <= 7) return [17,0];
  if (p <= 10 || p === 15) return [16,0];
  if (p <= 14) return [19,99];
  if (p <= 20) return [20,0];
  if (p <= 23) return [39,0];
  if (p <= 25) return [10,0];
  if (p === 28) return [36,13];
  if (p === 31) return [36,14];
  if (p <= 27) return [36,0];
  if (p === 29) return [37,0];
  if (p === 30) return [38,0];
  if (p === 32 || p === 43 || p === 47) return [15,0];
  if (p === 36 || p === 37) return [14,22];
  if (p <= 39) return [14,0];
  if (p === 44) return [18,6];
  if (p === 45) return [18,5];
  if (p === 46) return [16,0];
  if (p <= 54) return [18,0];
  if (p <= 63) return [40,0];
  if (p <= 71) return [39,0];
  if (p <= 79) return [11,0];
  if (p === 80) return [28,0];
  if (p <= 87) return [32,0];
  if (p <= 95) return [24,0];
  if (p <= 103) return [20,0];
  if (p <= 107) return [10,0];
  if (p === 108) return [19,99];
  if (p === 109 || p === 111) return [39,0];
  if (p === 110) return [18,0];
  if (p <= 118) return [19,99];
  return null;
}
const TO_BEGINNER = {17:7,16:6,18:8,10:0,15:0,11:1,39:1,40:2,19:6,13:4,14:0,36:0,37:0,38:0,20:7,24:7,28:7,32:7};

/* GM 드럼 건반 → 드럼 세트 건반 (48~64) */
const DRUM = {27:63,28:51,29:64,30:64,31:49,32:49,33:49,34:62,35:48,36:48,37:49,38:50,39:51,40:50,41:53,42:54,43:55,44:56,45:57,46:58,47:59,48:59,49:61,50:60,
  51:62,52:61,53:62,54:54,55:61,56:51,57:61,58:51,59:62,60:60,61:59,62:60,63:59,64:57,65:60,66:57,67:51,68:51,69:54,70:54,73:51,75:49,76:49,77:49};
const KIT_KIND = k => k===48?'kick':k<=52||k>=63?'snare':k===54||k===56||k===58?'hat':k===61?'crash':k===62?'ride':'tom';
function drumNote(gm, id) {
  const k = DRUM[gm]; if (k === undefined) return null;
  if (id === 13) return k;
  const t = KIT_KIND(k);
  if (id === 4) return {kick:77,snare:60,hat:73,crash:79,ride:74,tom:k<=55?72:65}[t];
  if (id === 5) return {crash:60,ride:65,hat:71}[t] ?? null;
  return null;
}

/* ───────── ICE 암호 (level 0) ───────── */
const ICE = (() => {
  const key = [81,243,15,17,4,36,106,0];
  const SM = [[333,313,505,369],[379,375,319,391],[361,445,451,397],[397,425,395,505]];
  const SX = [[131,133,155,205],[204,167,173,65],[75,46,212,51],[234,203,46,4]];
  const PB = [0,7,10,13,19,21,24,30,3,5,8,14,16,23,26,29,2,4,9,15,17,22,27,28,1,6,11,12,18,20,25,31];
  const mul = (a,b,m) => { let r=0; while(b){ if(b&1) r^=a; a<<=1; b>>=1; if(a&256) a^=m; } return r; };
  const pow7 = (v,m) => { if(!v) return 0; const s=mul(v,v,m), c=mul(v,s,m); return mul(v,mul(c,c,m),m); };
  const perm = v => { let o=0; for(let i=0;i<32;i++) if((v>>>i)&1) o|=1<<PB[i]; return o>>>0; };
  const S = [24,16,8,0].map((sh,b) => Uint32Array.from({length:1024},(_, i) => {
    const col=(i>>1)&255, row=(i&1)|((i>>8)&2); return perm((pow7(col^SX[b][row],SM[b][row])<<sh)>>>0); }));
  const w=[0,0,0,0]; for(let i=0;i<4;i++) w[3-i]=(key[i*2]<<8)|key[i*2+1];
  const KS=[0,1,2,3,2,1,3,0].map(rot => { const r=[0,0,0];
    for(let j=0;j<15;j++) for(let k=0;k<4;k++){ const t=(rot+k)&3, bit=w[t]&1; r[j%3]=(r[j%3]<<1)|bit; w[t]=(w[t]>>1)|((bit^1)<<15); } return r; });
  const f=(p,k)=>{ const l=((p>>>16)&1023)|(((p>>>14)|(p<<18))&0xFFC00), r=(p&1023)|((p<<2)&0xFFC00);
    const m=k[2]&(l^r), R=m^r^k[1], L=m^l^k[0]; return S[0][L>>>10]|S[1][L&1023]|S[2][R>>>10]|S[3][R&1023]; };
  function run(src,dec){
    if(src.length%8) throw new Error('암호 블록 길이가 맞지 않습니다');
    const out=new Uint8Array(src.length), a=new DataView(src.buffer,src.byteOffset,src.length), b=new DataView(out.buffer);
    for(let o=0;o<src.length;o+=8){ let l=a.getUint32(o), r=a.getUint32(o+4);
      if(dec) for(let i=7;i>0;i-=2){ l^=f(r,KS[i]); r^=f(l,KS[i-1]); }
      else for(let i=0;i<8;i+=2){ l^=f(r,KS[i]); r^=f(l,KS[i+1]); }
      b.setUint32(o,r>>>0); b.setUint32(o+4,l>>>0); }
    return out; }
  return {encrypt:d=>run(d,false), decrypt:d=>run(d,true)};
})();

/* ───────── 악보 파일 읽기/쓰기 ───────── */
const HEAD = 336, CHUNK = 730;
function encodeScore(s) {
  let size = HEAD+3+1;
  const groups = s.groups.map(g => { const ch=[]; for(let i=0;i<g.notes.length;i+=CHUNK) ch.push(g.notes.slice(i,i+CHUNK)); ch.push([]);
    size += 2 + ch.length*14 + g.notes.length*20; return {...g,ch}; });
  size = Math.ceil(size/8)*8;
  const u = new Uint8Array(size), v = new DataView(u.buffer); let o = 0;
  u.set(s.ownerBytes||new Uint8Array(8),0); o=8;
  for (const n of [s.author,s.author2||s.author]) { for(let i=0;i<Math.min(30,n.length);i++) v.setUint16(o+i*2,n.charCodeAt(i),true); o+=62; }
  v.setUint16(o,s.bpm,true); v.setUint16(o+2,s.beat,true); o+=4;
  const tag=groups.map(g=>g.id).join(','); if(tag.length>199) throw new Error('악기 수가 너무 많습니다');
  for(let i=0;i<tag.length;i++) u[o+i]=tag.charCodeAt(i);
  o=HEAD+1; v.setUint16(o,groups.length,true); o+=2;
  for (const g of groups) { v.setUint16(o,g.ch.length,true); o+=2;
    for (const c of g.ch) { v.setUint16(o,12+c.length*20,true); u[o+2]=g.id; u[o+3]=g.volume; v.setUint16(o+12,c.length,true); o+=14;
      for (const n of c) { u[o]=n.p; u[o+1]=n.a; u[o+2]=n.v; u[o+3]=n.v; v.setFloat64(o+4,n.s,true); v.setFloat64(o+12,n.d,true); o+=20; } } }
  u[o]=1; // 편집 가능 표시
  const out=new Uint8Array(size+4); out[0]=9; out.set(ICE.encrypt(u),4); return out;
}
function decodeHeader(u){ // 작성자 정보만 (노트는 읽지 않는다)
  if(u.length<4+HEAD+8 || (u.length-4)%8) throw new Error('검은사막 악보 파일이 아닙니다');
  const ver=new DataView(u.buffer,u.byteOffset).getUint32(0,true);
  if(ver!==9) throw new Error(ver<20?`지원하지 않는 악보 버전입니다 (${ver})`:'검은사막 악보 파일이 아닙니다');
  const p=ICE.decrypt(u.slice(4,4+HEAD+8)), v=new DataView(p.buffer);
  const name=o=>{ let s=''; for(let i=0;i<31;i++){ const c=v.getUint16(o+i*2,true); if(!c) break; s+=String.fromCharCode(c); } return s; };
  return {ownerBytes:p.slice(0,8),author:name(8),author2:name(70),bpm:v.getUint16(132,true),beat:v.getUint16(134,true)};
}
const isBlank=h=>h.ownerBytes.every(x=>!x)&&h.author==='MIDI'&&h.author2==='MIDI';
/* 작성자 등록 없이 이 변환기로 만든 악보만 고친다. 다른 사람 이름이 든 악보는 건드리지 않는다 */
function fillAuthor(u,me){
  if(!isBlank(decodeHeader(u))) throw new Error('작성자가 이미 들어 있는 악보라 바꾸지 않았습니다');
  decodeScore(u); const p=ICE.decrypt(u.slice(4,140)), v=new DataView(p.buffer); p.fill(0,0,132); if(me.ownerBytes) p.set(me.ownerBytes,0);
  [[8,me.author],[70,me.author2||me.author]].forEach(([o,n])=>{ for(let i=0;i<Math.min(30,n.length);i++) v.setUint16(o+i*2,n.charCodeAt(i),true); });
  const out=u.slice(); out.set(ICE.encrypt(p),4); return out; }
function decodeScore(u){
  const h=decodeHeader(u), p=ICE.decrypt(u.slice(4)), v=new DataView(p.buffer); let o=HEAD+1;
  const n=v.getUint16(o,true); o+=2; const groups=[];
  for(let g=0;g<n;g++){ const c=v.getUint16(o,true); o+=2; const G={id:0,volume:0,notes:[],chunks:[]};
    for(let k=0;k<c;k++){ const size=v.getUint16(o,true), cnt=v.getUint16(o+12,true), end=o+2+size;
      if(size<12+cnt*20||end>p.length) throw new Error('악보 구조가 손상되었습니다');
      G.id=p[o+2]; G.volume=p[o+3]; G.chunks.push(cnt); o+=14;
      for(let i=0;i<cnt;i++,o+=20) G.notes.push({p:p[o],a:p[o+1],v:p[o+2],v2:p[o+3],s:v.getFloat64(o+4,true),d:v.getFloat64(o+12,true)});
      o=end; } groups.push(G); }
  return {...h,groups,tail:p.slice(o)};
}

/* ───────── 악보 정보만 고치기 : 음표는 그대로 두고, 고친 칸이 든 8바이트 묶음만 다시 암호화한다 ───────── */
const sameBytes=(a,b)=>!!a&&!!b&&a.length===b.length&&[...a].every((x,i)=>x===b[i]);
function scoreInfo(u){ const s=decodeScore(u); if(!s.tail.length) throw new Error('악보 구조가 손상되었습니다');
  return {author:s.author,author2:s.author2,ownerBytes:s.ownerBytes,bpm:s.bpm,beat:s.beat,editable:s.tail[0]===1,flagAt:u.length-4-s.tail.length,
    parts:s.groups.filter(g=>g.notes.length).map(g=>({id:g.id,count:g.notes.length})),length:s.groups.reduce((a,g)=>g.notes.reduce((b,n)=>Math.max(b,n.s+n.d),a),0)}; }
const ownerOf=(i,mine)=>i.ownerBytes.every(x=>!x)?'none':sameBytes(i.ownerBytes,mine)?'me':'other';
/* want = {author,author2,editable,ownerBytes} 가운데 바꿀 것만. mine = 등록한 내 계정 번호. 다른 사람 계정의 악보는 고치지 않는다 */
function editInfo(u,want,mine){
  const i=scoreInfo(u), set={}; for(const k of ['author','author2','editable']) if(want[k]!==undefined&&want[k]!==i[k]) set[k]=want[k];
  if(want.ownerBytes&&!sameBytes(want.ownerBytes,i.ownerBytes)) set.ownerBytes=want.ownerBytes;
  const out=u.slice(); if(!Object.keys(set).length) return out;
  if(ownerOf(i,mine)==='other') throw new Error('다른 사람 계정으로 만든 악보라 곡 이름만 바꿀 수 있습니다');
  const p=ICE.decrypt(u.slice(4,140)), v=new DataView(p.buffer); if(set.ownerBytes) p.set(set.ownerBytes,0);
  for(const [k,o,what] of [['author',8,'작곡자'],['author2',70,'편곡자']]) if(k in set){ const n=set[k]; if(!n) throw new Error(`${what} 이름이 비어 있습니다`); if(n.length>30) throw new Error(`${what} 이름은 30자까지입니다`);
    p.fill(0,o,o+62); for(let j=0;j<n.length;j++) v.setUint16(o+j*2,n.charCodeAt(j),true); }
  out.set(ICE.encrypt(p),4);
  if('editable' in set){ const a=i.flagAt&~7, b=ICE.decrypt(out.slice(4+a,12+a)); b[i.flagAt-a]=set.editable?1:0; out.set(ICE.encrypt(b),4+a); }
  // 저장하기 전 자가검사 : 고친 칸 말고는 한 바이트도 달라지면 안 된다
  const x=ICE.decrypt(u.slice(4)), y=ICE.decrypt(out.slice(4)), j=scoreInfo(out), ok=k=>j[k]===(k in set?set[k]:i[k]);
  if(u.length!==out.length||x.some((b,k)=>b!==y[k]&&k>=132&&k!==i.flagAt)||!ok('author')||!ok('author2')||!ok('editable')||!sameBytes(j.ownerBytes,set.ownerBytes||i.ownerBytes)) throw new Error('자가검사에 실패해 저장하지 않았습니다');
  return out; }

/* ───────── MIDI 읽기 : 손상 파일도 읽을 수 있는 데까지 ───────── */
function textOf(b){ try{ return new TextDecoder('utf-8',{fatal:true}).decode(b); }catch{} for(const e of ['euc-kr','shift_jis']) try{ return new TextDecoder(e,{fatal:true}).decode(b); }catch{} return ''; }
function parseMidi(u) {
  const warn=[]; const id=o=>String.fromCharCode(u[o],u[o+1],u[o+2],u[o+3]);
  const u32=o=>((u[o]<<24)|(u[o+1]<<16)|(u[o+2]<<8)|u[o+3])>>>0, u16=o=>(u[o]<<8)|u[o+1];
  let o=-1; for(let i=0;i+14<=u.length&&i<4096;i++) if(id(i)==='MThd'){ o=i; break; }
  if(o<0) throw new Error('MIDI 파일이 아닙니다');
  const hl=u32(o+4), fmt=u16(o+8); let div=u16(o+12), smpte=false; o+=8+hl;
  if(div&0x8000){ smpte=true; div=(256-(div>>8))*(div&255)/2; }
  if(!div) { div=480; warn.push('박자 단위가 비어 있어 480으로 가정했습니다'); }
  const ev=[]; let ti=0, base=0; const names=[];
  while(o+8<=u.length){
    const tag=id(o); let len=u32(o+4); o+=8;
    if(tag!=='MTrk'){ o+=len; continue; }
    let end=o+len; if(end>u.length){ end=u.length; warn.push('파일 끝이 잘려 있어 읽을 수 있는 부분만 사용했습니다'); }
    let t=fmt===2?base:0, run=0, p=o, idx=0;
    const vlq=()=>{ let r=0; for(let i=0;i<4;i++){ if(p>=end) throw 0; const b=u[p++]; r=r*128+(b&127); if(!(b&128)) break; } return r; };
    try { while(p<end){
      t+=vlq(); if(p>=end) break; let st=u[p];
      if(st&128) p++; else { if(!run) throw 1; st=run; }
      if(st===255){ const ty=u[p++], n=vlq(), d=u.subarray(p,Math.min(p+n,end)); p+=n; run=0;
        if(ty===0x2F) break;
        if(ty===0x51&&n>=3){ const us=(d[0]<<16)|(d[1]<<8)|d[2]; if(us&&!smpte) ev.push({t,ti,idx:idx++,k:'tempo',us}); }
        else if(ty===0x58&&n>=2) ev.push({t,ti,idx:idx++,k:'sig',n:d[0],d:2**d[1]});
        else if(ty===3&&!names[ti]) names[ti]=textOf(d).replace(/[\u0000-\u001f]/g,'').trim();
      } else if(st===240||st===247){ const n=vlq(); p+=n; run=0; }
      else if(st>240){ run=0; }
      else { run=st; const c=st&15, h=st>>4, a=u[p++]; const b=(h===12||h===13)?0:u[p++]; if(p>end) break;
        if((a|b)&128) throw 1;
        if(h===9&&b) ev.push({t,ti,idx:idx++,k:'on',c,n:a,v:b});
        else if(h===8||h===9) ev.push({t,ti,idx:idx++,k:'off',c,n:a});
        else if(h===11) ev.push({t,ti,idx:idx++,k:'cc',c,n:a,v:b});
        else if(h===12) ev.push({t,ti,idx:idx++,k:'pc',c,v:a});
        else if(h===14) ev.push({t,ti,idx:idx++,k:'bend',c,v:((b<<7)|a)-8192}); }
    } } catch(e){ if(typeof e!=='number') throw e; warn.push(`트랙 ${ti+1}의 일부가 손상되어 그 앞까지만 읽었습니다`); }
    if(fmt===2) base=t; ti++; o=end;
  }
  ev.sort((a,b)=>a.t-b.t||a.ti-b.ti||a.idx-b.idx);
  return analyse(ev,div,names,warn,fmt);
}

function analyse(ev,ppq,names,warn,fmt){
  const tempos=[{t:0,us:500000}], sigs=[]; const cs=Array.from({length:16},()=>({pc:0,ped:false,held:[]}));
  const hist=Array.from({length:16},()=>({7:[[0,100]],11:[[0,127]]}));
  const open=new Map(), parts=new Map(); let bends=0, maxT=0, pedal=false;
  const bump=[]; // 채널 전체 소리 끄기
  for(const e of ev){ maxT=Math.max(maxT,e.t);
    if(e.k==='tempo'){ const l=tempos[tempos.length-1]; if(l.t===e.t) l.us=e.us; else tempos.push({t:e.t,us:e.us}); continue; }
    if(e.k==='sig'){ sigs.push(e); continue; }
    const s=cs[e.c];
    if(e.k==='pc') s.pc=e.v;
    else if(e.k==='bend'){ if(Math.abs(e.v)>2000) bends++; }
    else if(e.k==='cc'){
      if(e.n===7||e.n===11) hist[e.c][e.n].push([e.t,e.v]);
      else if(e.n===64){ const on=e.v>=64; if(on) pedal=true; if(s.ped&&!on){ for(const n of s.held) n.pe=e.t; s.held=[]; } s.ped=on; }
      else if(e.n===120||e.n===123){ for(const [k,q] of open) if((k>>7&15)===e.c){ for(const n of q){ n.e=e.t; n.pe=e.t; } open.delete(k); }
        for(const n of s.held) n.pe=e.t; s.held=[]; }
    } else {
      const key=e.ti*2048+e.c*128+e.n;
      if(e.k==='on'){
        const dr=e.c===9, pk=`${e.ti}/${e.c}/${dr?'d':s.pc}`; let P=parts.get(pk);
        if(!P) parts.set(pk,P={track:e.ti,ch:e.c,prog:dr?-1:s.pc,drum:dr,name:names[e.ti]||'',notes:[]});
        const n={n:e.n,v:e.v,s:e.t,e:-1,pe:-1,c:e.c}; P.notes.push(n);
        const q=open.get(key); if(q) q.push(n); else open.set(key,[n]);
      } else { const q=open.get(key); if(!q||!q.length) continue; const n=q.shift(); if(!q.length) open.delete(key); n.e=e.t; if(s.ped) s.held.push(n); else n.pe=e.t; }
    } }
  let hung=0; for(const q of open.values()) for(const n of q){ n.e=Math.min(maxT,n.s+ppq*4); n.pe=n.e; hung++; }
  for(const s of cs) for(const n of s.held) n.pe=maxT;
  if(hung) warn.push(`끝나지 않은 음 ${hung}개는 최대 4박까지만 울리게 했습니다`);
  if(bends) warn.push('피치벤드(음 휘기)는 게임 악보에 없어 반영되지 않습니다');
  const list=[...parts.values()];
  if(!list.length) throw new Error('음표가 없는 MIDI입니다');
  // 음량·표현 값을 세기로 : 음이 울리는 동안의 최댓값
  const peak=(h,a,b)=>{ let cur=h[0][1], m=-1; for(const [t,v] of h){ if(t<=a) cur=v; else if(t<b) m=Math.max(m,v); else break; } return Math.max(cur,m); };
  for(const P of list){ let mx=0,ex=0; for(const n of P.notes){ if(n.e<n.s) n.e=n.s; if(n.pe<n.e) n.pe=n.e; n.cv=peak(hist[n.c][7],n.s,n.e); n.ce=peak(hist[n.c][11],n.s,n.e); mx=Math.max(mx,n.cv); ex=Math.max(ex,n.ce); }
    P.cc7=mx; for(const n of P.notes) n.g=(mx?n.cv/mx:0)*(ex?n.ce/ex:0); P.lvl=mx*ex/12700;
    P.min=P.notes.reduce((a,n)=>Math.min(a,n.n),127); P.max=P.notes.reduce((a,n)=>Math.max(a,n.n),0); }
  // 템포
  const first=Math.min(...list.map(P=>P.notes.reduce((a,n)=>Math.min(a,n.s),Infinity))), last=list.reduce((a,P)=>P.notes.reduce((b,n)=>Math.max(b,n.e),a),0);
  const ms=[0]; for(let i=1;i<tempos.length;i++) ms[i]=ms[i-1]+(tempos[i].t-tempos[i-1].t)*tempos[i-1].us/1000/ppq;
  let lo=Infinity,hi=0,best=0,bpm=120; const dur=new Map();
  tempos.forEach((x,i)=>{ const a=Math.max(x.t,first), b=Math.min(i+1<tempos.length?tempos[i+1].t:Infinity,Math.max(last,first+1)); if(b<=a) return;
    const q=60e6/x.us; lo=Math.min(lo,q); hi=Math.max(hi,q); const k=q.toFixed(3), d=(dur.get(k)||0)+(b-a)*x.us; dur.set(k,d); if(d>best){ best=d; bpm=q; } });
  const constant=hi/lo<1.01;
  const toMs=t=>{ let a=0,b=tempos.length-1; while(a<b){ const m=(a+b+1)>>1; if(tempos[m].t<=t) a=m; else b=m-1; } return ms[a]+(t-tempos[a].t)*tempos[a].us/1000/ppq; };
  const sig=[...sigs].reverse().find(s=>s.t<=first)||sigs[0]||{n:4,d:4};
  const beat=sig.d===8&&sig.n%3===0?(sig.n===3?3:6):(sig.n%3===0&&sig.d!==8?3:4);
  if(sigs.some(s=>s.n!==sigs[0].n||s.d!==sigs[0].d)) warn.push('중간에 바뀌는 박자표는 게임에 없어 첫 박자표로 표시됩니다 (소리는 같습니다)');
  return {ppq,parts:list,warn:[...new Set(warn)],bpm,constant,lo,hi,toMs,first,last,sig,beat,pedal,fmt};
}

/* 게임 BPM(정수, 20~200)과 배수 : 240 BPM은 120으로 적고 음은 원래 속도 그대로 */
function gameBpm(b){ let k=1; while(b/k>200) k*=2; while(b/k<20) k/=2; return {bpm:Math.max(20,Math.min(200,Math.round(b/k))),k}; }

function bestShift(P,I){ // 음역 밖 음이 가장 적은 옥타브
  let best=0,score=Infinity; for(const s of [0,12,-12,24,-24,36,-36]){ let out=0; for(const n of P.notes){ const p=n.n+s; if(p<I.lo||p>I.hi) out++; }
    const c=out/P.notes.length+Math.abs(s)/12*0.08; if(c<score-1e-9){ score=c; best=s; } } return best; }

/* 처음 고른 악기와 음량. 음량은 가장 큰 파트가 100이고, MIDI에 파트마다 음량이 적혀 있으면 나머지는 그 비율대로 작다(적혀 있지 않으면 모두 100) */
function defaults(m,beginner){
  const ps=m.parts.map(P=>{ let id=13,art=99,on=true;
    if(!P.drum){ const g=gmToGame(P.prog); if(g) [id,art]=g; else { id=17; art=0; on=false; } }
    if(beginner) id=TO_BEGINNER[id]??id;
    const I=inst(id); if(!I.arts.includes(art)) art=I.arts.length?I.arts[0]:99;
    return {on,id,art,shift:0,auto:true,volume:100}; });
  const used=m.parts.filter((P,i)=>ps[i].on), top=Math.max(...(used.length?used:m.parts).map(P=>P.lvl))||1;
  ps.forEach((p,i)=>{ p.volume=Math.max(20,Math.min(100,Math.round(100*m.parts[i].lvl/top))); });
  return ps;
}
const usedIds=ps=>[...new Set(ps.filter(p=>p.on).map(p=>p.id))];

function limitFive(m,ps){ // 합주 인원 5명 이내 : 음이 적은 악기부터 같은 계열로 합친다
  ps=ps.map(p=>({...p})); let guard=60;
  while(usedIds(ps).length>5&&guard--){ const cnt=new Map(); ps.forEach((p,i)=>p.on&&cnt.set(p.id,(cnt.get(p.id)||0)+m.parts[i].notes.length));
    const ids=[...cnt].sort((a,b)=>a[1]-b[1]).map(x=>x[0]).filter(i=>!inst(i).drum); const from=ids[0], F=inst(from); let to=null,bs=-1;
    let ns=[]; ps.forEach((p,i)=>{ if(p.on&&p.id===from) ns=ns.concat(m.parts[i].notes); });
    for(const t of ids.slice(1)){ const T=inst(t); let s=ns.filter(n=>n.n>=T.lo&&n.n<=T.hi).length/ns.length + (T.fam===F.fam?0.6:0) + (T.fam==='건반'?0.3:0) - (T.fam==='저음'&&F.fam!=='저음'?0.8:0); if(s>bs){ bs=s; to=t; } }
    ps.forEach(p=>{ if(p.id===from){ p.id=to; const T=inst(to); p.art=T.arts.length?T.arts[0]:99; } }); }
  return ps; }

/* 변환. o = {name,author,ownerBytes,ps,solo,soloId,transpose,bpm,pedal,vel,grid,trim} */
function convert(m,o){
  const warn=[]; const src=m.bpm, G=gameBpm(o.bpm||src);
  // 템포가 일정하면 게임 박자선에 정확히 맞춘다. 변하면 원곡 시간을 그대로 쓴다.
  const speed=o.bpm? (o.bpm/src) : 1;
  const time=m.constant ? t=>t/m.ppq*60000/(G.bpm*G.k) : t=>m.toMs(t)/speed;
  const beatMs=60000/G.bpm, bar=beatMs*(o.beat===6?3:o.beat||4);
  const off=o.trim?Math.floor((time(m.first)+1e-6)/bar)*bar:0;
  const step=o.grid?beatMs*4/o.grid:0;
  const by=new Map(); let folded=0,lost=0,total=0; const perPart=[];
  m.parts.forEach((P,i)=>{ const s=o.ps[i]; perPart[i]={folded:0,lost:0,shift:0}; if(!s.on) return; if(o.solo&&P.drum) return;
    const id=o.solo?o.soloId:s.id, I=inst(id); const sh=I.drum||P.drum?0:(s.auto?bestShift({notes:P.notes.map(n=>({n:n.n+o.transpose}))},I):s.shift);
    perPart[i].shift=sh; const art=o.solo?(I.arts.length?I.arts[0]:99):s.art;
    let g=by.get(id); if(!g) by.set(id,g={id,src:[]}); const vol=s.volume; const arr=[];
    for(const n of P.notes){ total++; let p;
      if(I.drum){ p=drumNote(n.n,id); if(p===null){ lost++; perPart[i].lost++; continue; } }
      else { p=n.n+sh+(P.drum?0:o.transpose); if(p<I.lo||p>I.hi){ folded++; perPart[i].folded++; while(p<I.lo) p+=12; while(p>I.hi) p-=12; if(p<I.lo) p=I.lo; } }
      let a=time(n.s)-off, endT=n.e; if(o.pedal&&!P.drum&&n.pe>n.e) endT=Math.min(n.pe,n.e+m.ppq*4);
      let d=time(endT)-time(n.s); if(step) a=Math.round(a/step)*step;
      let v=n.v*n.g; if(v<=0){ lost++; perPart[i].lost++; continue; }
      if(o.vel==='even') v=60+v*55/127; else if(o.vel==='flat') v=100;
      arr.push({p,a:art,v,s:Math.max(0,a),d:I.drum?Math.min(d,200):d}); }
    g.src.push({vol,arr}); });
  const groups=[]; let dup=0;
  for(const g of [...by.values()].sort((a,b)=>a.id-b.id)){ const vol=g.src.reduce((a,x)=>x.arr.length?Math.max(a,x.vol):a,1); let ns=[];
    for(const x of g.src) for(const n of x.arr) ns.push({...n,v:Math.max(1,Math.min(127,Math.round(n.v*x.vol/vol)))});
    // 같은 건반이 겹치면 게임에서 소리가 끊기거나 겹치므로 정리
    const last=new Map(), out=[]; ns.sort((a,b)=>a.s-b.s||a.p-b.p||b.d-a.d);
    for(const n of ns){ n.d=Math.max(20,n.d); const q=last.get(n.p);
      if(q&&n.s-q.s<8){ q.v=Math.max(q.v,n.v); q.d=Math.max(q.d,n.d); dup++; continue; }
      if(q&&q.s+q.d>n.s) q.d=n.s-q.s-Math.min(1,(n.s-q.s)/4);
      last.set(n.p,n); out.push(n); }
    if(out.length) groups.push({id:g.id,volume:vol,notes:out}); }
  if(!groups.length) throw new Error('변환할 음이 없습니다. 파트를 하나 이상 켜 주세요');
  if(groups.length>5) warn.push(`악기가 ${groups.length}종입니다. 합주는 5명까지라 모두 연주할 수 없습니다`);
  for(const g of groups) if(g.notes.length>10000) warn.push(`${inst(g.id).name}: 음 ${g.notes.length.toLocaleString()}개로 작곡 창 한도 10,000개를 넘습니다`);
  const length=groups.reduce((a,g)=>g.notes.reduce((b,n)=>Math.max(b,n.s+n.d),a),0);
  const score={ownerBytes:o.ownerBytes,author:o.author||'MIDI',author2:o.author2||o.author||'MIDI',bpm:G.bpm,beat:o.beat||m.beat,groups};
  return {score,warn,perPart,stats:{folded,lost,dup,total,notes:groups.reduce((a,g)=>a+g.notes.length,0),length,bpm:G.bpm,k:G.k}};
}

/* 저장 직전 자가검사 : 다시 풀어서 한 음씩 비교 */
function build(score){
  for(const g of score.groups){ const I=inst(g.id); for(const n of g.notes) if(!(n.p>=I.lo&&n.p<=I.hi&&n.v>=1&&n.v<=127&&n.s>=0&&n.d>0&&isFinite(n.s+n.d))) throw new Error('잘못된 음이 있어 저장을 멈췄습니다'); }
  const f=encodeScore(score), b=decodeScore(f); let ok=b.bpm===score.bpm&&b.beat===score.beat&&b.groups.length===score.groups.length;
  score.groups.forEach((g,i)=>{ const h=b.groups[i]; ok=ok&&h.id===g.id&&h.volume===g.volume&&h.notes.length===g.notes.length&&g.notes.every((n,j)=>{ const q=h.notes[j]; return q.p===n.p&&q.a===n.a&&q.v===n.v&&q.s===n.s&&q.d===n.d; }); });
  if(!ok) throw new Error('자가검사에 실패해 저장하지 않았습니다'); return f; }

function safeName(s){ s=s.normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f]/g,' ').replace(/\s+/g,' ').trim().slice(0,60).replace(/[. ]+$/,''); if(!s||/^(con|prn|aux|nul|com\d|lpt\d|tempfile)$/i.test(s)) s='곡 '+(s||'이름 없음'); return s; }
return {INST,inst,ARTS,GM_NAMES,ICE,encodeScore,decodeScore,decodeHeader,isBlank,fillAuthor,scoreInfo,ownerOf,editInfo,sameBytes,parseMidi,defaults,limitFive,usedIds,convert,build,safeName,gameBpm};
})();

/* 악보 세기 올리기 : (고른 악기의) 세기와 (선택 시) 음량 바이트만 바꾸고 나머지는 그대로 둔다 */
const BOOST=(B=>{ 'use strict';
function open(u){ B.decodeHeader(u); let p,notes=[],vols=[]; try{ p=B.ICE.decrypt(u.slice(4)); const v=new DataView(p.buffer); let o=337; const G=v.getUint16(o,true); o+=2;
    for(let g=0;g<G;g++){ const c=v.getUint16(o,true); o+=2; for(let k=0;k<c;k++){ const size=v.getUint16(o,true),n=v.getUint16(o+12,true),end=o+2+size; if(size<12+n*20||end>p.length) throw 0;
        const id=p[o+2]; vols.push({at:o+3,id}); for(let i=0;i<n;i++) notes.push({at:o+14+i*20+2,id}); o=end; } } }catch{ throw new Error('악보 구조가 손상되어 읽을 수 없습니다'); }
  if(!notes.length) throw new Error('음이 없는 악보입니다'); return {u,p,notes,vols}; }
const ids=s=>[...new Set(s.notes.map(n=>n.id))];
/* o.only: 올릴 악기의 id 배열. 없으면 전체 악기. 고르지 않은 악기는 세기도 음량도 그대로 두고, 가장 센 음도 고른 악기에서만 찾는다 */
function run(s,o={}){ const {p,notes,vols}=s, mine=x=>!o.only||o.only.includes(x.id), own=notes.filter(mine), pool=(o.base==null?own:own.filter(n=>n.id===o.base)); if(own.length&&!pool.length) throw new Error('기준 악기에 음이 없습니다');
  const vs=pool.map(n=>Math.max(p[n.at],p[n.at+1])).sort((a,b)=>a-b), top=vs.length?vs[Math.max(0,Math.ceil(vs.length*(100-(o.skip||0))/100)-1)]:127, add=Math.max(0,127-top);
  const up=x=>o.all?127:Math.min(127,x+add), q=p.slice(), st=new Map(); let louder=false; for(const id of ids(s)) st.set(id,{id,on:mine({id}),n:0,max:0,sum:0,max2:0,sum2:0,cap:0,vol:0,vol2:0});
  for(const n of notes){ const r=st.get(n.id),a=p[n.at],b=p[n.at+1]; if(r.on){ q[n.at]=up(a); q[n.at+1]=up(b); } const moved=q[n.at]!==a||q[n.at+1]!==b; if(moved) louder=true; r.n++; r.max=Math.max(r.max,a,b); r.sum+=a; r.max2=Math.max(r.max2,q[n.at],q[n.at+1]); r.sum2+=q[n.at]; if(o.all?moved:r.on&&Math.max(a,b)+add>127) r.cap++; }
  for(const v of vols){ if(o.vol100&&mine(v)) q[v.at]=100; const r=st.get(v.id); if(r){ r.vol=p[v.at]; r.vol2=q[v.at]; } }
  let changed=false; const ok=new Set(own.flatMap(n=>[n.at,n.at+1]).concat(vols.filter(mine).map(v=>v.at))); q.forEach((x,i)=>{ if(x!==p[i]){ changed=true; if(!ok.has(i)) throw new Error('자가검사에 실패했습니다'); } });
  const file=()=>{ const f=s.u.slice(); f.set(B.ICE.encrypt(q),4); const c=B.ICE.decrypt(f.slice(4)); if(c.some((x,i)=>x!==q[i])) throw new Error('자가검사에 실패해 저장하지 않았습니다'); return f; };
  return {top,max:vs[vs.length-1],add,changed,louder,none:!own.length,all:!!o.all,rows:[...st.values()],file}; }
return {open,ids,run}; })(BDO);
if (typeof module !== 'undefined') module.exports = { BDO, BOOST };
