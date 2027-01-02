/*
 * score.js: 검은사막 악보(v9) 파일을 만들고, 읽고, 고친다. 화면과 무관한 순수 함수만 둔다. 화면(scoreui.js)과 Node가 함께 쓴다.
 *
 *   BDO.parseMidi(bytes)            MIDI를 읽는다. 손상된 파일도 읽을 수 있는 데까지
 *   BDO.convert(midi, 옵션)          게임 악기, 옥타브, 음량을 정해 악보로 바꾼다. 음 높이와 셈여림을 게임에서 나는 소리에 맞춘다(크기표 loudness.js)
 *   BDO.build(score) -> bytes       악보 파일로 쓰고, 다시 풀어서 한 음씩 견줘 본다
 *   BDO.editInfo(bytes, 바꿀 것)     음표는 그대로 두고 작성자와 수정 가능 표시만 바꾼다
 *   BDO.rematch(bytes, 맞출 것)      이미 만든 악보의 음 높이와 세기, 드럼의 음량을 게임에 맞춰 다시 적는다
 *   BDO.whose(드럼, 노래들)           드럼을 친 때를 견줘, 어느 노래로 만든 악보인지 찾는다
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
].map(([id,name,lo,hi,arts,fam]) => ({id,name,lo,hi,arts,fam,drum:fam==='타악',up:[17,16,18,11,39,20,24,28,32,7,6,8,1,2].includes(id)?12:0}));
// up: 게임에서는 악보에 적힌 음보다 이만큼(반음) 높게 난다. 게임의 악기 소리로 재고, 피아노, 바이올린, 기타, 호른은 게임 녹화로 확인했다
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
  const open=new Map(), parts=new Map(); let bends=0, maxT=0, pedal=false, bent=false;
  const bump=[]; // 채널 전체 소리 끄기
  for(const e of ev){ maxT=Math.max(maxT,e.t);
    if(e.k==='tempo'){ const l=tempos[tempos.length-1]; if(l.t===e.t) l.us=e.us; else tempos.push({t:e.t,us:e.us}); continue; }
    if(e.k==='sig'){ sigs.push(e); continue; }
    const s=cs[e.c];
    if(e.k==='pc') s.pc=e.v;
    else if(e.k==='bend'){ bent=bent||e.v!==0; if(Math.abs(e.v)>2000) bends++; }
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
  return {ppq,parts:list,warn:[...new Set(warn)],bpm,constant,lo,hi,toMs,first,last,sig,beat,pedal,bent,tempos,fmt};
}

/* ───────── MML 읽기 ─────────
 * 마비노기나 메이플스토리2에서 쓰는, 글로 적은 악보(MML)를 읽어 parseMidi와 같은 모양으로 준다.
 *   MML@멜로디,화음1,화음2,노래;     이것이 악보 하나(한 사람이 한 악기로 연주). 여러 개를 이어 적으면 합주. 마비노기 모바일은 화음이 5까지 있다
 *   c d e f g a b  음. 뒤에 + # -(반음), 숫자(길이. 4는 4분음표), .(점음표)     r  쉼표     n48  번호로 적은 음(48이 o4의 도). 길이는 l을 따른다
 *   o4  옥타브     < >  옥타브 내리기, 올리기     l8  길이를 적지 않은 음의 길이     t120  빠르기     v8  세기(0~15)     &  뒤의 같은 음과 잇기
 * 적지 않았을 때는 o4 l4 t120 v8이다. 온음표가 384틱이고, 나누어떨어지지 않는 길이는 버림한다. o4의 도는 MIDI 60번이다.
 * 이 기준은 공개된 마비노기 MML 편집기 MabiIcco(https://github.com/fourthline/mmlTools)의 코드에서 확인했고, 실제로 공유된 악보를 같은 곡의 MIDI와 견줘 모든 음이 같았다 */
const SCALE={c:0,d:2,e:4,f:5,g:7,a:9,b:11}, WHOLE=384;
/* 파트 하나 -> { notes: [{n: 음 번호, v: 세기, s, e: 틱}], tempos: 틱 -> 빠르기, odd: 모르는 글자들, size: 글자 수, end: 쉼표까지 셈한 길이, at: 음과 쉼표가 시작하는 틱들 }. 빠르기 표는 어느 파트에 적혀 있어도 모두에게 미친다 */
function mmlPart(x,wide){
  let o=wide?5:4, L=WHOLE/4, dotted=false, v=8, t=0, tie=false, last=null; const notes=[], tempos=new Map(), odd=[], at=[];
  const ticks=(d,dot)=>{ const k=+d?Math.floor(WHOLE/d):L; return dot||(!+d&&dotted)?k+(k>>1):k; };
  const put=(n,k)=>{ if(tie&&last&&last.n===n) last.e+=k; else { last={n,v,s:t,e:t+k}; if(v>0&&k>0) notes.push(last); } t+=k; tie=false; };
  for(const [all,c,sign,d1,p1,r,d2,p2,n,p3,l,d4,p4,k,num,mark] of x.matchAll(/([a-g])([+#-]?)(\d*)(\.*)|(r)(\d*)(\.*)|n(\d+)(\.*)|(l)(\d*)(\.*)|([otv])(\d+)|([<>&])|[\s\S][\d.]*/gi)){
    if(c||r||n) at.push(t); if(c) put(o*12+SCALE[c.toLowerCase()]+(sign==='-'?-1:sign?1:0),ticks(d1,p1));
    else if(r){ t+=ticks(d2,p2); tie=false; last=null; }
    else if(n) put(+n,ticks('',p3));
    else if(l){ if(+d4) L=Math.floor(WHOLE/d4); if(+d4||p4) dotted=!!p4; }
    else if(k){ const q=+num; if(/o/i.test(k)) o=Math.min(9,q); else if(/v/i.test(k)) v=wide?q/8:Math.min(15,q); else if(q>=20&&q<=600) tempos.set(t,q); }
    else if(mark==='&') tie=true; else if(mark==='<') o=Math.max(0,o-1); else if(mark==='>') o=Math.min(8,o+1);
    else odd.push(all); }
  return {notes,tempos,odd,size:x.length,end:t,at}; }
/* 악기. re: 악보 앞에 적힌 말(첫 말이 우리가 부르는 이름), gm: General MIDI 번호, drum: 타악기(0은 음마다 소리가 다른 드럼, 아니면 어느 음이든 이 소리), no: 편집기 파일에 적힌 번호
 * 적힌 음과 울리는 음이 다른 악기가 있고, 악보를 만드는 사람들은 그것을 셈해서 적는다(tone).
 *   up: 마비노기 PC판에서 몇 반음 높게 울리는가. MML연구소(https://www.mabicompose.com/lecture03/weird_instruments)의 설명이고, 게임에 든 소리의 이름(MabiIcco의 시험 자료)과도 맞는다
 *   lo, hi: PC판에서 소리가 있는 음역(MML 번호). 벗어난 음은 가장 가까운 옥타브에서 울린다     mob: 마비노기 모바일에서. 합주 악보를 견줘 보니 샬루모만 한 옥타브 낮고 나머지는 적힌 대로다 */
const guitar=n=>n<52?24:-24;      // 전자기타는 o4레#까지가 오버드라이브, o4미부터가 디스토션이고 둘 다 o2미~o6레#으로 울린다
const MML_INST=[
  {re:/스틸\s*드럼|steel\s*drum/,gm:114}, {re:/큰\s*북|베이스\s*드럼|bass\s*drum|大太鼓/,drum:36,no:[66]}, {re:/작은\s*북|스네어|snare|小太鼓/,drum:38,no:[65,67]}, {re:/심벌|cymbal|シンバル/,drum:49,no:[68]}, {re:/드럼|\bdrum|퍼커션|percussion|ドラム/,drum:0,no:[27]},
  {re:/전자\s*기타|일렉(?!.{0,4}베이스)|electric[\s-]*guitar|エレキ/,gm:27,up:guitar,no:[20]}, {re:/베이스|\bbass(?!oon)/,gm:33,no:[29]}, {re:/류트|\blute|만돌린|mandolin|우쿨|ukulele|기타(?!\s*(?:로|는|[:：]))|guitar|가야금|リュート|マンドリン|ウクレレ/,gm:25,no:[0,1,2,28,50,51,52]},
  {re:/하프|\bharp|ハープ/,gm:46,up:12,no:[24]}, {re:/리라|\blyr[ae]\b|リラ/,gm:46,up:12,no:[19]}, {re:/피아노|piano|ピアノ/,gm:0,up:12,no:[21]}, {re:/오르간|\borgan\b/,gm:19}, {re:/바이올린|violin|비올라|\bviola\b|バイオリン|ヴァイオリン/,gm:40,up:12,no:[22,25]}, {re:/첼로|cello|チェロ/,gm:40,up:12,no:[23,26]},
  {re:/샬루모|chalumeau|シャリュモー/,gm:71,lo:24,hi:59,mob:-12,no:[6]}, {re:/클라리넷|clarinet/,gm:71}, {re:/튜닝\s*(?:플루트|플룻|휘슬)|축제\s*(?:플루트|플룻|휘슬)|(?:festival|tun(?:ed|ing))\s*(?:flute|whistle)/,name:'축제와 튜닝 악기',gm:73,up:12,no:[53,54,55,56]}, {re:/플루트|플룻|flute|피리|론카도라|roncadora|フルート|笛/,gm:73,lo:48,hi:83,no:[4,5]}, {re:/휘슬|whistle|리코더|recorder|ホイッスル/,gm:73,lo:60,hi:88,no:[3]},
  {re:/튜바|\btuba|チューバ/,gm:60,lo:12,hi:59,no:[18]}, {re:/호른|\bhorn|트럼펫|trumpet|트롬본|trombone/,gm:60}, {re:/색소폰|\bsax/,gm:65}, {re:/비브라폰|vibraphone/,gm:11}, {re:/실로폰|xylophone|핸드벨|hand\s*bell|오르골|music\s*box|シロフォン/,gm:10,up:12,no:[77]},
  {re:/여성|\bfemale\b|女声/,name:'여성 보컬',gm:53,up:24,song:1,no:[90,91,92,93,94,110,121]}, {re:/보컬|마이크|남성|\bvocals?\b|microphone|\bmale\b|男声/,gm:53,up:12,song:1,no:[80,81,82,83,84,100,120]}].map(I=>({name:I.re.source.split('|')[0].replace(/\\s\*/,''),...I,re:new RegExp(I.re.source,'gi')}));
const VOICE=MML_INST.at(-1);
/* 악기 I로 적힌 음 n이 게임에서 울리는 음. pc: PC판인가 모바일인가 */
function tone(I,n,pc){ if(!pc) return n+(I.mob||0); n+=I.up===guitar?guitar(n):I.up||0; if(I.hi){ while(n<I.lo) n+=12; while(n>I.hi) n-=12; } return n; }
/* 말에 나오는 악기들, 나오는 차례대로 [{I, word}] */
const instsOf=t=>{ const l=MML_INST.flatMap((I,k)=>[...t.matchAll(I.re)].map(m=>({I,word:m[0],at:m.index,k}))).sort((a,b)=>a.at-b.at||a.k-b.k); let end=0; return l.filter(x=>x.at>=end&&(end=x.at+x.word.length,true)); };
/* 악기 이름으로 적은 줄일 때만. "1인 연주를 베이스로 만듭니다" 같은 말은 아니다: 짧은 줄, 괄호 속, "악기 : 피아노", 줄의 처음이나 끝 */
const named=l=>{ const t=l.trim(), L=instsOf(t); if(!L.length) return L; const w=L[0].word.replace(/[^\p{L}\p{N}]/gu,'.'), at=x=>new RegExp(x,'iu').test(t); return t.length<17||/악기/.test(t)||at(`[([{<【「『][^)\\]}>】」』]*${w}`)||(t.length<41&&(at(`^[^\\p{L}]*${w}`)||at(`\\s${w}\\s*\\d*$`)))?L:[]; };
const instNo=n=>{ const I=MML_INST.find(I=>I.no?.includes(n&127)); return I&&n>>9?{...I,up:I.mob,hi:0}:I; };      // 512부터는 마비노기 모바일의 악기다
/* 마비노기 드럼은 흰 건반 15개에 소리가 하나씩 있다: 킥, 낮은 탐, 스네어, 림샷, 사이드스틱, 여린 스네어, 가운데 탐, 높은 탐, 하이햇(열림, 닫힘, 발), 크래시, 멈춘 크래시, 라이드, 라이드 컵.
 * General MIDI 번호로 바꾼다 -> [번호, 세기 배수]. 검은 건반이 섞여 있으면 MIDI에서 옮겨 온 번호가 그대로 적힌 것이다 */
const MABI_DRUM={29:36,31:45,33:38,35:40,36:37,38:38,40:47,41:50,43:46,45:42,47:44,48:49,50:52,52:51,53:53};
function kitOf(notes){
  if(notes.filter(n=>n.n in MABI_DRUM).length>=notes.length*.9) return n=>[MABI_DRUM[n]??(n<29?n+24:n),n===38?.6:1];
  const fit=k=>notes.filter(n=>[35,36,38,40,42,44,46,49,51].includes(n.n+k)).length, k=fit(12)>fit(0)?12:0; return n=>[n+k,1]; }

/* 악보 글(MML)로만 된 줄인가. 음과 명령이 아닌 글자가 10%를 넘으면 사람이 적은 말이다. 악보 글에 이어진 줄이면(next) 짧은 토막도 악보로 본다 */
const MML_WORD=/[a-g][+#-]?\d*\.*|r\d*\.*|n\d+\.*|l\d*\.*|[otv]\d+|[<>&,;\s]/gi;
function isCode(l,next){ l=l.replace(/^\s*MML@/i,'').trim(); const odd=l.replace(MML_WORD,'').length; return !!l&&(l.length>7&&odd<=l.length*.1&&/[\d<>&]/.test(l)||!!next&&!odd&&(/[\d<>&]/.test(l)||/^[a-gr]+$/.test(l))); }
const SEVERAL=/(?:멜로디|melody)\s*(?:[~∼～,、/·&+-]|부터|와|과)\s*(?:\d\s*)?(?:화음|harmony|chord)/i;      // "멜로디~3화음"처럼 늘어놓은 것
/* 파트의 이름인가 -> 0: 멜로디, 1부터: 화음, -1: 노래, null: 아님 */
function partOf(l){
  const t=l.replace(/^[^\p{L}\p{N}]+/u,''); if(/^(?:노래|보컬|vocals?|song|歌)(?:\s*파트)?[^\p{L}]*$/iu.test(t)) return -1;
  if(SEVERAL.test(t)) return null; if(/^(?:멜로디|멜(?!\p{L})|メロディ|melody(?!\s*\p{L}))/iu.test(t)) return 0;
  const m=t.match(/^(?:(\d)\s*화음|(?:화음|和音|(?:harmony|chord)(?!\s*\p{L}))\s*(\d*))/iu); return m?+(m[1]||m[2]||1):null; }
/* 줄마다 파트 하나인가, 아니면 긴 파트를 여러 줄로 나눈 것인가. 파트는 명령(l, o, t, v)이나 쉼표로 시작하고 길이가 서로 비슷하다 */
function splitLines(l){
  if(l.length<2||l.length>10) return [l.join('')]; const len=l.map(x=>mmlPart(x.replace(/\s+/g,'')).end), top=Math.max(...len);
  return l.every(x=>/^(?:MML@)?[<>\s]*(?:[otvl]\d+|r)/i.test(x))||Math.min(...len)>top*.9?l:[l.join('')]; }

/* 글에서 악보들을 찾는다. 붙여 넣은 글과 여러 편집기의 파일을 알아본다 -> { title, list: [{label: 악보의 이름, parts: 파트의 글, how, inst, ...}], pieces: 이어 붙이기 전의 장 수 } */
function mmlScores(s,chain){
  const list=[], bare=x=>x.replace(/\/\*[\s\S]*?\*\//g,'').replace(/\/\/.*$/gm,'').replace(/\s+/g,'').replace(/^MML@/i,'').replace(/;+$/,''), one=(x,k)=>(x.match(new RegExp(`^[^\\S\\n]*${k}[^\\S\\n]*=(.*)$`,'im'))||[])[1]?.trim()||'';
  const add=(label,parts,how,more)=>{ parts=parts.map(bare); if(parts.some(Boolean)) list.push({label,parts,how,inst:instsOf(label)[0]?.I,...more}); return list.at(-1); }; let title='', pieces=0;
  if(/<(ms2|melody)\b/i.test(s)){ let end=0; for(const x of s.matchAll(/(?:<ms2\b[^>]*>|^)(?:(?!<ms2\b)[\s\S])*?<melody\b[\s\S]*?(?:<\/ms2\s*>|(?=<ms2\b)|$)/gi)){      // 메이플스토리2의 .ms2mml. 여러 개를 이어 붙이면 합주
      const k=x.index+x[0].search(/<(?:\?xml|ms2|melody)\b/i), head=s.slice(end,k).replace(/<[^>]*>/g,' ').trim().split('\n').pop().trim(); end=x.index+x[0].length; add(head,[...x[0].matchAll(/<(melody|chord)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)].map(y=>y[2].replace(/<!\[CDATA\[|\]\]>/g,'')),'ms2'); } }
  else if(/^[^\S\n]*\[Channel\d+\]/im.test(s)){ title=one(s,'Title'); let was=''; const P={}, body=s.split(/^[^\S\n]*\[3MLE EXTENSION\]/im)[0].split(/^[^\S\n]*\[(Channel(?:Property)?)(\d+)\].*$/im);      // 3MLE의 .mml. 채널마다 파트 하나. 이름과 악기 번호가 같은 채널은 한 사람 것이다
    for(let i=1;i<body.length;i+=3) if(/P/.test(body[i])) P[body[i+1]]=[one(body[i+2],'Name'),one(body[i+2],'Patch')];
    for(let i=1;i<body.length;i+=3) if(!/P/.test(body[i])){ const [name,no]=P[body[i+1]]||[], key=no&&`${name}/${no}`, x=bare(body[i+2].split(/^[^\S\n]*\[[A-Za-z][^\]\n]*\][^\S\n]*$/m)[0]); if(!x) continue; if(key&&key===was) list.at(-1).parts.push(x); else add(name||`채널 ${body[i+1]}`,[x],'file',no&&{inst:instNo(+no)}); was=key; } }
  else if(/^[^\S\n]*\[part\d+\]/im.test(s)){ title=one(s,'title'); const no=[0,1,2,3,4,5,6,19,77,20,22,23,120,121,14,15,16,17,21,66,67,68,69,70,71,72,73,74,75,76,18]; for(const x of s.split(/^[^\S\n]*\[part\d+\].*$/im).slice(1)) add(one(x,'name'),[0,1,2].map(k=>one(x,`ch${k}_mml`)),'file',{inst:instNo(no[+one(x,'instrument')||0])}); }      // .mms. 악기 번호가 따로 있다
  else if(/^[^\S\n]*mml-track=/im.test(s)){ let T=null, off=0, d=[0,0]; const done=()=>T&&add(T.name||'',T.parts,'file',{inst:T.program&&instNo(+T.program),song:3,voice:+T.songProgram>=0?instNo(+T.songProgram):VOICE,from:T.from});      // MabiIcco의 .mmi. startDelta는 바로 다음 악보를 그만큼(틱) 늦게 시작한다
    for(const [,k,v] of s.matchAll(/^[^\S\n]*([\w-]+)=(.*)$/gm)) if(k==='title') title=v.trim(); else if(k==='startOffset') off=+v||0; else if(k==='startDelta') d[0]=+v||0; else if(k==='startSongDelta') d[1]=+v||0; else if(k==='mml-track'){ done(); T={parts:v.split(';')[0].split(','),from:[off+d[0],off+d[1]]}; d=[0,0]; } else if(T) T[k]=v.trim(); done(); }
  else {
    /* 사람이 적은 글. 악보 글과 그 앞에 적힌 말(head)로 나눈다 */
    let items=[], head=[], end=0; const words=t=>t.split('\n').map(x=>x.trim()).filter(x=>/[\p{L}\p{N}]/u.test(x)&&!isCode(x));
    for(const x of s.matchAll(/MML@([\s\S]*?)(;|(?=MML@)|$)/gi)){ let t=x[1]; if(!x[2]){ const l=t.split('\n'), k=l.findIndex((y,i)=>i&&y.trim()&&!isCode(y,true)); if(k>0) t=l.slice(0,k).join('\n'); }      // 끝 기호가 없으면 사람의 말이 나오는 데까지
      const u=bare(t); if(!/[a-gn]/i.test(u)||(u.replace(MML_WORD,'').match(/\p{L}/gu)||[]).length>u.length*.3) continue;      // "MML@로 시작하는 글"처럼 설명에 나온 것
      items.push({head:[...head,...words(s.slice(end,x.index))],parts:t.split(','),how:'four'}); end=x.index+4+t.length+x[2].length; }
    if(items.length) head=words(s.slice(end));
    else { let cur=null, gap=true, tag=false; for(const raw of s.replace(/\s+\/\s+(?=(?:멜로디|화음|노래)\s*\d*\s*[:：])/g,'\n').split('\n')){ let l=raw.trim(); if(!l){ gap=true; continue; }      // "MML@" 없이 적은 글: 파트마다 이름이 붙어 있거나, 한 줄에 파트 하나이거나, 한 파트를 여러 줄로 나눈 것
        const m=l.match(/^([^:：]{1,40})[:：]\s*(\S.*)$/); if(m&&!isCode(l)&&(isCode(m[2])||(partOf(m[1])!==null&&!m[2].replace(MML_WORD,'')))){ head.push(m[1].trim()); l=m[2]; cur=null; tag=true; }
        if(isCode(l,cur||tag)){ if(!cur){ items.push(cur={head,runs:[]}); head=[]; gap=true; } if(gap) cur.runs.push([]); cur.runs.at(-1).push(l); gap=tag=false; } else { if(/[\p{L}\p{N}]/u.test(l)) head.push(l); cur=null; tag=partOf(l)!==null; } }
      items=items.flatMap(({head,runs})=>{ const all=runs.map(r=>r.join('\n')).join('\n'), made=parts=>({head,parts,how:'plain'}); return all.includes(',')?all.split(';').filter(x=>/[a-gn]/i.test(x)).map(x=>made(x.split(','))):[made(partOf(head.at(-1)||'')!==null?[all]:runs.length>1?runs.map(r=>r.join('')):splitLines(runs[0]))]; }); }
    /* 앞에 적힌 말에서 파트 이름, 악기, 장 번호를 찾는다. 가까운 줄부터 본다. tag: 악보의 이름, no: "악보2", "(2/3)"처럼 번호만 적힌 장의 번호 */
    const DULL=/^https?:|^www\.|클립보드|복사|복붙|붙여|글자\s*수|조회|댓글|\d{4}\s?[-.]\s?\d{1,2}\s?[-.]\s?\d{1,2}/, neat=x=>x.replace(/^.*악기\s*[:：]\s*/,'').replace(/[()[\]{}<>【】「」『』〈〉"“”]+/g,' ').replace(/\s+/g,' ').replace(/^[\s:：*#=~|/\\-]+|[\s:：*#=~|/\\-]+$/g,'');
    const look=h=>{ const near=h.filter(x=>!DULL.test(x)||named(x).length).reverse(), k=near.slice(0,2).findIndex(x=>partOf(x)!==null), said=near.filter(x=>partOf(x)===null&&!SEVERAL.test(x)).slice(0,6), line=said.slice(0,3).find(x=>named(x).length)||said[0]||'', page=x=>(x.match(/^(?:악보|자브키엘|파트|part|楽譜)?\s*#?(\d+)\s*(?:번째?|장|\/\s*\d+)?$/i)||x.match(/\s(\d+)\s*\/\s*\d+$/)||[])[1], sheet=said.slice(0,2).map(neat).find(page)||'';
      return {id:k<0?null:partOf(near[k]),line:k<0?'':near[k],said,few:h.length<3,tag:neat(line),ins:named(line),no:+page(sheet)||0,of:/\/|자브키엘/.test(sheet)}; };
    items.forEach(x=>Object.assign(x,look(x.head))); const tail=look(head.slice(0,2)).id; if(items.length>1&&items[0].id===null&&tail!==null&&items.slice(1).every(x=>x.id!==null)) items.forEach((x,i)=>{ x.id=i+1<items.length?items[i+1].id:tail; x.line=''; });      // 파트 이름을 악보 글 아래에 적은 글
    const all=[]; let B=null; for(const x of items){ const p=x.parts.map(bare), used=p.filter(Boolean); if(x.id===null||used.length>1){ all.push({...x,parts:p}); B=null; continue; }      // 파트마다 따로 적은 것은 한 악보로 모은다
      const at=B?B.ids.indexOf(x.id):-1; if(at>=0&&+(x.line.match(/^[^\p{L}\p{N}]*\p{L}+\s*\d*\s*-\s*(\d+)/u)||[])[1]>1){ B.parts[at]+=used[0]||''; continue; }      // "멜로디-2"처럼 이어지는 토막
      if(!B||x.id===0||at>=0) all.push(B={...x,parts:[],ids:[],insts:[]}); B.parts.push(used[0]||''); B.ids.push(x.id); B.insts.push(x.id<0?VOICE:instsOf(x.line.replace(/베이스|bass/gi,''))[0]?.I); }
    const role=all.length===1&&!all[0].ids?[...items[0].head,...head].map(l=>[partOf(l),instsOf(l.replace(/베이스|bass/gi,''))[0]]).filter(([id,x])=>id>=0&&id!==null&&x):[]; if(new Set(role.map(x=>x[0])).size>1){ all[0].insts=[]; all[0].words=[]; for(const [id,x] of role){ all[0].insts[id]??=x.I; all[0].words[id]??=x.word; } }      // "<화음3> 샬루모"처럼 파트마다 악기를 적어 두었다
    /* 글자 수가 넘어 여러 장으로 나눈 악보(자브키엘의 악보집)는 파트마다 글을 그대로 이으면 한 곡이 된다. 글자 수에 맞춰 자르므로 음 하나의 가운데가 잘려 있기도 하다.
     * 나눈 것으로 보는 때: 앞 장의 끝이나 뒷 장의 처음이 잘려 있다, 앞 장이 가장 긴 글자 수를 꽉 채웠다, "악보1", "악보2"처럼 번호만 붙어 있고 길이가 서로 다르다. 합주라면 길이가 같다 */
    const long=b=>Math.max(...b.parts.map(p=>mmlPart(p).end)), FULL=[[1200,800,500],[1600,1200,900]], who=b=>b.ins[0]?.I;
    const cut=(a,b)=>b.parts.some(p=>/^[\d.+#&-]/.test(p))||a.parts.some(p=>/[otvn]$/i.test(p))||FULL.some(r=>r.filter((k,i)=>a.parts[i]?.length===k).length>1)||(a.no>0&&b.no===a.no+1&&(!who(b)||who(b)===who(a))&&(b.of||Math.abs(long(a)-long(b))>.03*Math.max(long(a),long(b))));
    const out=[]; all.forEach((b,i)=>{ if(i&&(chain??(!b.ids&&!all[i-1].ids&&cut(all[i-1],b)))){ const a=out.at(-1); a.parts=Array.from({length:Math.max(a.parts.length,b.parts.length)},(_,k)=>(a.parts[k]||'')+(b.parts[k]||'')); a.many=(a.many||1)+1; a.no=b.no; } else out.push({...b}); }); pieces=all.length;
    const spread=(b,l)=>{ let k=0; return b.parts.map(p=>p?l[k++]:undefined); };      // 빈 파트는 건너뛰고 차례대로
    for(const b of out){ const l=b.ins, n=b.parts.filter(Boolean).length, each=n>3&&l.length===n&&!b.insts&&!/추천|가능|또는|혹은|\bor\b/i.test(b.said.join()), sung=b.parts.length>3&&!b.parts[0]&&!b.parts[1]&&!b.parts[2];      // each: "6인합주 (바이올린, 실로폰, ...)"처럼 파트마다 악기가 다르다. sung: 노래만 적은 것
      const name=each?'':l.length?b.tag.length>10?(b.tag.match(new RegExp(`${l[0].word}\\s*\\d+`))||[l[0].word])[0]:b.tag:b.many||b.tag.length>20?'':b.tag; add(name,b.parts,b.how,{inst:each?undefined:l[0]?.I,many:b.many,ids:b.ids,insts:each?spread(b,l.map(x=>x.I)):b.insts,words:each?spread(b,l.map(x=>x.word)):b.words,...((sung||(n===4&&l.some(x=>x.I.song)))&&{song:3,voice:VOICE})}); }
    /* 첫 악보 앞의 말에서 곡 이름도 찾는다: 공식 게시판의 제목 줄, "작품 - 곡" 모양의 줄, 한두 줄만 적혀 있으면 그 가운데 악기 이름이 아닌 줄 */
    if(out.length){ const {said,few}=out[0], k=said.findIndex(x=>/악보\s*랭크/.test(x)), real=x=>x&&x.length<=60&&/[\p{L}\p{N}]{2}/u.test(MML_INST.reduce((a,I)=>a.replace(I.re,''),x).replace(/추천|사용한?|악기|악보|원곡|랭크|독주곡?|합주|솔로|가능|파트|트랙|멜로디|화음|자브키엘|코드|track|part|solo|mml/gi,''));
      const t=[said[k+1]&&k>=0?said[k+1]:'',said.find(x=>/\S\s[-–—]\s\S/.test(x)&&real(x)),few?said.find(real):''].find(real)||''; title=t.replace(/\s*[([【][^)\]】]*[)\]】]/g,y=>instsOf(y).length||/\d\s*인|합주|독주|자브키엘/.test(y)?'':y).replace(/^\d+\s*[.)]\s*/,'').replace(/\s*악보(?:입니다|예요|에요)?[.!~\s]*$/,'').replace(/^[\s\-~*#=|]+|[\s\-~*#=|]+$/g,''); }
    if(!list.length) add('',s.split(','),'plain'); }
  return {title,list,pieces}; }

/* opt.chain: 여러 장을 한 곡으로 이을지(적지 않으면 알아서 정한다), opt.game: 마비노기 PC판('pc')의 악보로 읽을지 모바일('mobile')의 악보로 읽을지(적지 않으면 알아서 정한다). opt.plain: 세기를 8배로만
 * 답에는 mml: true, title, scores: 악보 수, blocks: 악보의 이름, asks: 알려 주고 바꿀 수 있게 할 것 [{say, btn, opt}]이 더 있다 */
function parseMml(text,opt={}){
  text=text.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n'); if(/[＜＞，；＆＋＃０-９ａ-ｚＡ-Ｚ]/.test(text)) text=text.normalize('NFKC');      // 전각 글자로 적은 것
  const where=[], {title,list,pieces}=mmlScores(text,opt.chain), warn=[], asks=[], ev=[], names=[], chan=new Map(), strange=[]; let size=0;
  for(const S of list){ const v=S.parts.join(',').match(/v\d+/gi)||[]; S.wide=S.how==='plain'&&v.filter(x=>+x.slice(1)>15).length>v.length*.6; S.read=S.parts.map(x=>mmlPart(x,S.wide)); for(const p of S.read){ strange.push(...p.odd); size+=p.size; } }      // wide: 세기를 127까지 쓰는 다른 게임의 것. 옥타브도 하나 높게 적는다
  for(const S of list) if(S.from) S.read.forEach((p,i)=>{ const d=S.from[i===3?1:0]; if(d){ for(const n of p.notes){ n.s+=d; n.e+=d; } p.tempos=new Map([...p.tempos].map(([t,b])=>[t+d,b])); } });
  const all=list.flatMap(S=>S.read.flatMap(p=>p.notes)), lost=strange.join('').length; if(!all.length||(list[0].how==='plain'&&lost>size*.1)) throw new Error('MML에서 음을 찾지 못했습니다. "MML@"로 시작하는 글인지 확인해 주세요');
  if(strange.length) warn.push(`모르는 기호 ${strange.length}개를 건너뛰었습니다: ${[...new Set(strange)].slice(0,6).join(' ')}`);
  // 빠르기는 처음 적힌 악보의 것을 모두가 따른다. 합주라면 악보마다 같은 빠르기가 적혀 있다
  const pace=S=>{ const T=new Map(); for(const p of S.read) for(const [t,b] of p.tempos) if(!T.has(t)) T.set(t,b); return [...T].sort((a,b)=>a[0]-b[0]); }, paces=list.map(pace), lead=paces.find(T=>T.length)||[], at=(T,t)=>{ let b=120; for(const [q,x] of T){ if(q>t) break; b=x; } return b; }, end=all.reduce((a,n)=>Math.max(a,n.e),0);
  if(paces.some(T=>T.length&&T!==lead&&Array.from({length:50},(_,i)=>i*end/50).filter(t=>at(T,t)!==at(lead,t)).length>2)) warn.push('악보마다 적힌 빠르기가 달라 처음 악보의 빠르기에 맞췄습니다');
  lead.forEach(([t,b],i)=>ev.push({t,ti:-1,idx:i,k:'tempo',us:Math.round(60e6/b)})); const sig=text.match(/^[^\S\n]*time=(\d+)\/(\d+)/m); if(sig&&list[0].how==='file') ev.push({t:0,ti:-1,idx:-1,k:'sig',n:+sig[1],d:+sig[2]});
  // 파트가 다섯 이상이거나 빠르기가 255를 넘으면 마비노기 모바일의 악보다
  const game=opt.game||(/모바일|모비노기|마비모|mobile|화음\s*3|3\s*화음/i.test(text)||list.some(S=>S.how!=='file'&&S.read.filter(p=>p.notes.length).length>4||S.read.some(p=>[...p.tempos.values()].some(b=>b>255)))?'mobile':'pc'), pc=game==='pc', moved=new Set();
  // 세기: 게임은 세기의 제곱만큼 작게 낸다. 우리는 세기의 1.6제곱으로 셈하므로(SLOPE) 그만큼 바꾸고, 가장 센 음이 127이 되게 한다
  const top=Math.max(...all.map(n=>n.v)), vel=opt.plain?v=>Math.max(1,Math.round(v*8)):v=>Math.max(1,Math.round(127*(v/top)**1.25)); let ti=0;      // plain: MIDI로 저장할 때. 여느 MIDI 프로그램은 세기의 제곱으로 내므로 그대로 8배 한다(다른 마비노기 편집기와 같다)
  list.forEach((S,k)=>{ const used=S.read.filter(p=>p.notes.length).length, who=S.label||(list.length>1?`악보 ${k+1}`:''), kit=kitOf(S.read.flatMap(p=>p.notes));
    S.read.forEach((p,i)=>{ if(!p.notes.length) return; const song=S.song===i||S.ids?.[i]===-1, I=song?S.voice||VOICE:S.insts?.[i]||S.inst, hit=I?.drum!==undefined, prog=hit?-1:I?.gm??0, id=S.ids?.[i]??i, part=song?'노래':!id?'멜로디':`화음 ${id}${id===3&&used===4&&pc&&S.how==='four'?' (노래)':''}`;
      if(prog>=0&&!chan.has(prog)) chan.set(prog,chan.size<15?(chan.size<9?chan.size:chan.size+1):0); const c=prog<0?9:chan.get(prog), bend=I&&!hit&&S.how!=='ms2'&&!S.wide, as=n=>bend?tone(I,n,pc):n; let idx=0; if(bend&&p.notes.some(n=>tone(I,n.n,true)!==tone(I,n.n,false))) moved.add(I.name);
      names[ti]=(S.words?.[i]?`${S.words[i]} ${part}`:used===1?(S.ids&&!S.inst?part:who||part):[list.length>1||S.inst?who:'',part].filter(Boolean).join(' ')).slice(0,60); if(prog>=0) ev.push({t:0,ti,idx:idx++,k:'pc',c,v:prog});
      for(const n of p.notes){ const [key,soft]=!hit?[as(n.n)+(S.wide?0:12),1]:I.drum?[I.drum,1]:kit(n.n), q=Math.max(0,Math.min(127,key)); ev.push({t:n.s,ti,idx:idx++,k:'on',c,n:q,v:vel(n.v*soft)},{t:n.e,ti,idx:idx++,k:'off',c,n:q}); } where[ti++]=k; }); });
  ev.sort((a,b)=>a.t-b.t||a.ti-b.ti||a.idx-b.idx); const m=analyse(ev,WHOLE/4,names,warn,1); m.parts.sort((a,b)=>a.track-b.track);      // 쉬면서 시작하는 파트도 적힌 차례대로
  for(const P of m.parts) P.score=where[P.track];      // 몇 번째 악보의 파트인가. blocks: 악보의 이름
  m.blocks=list.map((S,k)=>S.label||`악보 ${k+1}`); const sure=list.some(S=>S.inst||S.insts?.some(Boolean)), joined=list.some(S=>S.many);
  if(joined) asks.push({say:`여러 장으로 나누어 적은 악보로 보고 ${pieces}장을 이었습니다`,btn:'함께 연주하는 합주로 읽기',opt:{chain:false}}); else if(pieces>1&&new Set(list.map(S=>S.inst)).size<2) asks.push({say:`악보 ${pieces}개를 함께 연주하는 합주로 읽었습니다`,btn:'한 곡으로 이어 읽기',opt:{chain:true}});
  if(moved.size){ const [now,other]=pc?['PC판','모바일']:['모바일','PC판']; asks.push({say:`마비노기 ${now}의 악보로 보고 ${[...moved].join(', ')}의 옥타브를 ${now}에서 울리는 대로 맞췄습니다`,btn:`${other}의 악보로 읽기`,opt:{game:pc?'mobile':'pc'}}); }
  if(list.length>1&&!sure&&list[0].how!=='ms2') warn.push(`악보 ${list.length}개에 악기 이름이 없어 모두 피아노로 두었습니다. 아래에서 악보마다 악기를 고르세요`); m.warn=[...new Set(warn)];
  m.mmls=list.map((S,k)=>({name:m.blocks[k],parts:S.parts,from:S.from,song:S.song,inst:S.inst,words:S.words||S.insts?.map(I=>I?.name),wide:S.wide,how:S.how})); m.pace=lead; m.game=game;      // 적힌 글 그대로. 형식 바꾸기가 쓴다
  m.mml=true; m.title=title.slice(0,60); m.scores=list.length; m.asks=asks; return m; }
/* 붙여 넣은 글이 MML인가. 머리말이 없으면 악보 글로만 된 긴 줄이 있어야 한다 */
const isMml=s=>/MML@|<ms2[\s>]|^\s*\[Channel\d+\]|^\s*mml-track=/im.test(s)||s.split('\n').some(l=>l.trim().length>=20&&isCode(l));
/* 파일을 보고 MIDI나 MML로 읽는다. opt: parseMml과 같다 */
function parseMusic(u,opt){
  let midi=false; for(let i=0;i+14<=u.length&&i<4096&&!midi;i++) midi=u[i]===77&&u[i+1]===84&&u[i+2]===104&&u[i+3]===100; if(midi) return parseMidi(u);
  const head=String.fromCharCode(...u.subarray(0,400)), own=/^\[mms-file\]/m.test(head)?'shift_jis':(head.match(/^Encoding=([\w-]+)/m)||[])[1], as=e=>{ try{ return new TextDecoder(e,{fatal:true}).decode(u); }catch{ return ''; } };      // 편집기의 파일에는 글자 종류가 정해져 있거나 적혀 있다
  const s=u[0]===255&&u[1]===254?new TextDecoder('utf-16le').decode(u):u[0]===254&&u[1]===255?new TextDecoder('utf-16be').decode(u):as('utf-8')||(own&&as(own))||textOf(u); if(!s||s.includes('\0')) throw new Error('MIDI나 MML 파일이 아닙니다'); return parseMml(s,opt); }

/* 게임 BPM(정수, 20~200)과 배수 : 240 BPM은 120으로 적고 음은 원래 속도 그대로 */
function gameBpm(b){ let k=1; while(b/k>200) k*=2; while(b/k<20) k/=2; return {bpm:Math.max(20,Math.min(200,Math.round(b/k))),k}; }

/* 몇 옥타브 옮길지. 원곡 높이가 먼저이고, 두 가지 때만 옮긴다.
 * 꺾임: 음역을 벗어난 음은 하나씩 옥타브를 접어 넣는데, 한 줄로 흐르는 가락에서 몇 음만 접으면 가락이 꺾인다. 그래서 가락은 2%만 벗어나도 파트를 통째로 옮긴다. 화음은 15%, 낮은 소리가 중요한 베이스는 30%부터.
 * 묻힘: 악기가 그 높이를 작게밖에 못 내면 옮긴다(평균 3dB 넘게 모자랄 때). 게임의 플룻은 도4~미5가 다른 악기보다 8dB 작아 가락이 묻힌다 */
function bestShift(notes,I,up=0){
  const l=[...notes].sort((a,b)=>a.s-b.s), both=l.reduce((a,n,i)=>a+(i>0&&n.s<l[i-1].s+(l[i-1].e-l[i-1].s)*.5?1:0),0)/l.length, bend=.1/(I.fam==='저음'?.3:both>.2?.15:.02);
  let best=0,score=Infinity; for(const s of [0,12,-12,24,-24,36,-36]){ let out=0,lack=0; for(const n of notes){ const p=n.n+s; if(p<I.lo||p>I.hi){ out++; continue; } const T=loudOf(I.id,n.a,p); if(T&&n.v>0) lack+=Math.max(0,HOPE+want(n.v)+up-T[127]); }
    const c=(out*bend+lack*.033)/notes.length+Math.abs(s)/12*.1; if(c<score-1e-9){ score=c; best=s; } } return best; }
/* 높이를 게임에 맞추지 않을 때: 음역 밖 음이 가장 적은 옥타브 */
function roomShift(notes,I){
  let best=0,score=Infinity; for(const s of [0,12,-12,24,-24,36,-36]){ let out=0; for(const n of notes){ const p=n.n+s; if(p<I.lo||p>I.hi) out++; }
    const c=out/notes.length+Math.abs(s)/12*.08; if(c<score-1e-9){ score=c; best=s; } } return best; }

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

/* 합주는 5명까지다. 악기가 더 많으면 소리가 비슷한 것끼리, 음이 적은 쪽을 많은 쪽으로 묶는다: 기타는 기타끼리, 하프와 팬드럼은 피아노로, 현악기와 관악기는 서로.
 * 치면 사라지는 소리와 이어지는 소리는 되도록 섞지 않고, 베이스에는 다른 악기를 묶지 않는다. 묶인 파트에는 tied를 적는다 */
const KIND=new Map([[[17,7,16,6,19],'건반'],[[10,36,37,38,0],'기타'],[[14,15],'베이스'],[[18,8],'활'],[[11,39,40,1,2],'관'],[[20,24,28,32],'신시']].flatMap(([l,k])=>l.map(i=>[i,k]))), HOLD=new Set(['활','관','신시']);
function limitFive(m,ps){
  ps=ps.map(p=>({...p})); let guard=60;
  while(usedIds(ps).length>5&&guard--){ const by=new Map(); ps.forEach((p,i)=>{ if(p.on&&!inst(p.id).drum) by.set(p.id,(by.get(p.id)||[]).concat(m.parts[i].notes)); }); let best=null;
    for(const [f,ns] of by) for(const t of by.keys()){ if(t===f) continue; const F=KIND.get(f), T=KIND.get(t), I=inst(t), fit=ns.filter(n=>n.n>=I.lo&&n.n<=I.hi+I.up).length/ns.length;
      const cost=ns.length*(F===T?.1:T==='베이스'?5:F!=='베이스'&&HOLD.has(F)===HOLD.has(T)?.6:T==='건반'?1:1.2)*(2-fit)*(ns.length>by.get(t).length?2:1); if(!best||cost<best.cost) best={cost,f,t}; }      // 적은 쪽을 많은 쪽에 묶는다
    if(!best) break; ps.forEach(p=>{ if(p.on&&p.id===best.f){ p.id=best.t; p.tied=true; const T=inst(p.id); p.art=T.arts.length?T.arts[0]:99; } }); }
  return ps; }

/* 베이스는 피아노에, 피아노가 없으면 음이 가장 많은 기타에 합친다(join). 합주에 한 사람이 덜 든다. 둘 다 없거나 join이 아니면 제 악기로 둔다.
 * 손으로 악기를 고른 파트(by.id)는 건드리지 않는다. 다른 파트의 악기를 바꾸면 합칠 곳도 달라지므로 그때마다 부른다. 합친 파트에는 low를 적는다 */
const isBass=P=>!P.drum&&P.prog>=32&&P.prog<=39, CHORD=[[17,7],[10,36,37,38,0]];
function joinBass(m,ps,join,beginner){
  const n=new Map(); ps.forEach((p,i)=>{ if(p.on&&!m.parts[i].drum&&!isBass(m.parts[i])) n.set(p.id,(n.get(p.id)||0)+m.parts[i].notes.length); });
  const to=join?CHORD.map(l=>l.filter(id=>n.has(id)).sort((a,b)=>n.get(b)-n.get(a))[0]).find(id=>id!==undefined):undefined, own=defaults(m,beginner);
  return ps.map((p,i)=>{ if(!isBass(m.parts[i])||p.by?.id) return p; if(to===undefined) return p.low?{...p,id:own[i].id,art:own[i].art,low:false}:p; return {...p,id:to,art:inst(to).arts.length?inst(to).arts[0]:99,low:true,tied:false}; }); }
/* 전기 기타를 어쿠스틱 기타로. 주법은 어쿠스틱 기타에도 있으면 그대로 둔다 */
const soften=ps=>ps.map(p=>[36,37,38].includes(p.id)?{...p,id:10,art:inst(10).arts.includes(p.art)?p.art:0}:p);
/* 처음 고른 악기: 전기 기타를 어쿠스틱 기타로 하고(soft), 5종이 넘으면 묶고, 베이스를 합친다(join). 그래서 자리가 남으면 묶었던 현악기, 관악기, 기타를 음이 많은 것부터 제 악기로 되돌린다.
 * 효과음이나 종까지 되돌리면 음 몇 개 때문에 한 사람이 더 든다. 직접 만든 합주 31곡과 견주니 손으로 바꿀 곳이 31군데에서 26군데로 줄었다 */
function start(m,beginner,join,soft){ const own=defaults(m,beginner), d=soft&&!beginner?soften(own):own, ps=joinBass(m,usedIds(d).length>5?limitFive(m,d):d,join,beginner), n=new Map();
  ps.forEach((p,i)=>{ if(p.on&&p.tied&&['활','관','기타'].includes(KIND.get(d[i].id))) n.set(d[i].id,(n.get(d[i].id)||0)+m.parts[i].notes.length); });
  for(const [id] of [...n].sort((a,b)=>b[1]-a[1])){ const u=usedIds(ps); if(u.length>=5&&!u.includes(id)) break; ps.forEach((p,i)=>{ if(p.tied&&d[i].id===id) Object.assign(p,{id,art:d[i].art,tied:false}); }); }
  return ps; }

/* ───────── 셈여림 맞추기 : 원곡의 셈여림이 게임에서 그대로 나도록 세기를 고른다 ─────────
 * 게임의 악기는 세기에 따라 고르게 커지지 않는다. 피아노는 99에서 100이 될 때 높은 음이 6~13dB, 드럼은 121에서 5~8dB 커지고, 옆 건반끼리도 크기가 다르다.
 * 그래서 악기, 주법, 건반, 세기마다 잰 크기표(loudness.js의 LOUD)에서, 바라는 크기에 가장 가까운 세기를 찾아 적는다. 표가 없으면 세기를 그대로 둔다. */
const SLOPE=32;      // 세기의 차이를 몇 dB로 볼지: "듣고 다듬기"가 들려주는 셈여림(세기의 1.6제곱)과 같다
const RING={13:{58:1000,61:3500,62:3000},5:{60:3500,65:3500,71:3500}};      // 심벌은 음이 끝나면 1초 만에 사라진다. 끝까지 울리도록 길게 적는 시간(ms): 드럼 세트의 열린 하이햇, 크래시, 라이드와 초보자용 심벌즈
const tables=new Map();
/* 그 건반의 세기 1~127이 게임에서 나는 크기(dB). 나지 않는 건반이면 null */
function loudOf(id,art,p){
  const key=id*1e6+art*1e3+p; if(tables.has(key)) return tables.get(key);
  let R=typeof LOUD==='undefined'?null:LOUD[id]?.[art], T=null; if(typeof R==='number') R=LOUD[id][R];
  if(R){ const [[shape,floor],layers]=R, i=p-inst(id).lo, at=s=>{ const c=s.charCodeAt(i); return c>=35?(c-35)/2-56:NaN; }, curve=v=>20*Math.log10(Math.max(1e-4,floor+(1-floor)*(shape===1?Math.sin(v/127*Math.PI/2):shape===9?0:v/127)));
    T=new Float64Array(128).fill(NaN); for(const [a,b,top,...more] of layers){ const X=[]; for(let j=0;j<more.length;j+=2) X.push([more[j],at(more[j+1])]); X.push([b,at(top)]);      // X: 세기 -> 크기. 사이는 잇고, 가장 여린 것보다 아래는 그대로
      for(let v=a;v<=b;v++){ const k=X.findIndex(x=>v<=x[0]); T[v]=curve(v)+(k<1?X[0][1]:X[k-1][1]+(X[k][1]-X[k-1][1])*(v-X[k-1][0])/(X[k][0]-X[k-1][0])); } }
    if(T.every(Number.isNaN)) T=null; }
  tables.set(key,T); return T; }
/* 크기가 t에 가장 가까운 세기 */
function nearest(T,t){ let best=0,d=Infinity; for(let v=1;v<128;v++){ const e=Math.abs(T[v]-t); if(e<d){ d=e; best=v; } } return best; }
/* 모든 악기가 한 기준을 함께 쓴다: 그 곡에서 센 축에 드는 음(위 5%의 경계)이 게임에서 HOPE dB로 나게 한다. 그래서 악기 사이의 균형은 MIDI에 적힌 그대로 남는다.
 * 더 높이면 크게 나지만 그만큼 못 내는 음이 늘어 들쭉날쭉해지고, 낮추면 작아지기만 한다. 드럼은 종류마다 제 크기가 다르므로 종류마다 가장 센 소리에서 DROP만큼 낮춘 것이 기준이다.
 * 처음 세기는 음마다 w에 남긴다 */
const HOPE=-17, DROP=2, want=v=>SLOPE*Math.log10(Math.min(127,v)/127);
/* 센 축에 드는 음이 127보다 작게 적힌 곡을 그만큼 올려 주는 dB */
function lift(vs){ const l=vs.filter(v=>v>0).sort((a,b)=>a-b); return l.length?Math.min(6,-want(l[Math.floor((l.length-1)*.95)])):0; }
function even(groups,up){
  const seen=new Map();
  for(const g of groups){ const drum=inst(g.id).drum; for(const n of g.notes){ n.w=n.v; const T=loudOf(g.id,n.a,n.p); if(!T) continue; const k=`${g.id}/${n.a}/${n.p}/${n.v}`; if(!seen.has(k)) seen.set(k,nearest(T,(drum?T[127]-DROP:HOPE)+want(n.v)+up)||n.v); n.v=seen.get(k); } } }

/* even의 반대. 악보에 적힌 세기 v가 게임에서 나는 크기는 맞추기 전의 세기로 얼마인가. 게임의 악기가 아닌 소리로 들려줄 때 쓴다. 지나치게 커지지 않게 160에서 멈춘다 */
function seems(id,a,p,v){ const T=loudOf(id,a,p); return T&&T[v]>-90?Math.min(160,127*10**((T[v]-(inst(id).drum?T[127]-DROP:HOPE))/SLOPE)):v; }

/* ───────── 드럼의 크기 : 드럼이 나머지 악기보다 원곡에서와 같은 만큼 크게(작게) 나도록 드럼의 음량을 정한다 ─────────
 * MIDI에는 드럼이 다른 악기에 견줘 얼마나 큰지가 적혀 있지 않다. 그래서 원곡의 나눈 소리에서 재어 둔 값(level.py, 드럼 - 나머지 dB)을 받아 쓴다.
 * 게임에서 날 크기는 음마다의 크기(LOUD)에 울리는 길이(LAST)를 곱해 더한 에너지로 셈한다. 악보를 처음부터 끝까지 연주해서 잰 값과 1dB 안에서 맞는다 */
function lasts(id,d){ const r=typeof LAST==='undefined'?null:LAST[id]; if(!r) return .4; const x=Math.max(0,Math.min(6,Math.log2(Math.max(1,d)/50))), i=Math.min(5,Math.floor(x)), y=(r[i]+(r[i+1]-r[i])*(x-i))/100; return d>3200&&r[6]>100?y*d/3200:y; }
function drumShare(groups){ let drum=0,rest=0;
  for(const g of groups){ const I=inst(g.id); if(!I) continue; let e=0; for(const n of g.notes){ const T=loudOf(g.id,n.a,n.p); if(T&&T[n.v]>-90) e+=10**(T[n.v]/10)*lasts(g.id,n.d); } e*=(g.volume/100)**2; if(I.drum) drum+=e; else rest+=e; }
  return drum&&rest?10*Math.log10(drum/rest):null; }
/* 원곡의 비율을 얼마나 따를지: 드럼이 -6dB보다 작은 곡은 그 아래를 절반만 따른다. 다 따르면 게임에서는 거의 묻힌다(사람이 만든 악보들도 -12dB보다 작은 것이 없었다) */
const aim=l=>l<-6?l/2-3:l, FAINT=20;      // FAINT: 드럼의 음량을 이보다 낮추지는 않는다
function setDrum(groups,to){ const now=drumShare(groups); if(now===null) return false; const k=10**((to-now)/20); for(const g of groups) if(inst(g.id)?.drum) g.volume=Math.max(FAINT,Math.min(100,Math.round(g.volume*k))); return true; }

/* 변환. o = {name,author,ownerBytes,ps,solo,keep,soloId,transpose,bpm,pedal,vel,grid,trim,oct,fit,drum,level}
 * solo: 드럼이 아닌 파트를 모두 soloId 한 악기로 모은다. keep: 그때 드럼은 제 악기로 남긴다. 아니면 드럼을 뺀다
 * oct: 게임에서 한 옥타브 높게 나는 악기를 내려 적을지, fit: 셈여림을 게임에 맞출지, drum: 드럼의 크기를 원곡에 맞출지. 적지 않으면 맞춘다
 * level: 원곡에서 드럼이 나머지보다 얼마나 큰지(dB). 모르면 적지 않는다. ps[i].hand: 음량을 직접 정한 파트. 드럼이 그러면 그 음량을 쓴다 */
function convert(m,o){
  const warn=[]; const src=m.bpm, G=gameBpm(o.bpm||src);
  // 템포가 일정하면 게임 박자선에 정확히 맞춘다. 변하면 원곡 시간을 그대로 쓴다.
  const speed=o.bpm? (o.bpm/src) : 1;
  const time=m.constant ? t=>t/m.ppq*60000/(G.bpm*G.k) : t=>m.toMs(t)/speed;
  const beatMs=60000/G.bpm, bar=beatMs*(o.beat===6?3:o.beat||4);
  const off=o.trim?Math.floor((time(m.first)+1e-6)/bar)*bar:0;
  const step=o.grid?beatMs*4/o.grid:0;
  const by=new Map(), fit=o.fit!==false, oct=o.oct!==false, vs=x=>m.parts.flatMap((P,i)=>o.ps[i].on&&!P.drum===x?P.notes.map(n=>n.v*n.g):[]), more=fit&&(o.vel||'orig')==='orig'?lift(vs(true).length?vs(true):vs(false)):0; let folded=0,lost=0,total=0; const perPart=[];
  m.parts.forEach((P,i)=>{ const s=o.ps[i]; perPart[i]={folded:0,lost:0,shift:0}; if(!s.on||(o.solo&&P.drum&&!o.keep)) return;
    const one=o.solo&&!P.drum, id=one?o.soloId:s.id, I=inst(id), up=P.drum||!oct?0:I.up, art=one?(I.arts.length?I.arts[0]:99):s.art; const sh=I.drum||P.drum?0:(s.auto?(oct?bestShift:roomShift)(P.notes.map(n=>({...n,a:art,v:n.v*n.g,n:n.n+o.transpose-up})),I,more):s.shift);      // sh: 원곡 높이에서 몇 반음 옮기는가
    perPart[i].shift=sh;
    let g=by.get(id); if(!g) by.set(id,g={id,src:[]}); const vol=s.volume; const arr=[];
    for(const n of P.notes){ total++; let p;
      if(I.drum){ p=drumNote(n.n,id); if(p===null){ lost++; perPart[i].lost++; continue; } }
      else { p=n.n+sh-up+(P.drum?0:o.transpose); if(p<I.lo||p>I.hi){ folded++; perPart[i].folded++; while(p<I.lo) p+=12; while(p>I.hi) p-=12; if(p<I.lo) p=I.lo; } }
      let a=time(n.s)-off, endT=n.e; if(o.pedal&&!P.drum&&n.pe>n.e) endT=Math.min(n.pe,n.e+m.ppq*4);
      let d=time(endT)-time(n.s); if(step) a=Math.round(a/step)*step;
      let v=n.v*n.g; if(v<=0){ lost++; perPart[i].lost++; continue; }
      if(o.vel==='even') v=60+v*55/127; else if(o.vel==='flat') v=100;
      arr.push({p,a:art,v,s:Math.max(0,a),d:I.drum?(fit&&RING[id]?.[p])||Math.min(d,200):d,i}); }      // i: 어느 파트의 음인가. 화면이 파트마다 다른 색으로 그릴 때 쓴다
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
  if(fit) even(groups,more);
  const drum=o.drum!==false&&typeof o.level==='number'&&!o.ps.some(s=>s.on&&s.hand&&inst(s.id).drum)&&setDrum(groups,aim(o.level));
  if(!groups.length) throw new Error('변환할 음이 없습니다. 파트를 하나 이상 켜 주세요');
  if(groups.length>5) warn.push(`악기가 ${groups.length}종입니다. 합주는 5명까지라 모두 연주할 수 없습니다`);
  for(const g of groups) if(g.notes.length>10000) warn.push(`${inst(g.id).name}: 음 ${g.notes.length.toLocaleString()}개로 작곡 창 한도 10,000개를 넘습니다`);
  const length=groups.reduce((a,g)=>g.notes.reduce((b,n)=>Math.max(b,n.s+n.d),a),0);
  const score={ownerBytes:o.ownerBytes,author:o.author||'MIDI',author2:o.author2||o.author||'MIDI',bpm:G.bpm,beat:o.beat||m.beat,groups};
  return {score,warn,perPart,drum,stats:{folded,lost,dup,total,notes:groups.reduce((a,g)=>a+g.notes.length,0),length,bpm:G.bpm,k:G.k}};
}

/* ───────── 이미 만든 악보를 게임에 맞추기 : 음의 높이와 세기, 심벌의 길이, 드럼의 음량만 다시 적는다 ─────────
 * 악보에 적힌 음을 원곡의 음으로 보고 convert와 같은 방식으로 맞춘다. 작성 정보, 다른 악기의 음량, 효과 설정, 주법, 시각은 한 바이트도 건드리지 않는다.
 * how = {oct, fit, kept, drum}. kept: 세기는 이미 맞춰 둔 악보라, 옮긴 음이 게임에서 전과 같은 크기로 나게만 고친다
 * drum: false 그대로, 숫자 원곡에서 드럼이 나머지보다 얼마나 큰지(dB), true 원곡을 모름. 드럼의 음량이 다른 악기와 다르면 귀로 들으며 정해 둔 것으로 보고, 원곡 대신 그때의 비율을 지킨다
 * -> {bytes, changed, rows:[{id, move: 옮긴 반음, stay: 한 옥타브 높게 나지만 내리지 않음, fold: 음역을 벗어나 따로 접은 음}], gone: 겹쳐서 합친 음, drum: {from, to: 드럼의 음량, hand: 정해 둔 비율을 지켰는가} 또는 null} */
function rematch(u,how={}){
  const was=decodeScore(u), p=ICE.decrypt(u.slice(4)), v=new DataView(p.buffer), from=HEAD+3; let o=from, gone=0;
  const G=was.groups.map(g=>{ const c=v.getUint16(o,true), chunks=[]; o+=2; let i=0; for(let k=0;k<c;k++){ const n=v.getUint16(o+12,true), end=o+2+v.getUint16(o,true); chunks.push({head:p.slice(o,o+14),notes:g.notes.slice(i,i+n).map((x,j)=>({...x,raw:p.slice(o+14+j*20,o+34+j*20)})),rest:p.slice(o+14+n*20,end)}); i+=n; o=end; } return {id:g.id,chunks,notes:chunks.flatMap(x=>x.notes)}; });
  const tail=p.slice(o), up=how.fit?lift(G.filter(g=>!inst(g.id)?.drum).flatMap(g=>g.notes.map(n=>n.v))):0, rows=[];
  for(const g of G){ const I=inst(g.id); if(!I||!g.notes.length) continue; const row={id:g.id,move:0,stay:false,fold:0}; rows.push(row); let tidy=false; for(const n of g.notes) n.v0=n.v;
    if(how.oct&&I.up){ row.move=bestShift(g.notes.map(n=>({n:n.p-I.up,a:n.a,v:n.v,s:n.s,e:n.s+n.d})),I,up)-I.up; row.stay=row.move>=0;
      if(row.move) for(const n of g.notes){ const T=how.kept?loudOf(g.id,n.a,n.p):null; n.p+=row.move; if(n.p<I.lo||n.p>I.hi){ row.fold++; tidy=true; while(n.p<I.lo) n.p+=12; while(n.p>I.hi) n.p-=12; } const t=T&&loudOf(g.id,n.a,n.p); if(t) n.v=nearest(t,T[n.v])||n.v; } }
    if(how.fit){ even([g],up); if(I.drum) for(const n of g.notes){ const r=RING[g.id]?.[n.p]; if(r>n.d){ n.d=r; tidy=true; } } }
    // 접은 음이 다른 음과 겹치거나 길게 적은 심벌이 다음 심벌까지 이어지면 convert처럼 정리한다
    if(tidy){ const last=new Map(); for(const n of [...g.notes].sort((a,b)=>a.s-b.s||a.p-b.p||b.d-a.d)){ const q=last.get(n.p); if(q&&n.s-q.s<8){ q.v=Math.max(q.v,n.v); q.d=Math.max(q.d,n.d); n.gone=true; gone++; continue; } if(q&&q.s+q.d>n.s) q.d=n.s-q.s-Math.min(1,(n.s-q.s)/4); last.set(n.p,n); } } }
  let drum=null; const played=was.groups.filter(g=>inst(g.id)&&g.notes.length&&g.volume), D=played.filter(g=>inst(g.id).drum), top=Math.max(0,...played.filter(g=>!inst(g.id).drum).map(g=>g.volume)), hand=D.some(g=>g.volume!==top), to=how.drum===undefined||how.drum===false||!D.length||!top?null:hand?drumShare(was.groups):typeof how.drum==='number'?aim(how.drum):null;
  if(to!==null){ const w=G.map((g,i)=>({id:g.id,volume:was.groups[i].volume,notes:g.notes.filter(n=>!n.gone)})); if(setDrum(w,to)){ w.forEach((g,i)=>{ if(inst(g.id)?.drum&&g.notes.length&&was.groups[i].volume) G[i].volume=g.volume; }); const k=G.findIndex(g=>g.volume!==undefined); drum={from:was.groups[k].volume,to:G[k].volume,hand}; } }
  const out=[p.slice(0,from)], two=x=>Uint8Array.of(x&255,x>>8);
  for(const g of G){ const l=g.chunks.filter(c=>!c.notes.length||c.notes.some(n=>!n.gone)); out.push(two(l.length));
    for(const c of l){ const k=c.notes.filter(n=>!n.gone), h=c.head.slice(), size=12+k.length*20+c.rest.length; h.set(two(size),0); h.set(two(k.length),12); if(g.volume!==undefined) h[3]=g.volume; out.push(h); for(const n of k){ const b=n.raw.slice(), d=new DataView(b.buffer); b[0]=n.p; b[2]=n.v; b[3]=n.v2===n.v0?n.v:n.v2; if(n.d!==d.getFloat64(12,true)) d.setFloat64(12,n.d,true); out.push(b); } out.push(c.rest); } }
  let end=tail; if(gone){ let k=tail.length; while(k>1&&!tail[k-1]) k--; end=tail.slice(0,k); } out.push(end);      // 끝의 빈 칸은 8바이트에 맞추느라 채운 것이다
  const len=Math.ceil(out.reduce((a,x)=>a+x.length,0)/8)*8, q=new Uint8Array(len); let at=0; for(const x of out){ q.set(x,at); at+=x.length; }
  const f=new Uint8Array(len+4); f.set(u.slice(0,4),0); f.set(ICE.encrypt(q),4);
  // 저장하기 전 자가검사 : 다시 풀어서 바꾼 칸 말고는 모두 같은지, 바꾼 음이 뜻한 대로인지 본다
  const b=decodeScore(f), same=(x,y,vol=x.volume)=>x.id===y.id&&y.volume===vol; let ok=p.slice(0,from).every((x,i)=>x===q[i])&&b.groups.length===G.length&&b.tail[0]===tail[0];
  G.forEach((g,i)=>{ const h=b.groups[i], k=g.notes.filter(n=>!n.gone), I=inst(g.id); ok=ok&&same(was.groups[i],h,g.volume)&&h.notes.length===k.length&&k.every((n,j)=>{ const m=h.notes[j]; return m.p===n.p&&m.v===n.v&&m.a===n.a&&m.s===n.s&&m.d===n.d&&(n.v===n.v0||(n.v>=1&&n.v<=127))&&(!I||n.p===n.raw[0]||(n.p>=I.lo&&n.p<=I.hi)); }); });      // 원래부터 세기가 0인 음은 그대로 둔다
  if(!ok) throw new Error('자가검사에 실패해 바꾸지 않았습니다');
  return {bytes:f,changed:!sameBytes(u,f),rows,gone,drum}; }

/* ───────── 어느 노래로 만든 악보인가 : 드럼을 친 때와 종류를 견준다 ─────────
 * 곡 이름을 바꾼 악보도 찾는다. 변환해 둔 48곡과 악보 43개에서 제 노래는 0.84 이상, 다른 노래는 0.65 이하로 겹쳤다 */
const SURE=.75, inTime=l=>l.sort((a,b)=>a[0]-b[0]);
/* 드럼을 친 때(ms)와 드럼 세트의 건반. 악보(decodeScore)나 MIDI(parseMidi)에서 */
const hitsOf=x=>inTime(x.groups?x.groups.filter(g=>g.id===13).flatMap(g=>g.notes.map(n=>[n.s,n.p])):x.parts.filter(P=>P.drum).flatMap(P=>P.notes.map(n=>[x.toMs(n.s),drumNote(n.n,13)])).filter(h=>h[1]!==null));
/* 변환해 둔 노래들의 드럼: [{bpm, hits: [[ms, GM 건반], ...], ...}] -> 건반을 드럼 세트의 것으로 바꾼다. 드럼이 몇 번 없는 노래는 뺀다 */
const drumList=l=>l.map(r=>({...r,hits:inTime(r.hits.map(([t,n])=>[t,drumNote(n,13)]).filter(h=>h[1]!==null))})).filter(r=>r.hits.length>=20);
/* hits와 가장 많이 겹치는 노래. 못 찾으면 null. bpm: 악보의 빠르기. 게임의 BPM은 정수라 시각이 조금 늘거나 줄어 있다 */
function whose(hits,songs,bpm){
  if(hits.length<20) return null; const span=l=>l[l.length-1][0]-l[0][0], long=span(hits), step=Math.max(1,Math.floor(hits.length/120)), pick=hits.filter((x,i)=>i%step===0); let best=null, top=SURE;
  for(const r of songs){ let f=bpm?r.bpm/bpm:1; while(f>Math.SQRT2) f/=2; while(f<Math.SQRT1_2) f*=2; const s=long/span(r.hits), close=k=>Math.abs(s/k-1)<.12; if(!close(f)&&!close(1)) continue;      // f: 노래의 시각에 곱할 값. 처음과 끝의 사이도 그만큼이어야 한다
    for(const k of new Set([f,1,s].map(x=>+x.toFixed(6)))){ if(!close(k)) continue; const by=new Map(), V=new Uint16Array(12002); for(const [t,p] of r.hits){ if(!by.has(p)) by.set(p,[]); by.get(p).push(t*k); }
      for(const [t,p] of pick) for(const y of by.get(p)||[]){ const q=Math.round((t-y)/10)+6000; if(q>0&&q<12001) V[q]++; }      // 시작이 얼마나 어긋났는지(1분까지) 음마다 표를 던져 가장 많은 것을 고른다
      let most=0,off=0; for(let q=1;q<12001;q++){ const c=V[q-1]+V[q]+V[q+1]; if(c>most){ most=c; off=(q-6000)*10; } }
      let hit=0; const seen=new Map(); for(const [t,p] of hits){ const l=by.get(p); if(!l) continue; let i=seen.get(p)||0; while(i<l.length&&l[i]+off<t-25) i++; if(i<l.length&&l[i]+off<=t+25){ hit++; i++; } seen.set(p,i); }
      const like=2*hit/(hits.length+r.hits.length); if(like>top){ top=like; best=r; } } }
  return best; }
/* 악보의 음을 짧은 글로 간추린다. 게임에 맞춘 악보를 알아보는 데 쓴다: 이름이나 작성자를 바꿔도 같다 */
function printOf(u){ let a=0x811c9dc5, b=5381; for(const g of decodeScore(u).groups) for(const n of g.notes) for(const x of [g.id,n.p,n.v,Math.round(n.s)&255]){ a=Math.imul(a^x,0x01000193)>>>0; b=(Math.imul(b,33)+x)>>>0; } return a.toString(36)+b.toString(36); }
/* 세기를 이미 맞췄거나 게임에서 직접 만든 악보로 보이는가. 맞춘 악보는 소리가 바뀌는 경계의 세기에 음이 몰리고(대부분 26~80%), 직접 만든 악보는 세기가 거의 100이다.
 * 이 변환기가 전에 만든 악보는 많아야 11%였다(변환해 둔 52곡) */
const EDGE={17:[99,100,120,121],13:[99,100,120,121],10:[99,100,120,121],19:[59,60,99,100,120,121],16:[120,121],39:[70,71,110,111],40:[70,71,110,111]};
function looksMade(u){ let n=0,k=0; for(const g of decodeScore(u).groups){ const E=EDGE[g.id]||[100]; for(const x of g.notes){ n++; if(E.includes(x.v)) k++; } } return n>0&&k/n>.17; }

/* 저장 직전 자가검사 : 다시 풀어서 한 음씩 비교 */
function build(score){
  for(const g of score.groups){ const I=inst(g.id); for(const n of g.notes) if(!(n.p>=I.lo&&n.p<=I.hi&&n.v>=1&&n.v<=127&&n.s>=0&&n.d>0&&isFinite(n.s+n.d))) throw new Error('잘못된 음이 있어 저장을 멈췄습니다'); }
  const f=encodeScore(score), b=decodeScore(f); let ok=b.bpm===score.bpm&&b.beat===score.beat&&b.groups.length===score.groups.length;
  score.groups.forEach((g,i)=>{ const h=b.groups[i]; ok=ok&&h.id===g.id&&h.volume===g.volume&&h.notes.length===g.notes.length&&g.notes.every((n,j)=>{ const q=h.notes[j]; return q.p===n.p&&q.a===n.a&&q.v===n.v&&q.s===n.s&&q.d===n.d; }); });
  if(!ok) throw new Error('자가검사에 실패해 저장하지 않았습니다'); return f; }

function safeName(s){ s=s.normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f]/g,' ').replace(/\s+/g,' ').trim().slice(0,60).replace(/[. ]+$/,''); if(!s||/^(con|prn|aux|nul|com\d|lpt\d|tempfile)$/i.test(s)) s='곡 '+(s||'이름 없음'); return s; }
/* ───────── 형식 바꾸기 ─────────
 * 음을 하나도 잃지 않는 방향만 바꾼다: 검은사막 악보 <-> MIDI, MML(마비노기, 메이플스토리2) <-> MIDI, 마비노기 <-> 메이플스토리2.
 *   openSwap(이름, 내용, opt)   무엇인지 알아본다 -> { kind: 'bdo' | 'mml' | 'midi', ... }. opt는 parseMml과 같다
 *   scoreMidi, mmlMidi          MIDI로     mabiText  마비노기에 붙여 넣을 글로     ms2Files  메이플스토리2의 파일로. 뒤의 둘은 다른 데서 온 MIDI도 받는다
 * 만든 것은 곧바로 다시 읽어 견주고, 하나라도 다르면 까닭을 적은 오류를 던진다.
 * 여기서 만든 MIDI에는 원래 파일을 통째로 넣어 둔다(seal). 음과 빠르기가 그대로면 원래 파일을 꺼내 주고, 다른 프로그램에서 고쳤으면 꺼내지 않는다. */
const SEAL=[125,83,87,65,80], toB64=u=>{ let s=''; for(let i=0;i<u.length;i+=8192) s+=String.fromCharCode(...u.subarray(i,i+8192)); return btoa(s); }, fromB64=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const hash=s=>{ let a=0xdeadbeef, b=0x41c6ce57; for(let i=0;i<s.length;i++){ const c=s.charCodeAt(i); a=Math.imul(a^c,2654435761); b=Math.imul(b^c,1597334677); } return (a>>>0).toString(36)+(b>>>0).toString(36); };
const sumOf=m=>hash(JSON.stringify([m.ppq,m.tempos.map(x=>[x.t,x.us]),m.parts.map(P=>[P.drum?-1:P.prog,P.notes.map(n=>[n.n,n.v,n.s,n.e])])]));      // 음과 빠르기의 지문
/* tracks: [{name, ch, prog, drum, vol, notes: [{n,v,s,e}]}], tempos: [[틱, 마이크로초]], sig: [박자, 단위], seal: 넣어 둘 것 */
function writeMidi({ppq,tempos,sig,title,tracks,seal}){
  const be=(x,n)=>Array.from({length:n},(_,i)=>Math.floor(x/256**(n-1-i))&255), vlq=x=>{ const o=[x&127]; while((x=Math.floor(x/128))) o.unshift((x&127)|128); return o; }, meta=(k,d)=>[255,k,...vlq(d.length),...d], text=s=>[...new TextEncoder().encode(s)], out=[];
  const chunk=(id,d)=>{ for(const x of [...text(id),...be(d.length,4)]) out.push(x); for(const x of d) out.push(x); }, track=ev=>{ ev.sort((a,b)=>a[0]-b[0]||a[1]-b[1]); const d=[]; let at=0; for(const [t,,b] of ev){ for(const x of vlq(t-at)) d.push(x); for(const x of b) d.push(x); at=t; } d.push(0,255,47,0); chunk('MTrk',d); };
  chunk('MThd',[0,1,...be(tracks.length+1,2),...be(ppq,2)]); const head=[[0,0,meta(3,text(title||''))],[0,0,meta(88,[sig[0],Math.log2(sig[1]),24,8])],...tempos.map(([t,us])=>[t,0,meta(81,be(us,3))])];
  if(seal){ const s=JSON.stringify(seal).replace(/[\u0080-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0')); for(let i=0;i<s.length;i+=6000) head.push([0,1,meta(127,[...SEAL,...text(s.slice(i,i+6000))])]); } track(head);      // 한 덩이가 너무 크면 못 읽는 프로그램이 있어 나눠 넣는다
  for(const T of tracks){ const c=T.ch, ev=[[0,0,meta(3,text(T.name))]]; if(!T.drum) ev.push([0,1,[192|c,T.prog]]); if(T.vol!==undefined) ev.push([0,1,[176|c,7,T.vol]]); for(const n of T.notes) ev.push([n.s,3,[144|c,n.n,n.v]],[n.e,2,[128|c,n.n,0]]); track(ev); }
  return Uint8Array.from(out); }
function readSeal(u){ let s=''; for(let i=0;i+8<u.length;i++) if(u[i]===255&&u[i+1]===127){ let o=i+2, n=0, b; do{ b=u[o++]; n=n*128+(b&127); }while(b&128&&o<u.length); if(SEAL.every((x,k)=>u[o+k]===x)){ for(let k=o+5;k<o+n;k++) s+=String.fromCharCode(u[k]); i=o+n-1; } } try{ return s?JSON.parse(s):null; }catch{ return null; } }
/* 적은 트랙이 다시 읽은 것과 같은가. 같으면 음 수, 다르면 오류 */
function sameTracks(tracks,m){ const key=l=>l.map(n=>`${n.s} ${n.n} ${n.v} ${n.e}`).sort().join(); let all=0; tracks.forEach((T,i)=>{ const P=m.parts.filter(P=>P.track===i+1); if(key(P.flatMap(P=>P.notes))!==key(T.notes)) throw new Error(`${T.name}: 다시 읽어 보니 달라서 저장하지 않았습니다`); all+=T.notes.length; }); return all; }
/* 원래 파일을 넣은 MIDI를 만들고, 음이 그대로인지와 원래 파일이 그대로 나오는지 본다 */
function sealed(spec,from,name,u,opt){ const sum=sumOf(parseMidi(writeMidi(spec))), file=writeMidi({...spec,seal:{v:1,from,name,sum,...(opt&&{opt}),file:toB64(u)}}), back=openSwap(name,file), notes=sameTracks(spec.tracks,back.m); if(!back.same||!sameBytes(back.inner.u,u)) throw new Error('다시 읽어 보니 원래 파일과 달라서 저장하지 않았습니다'); return {file,notes}; }

/* 검은사막 악기와 드럼 건반 -> General MIDI. gmToGame과 drumNote의 반대라서, 이 MIDI를 "악보 만들기"에 넣으면 같은 악기가 된다 */
const GM_OF={17:0,16:46,18:40,10:25,15:43,11:73,39:71,40:60,19:12,14:33,36:27,37:29,38:30,20:16,24:88,28:80,32:81,7:0,6:46,8:40,0:24,1:73,2:74}, GM_KEY={13:{48:36,49:37,50:38,51:39,52:40,53:41,54:42,55:43,56:44,57:45,58:46,59:47,60:50,61:49,62:51,63:27,64:29},4:{77:36,60:38,73:42,79:49,74:51,72:45,65:50},5:{60:49,65:51,71:42}};
function scoreMidi(u,name){
  const s=decodeScore(u), ppq=9600, us=Math.round(60e6/s.bpm), tick=ms=>Math.max(0,Math.round(ms*1000*ppq/us)), tracks=[]; let ch=0;
  for(const g of s.groups) if(g.notes.length){ const I=inst(g.id), drum=!!I?.drum, c=drum?9:(x=>x<9?x:x+1)(ch++%15), by=new Map();
    for(const n of [...g.notes].sort((a,b)=>a.s-b.s||a.p-b.p)){ const x={n:Math.min(127,drum?GM_KEY[g.id]?.[n.p]??n.p:n.p+(I?.up||0)),v:Math.max(1,Math.min(127,n.v)),s:tick(n.s),e:0}; x.e=Math.max(x.s+1,tick(n.s+n.d)); const L=by.get(n.a)||by.set(n.a,[]).get(n.a); let k=L.findIndex(l=>(l.end[x.n]||0)<=x.s); if(k<0){ k=L.length; L.push({end:{},notes:[]}); } L[k].end[x.n]=x.e; L[k].notes.push(x); }      // 같은 건반이 겹치면 MIDI에서 끝을 가를 수 없어 트랙을 나눈다
    for(const [a,L] of by) L.forEach((l,k)=>tracks.push({name:[I?.name||`${g.id}번 악기`,a!==99&&a!==(I?.arts[0]??0)?`(${ARTS[a]||`주법 ${a}`})`:'',k?`(겹친 음 ${k})`:''].filter(Boolean).join(' '),ch:c,drum,prog:GM_OF[g.id]??0,vol:Math.round(Math.min(100,g.volume)*1.27),notes:l.notes})); }
  if(!tracks.length) throw new Error('음이 없는 악보입니다'); return sealed({ppq,tempos:[[0,us]],sig:s.beat===6?[6,8]:[s.beat||4,4],title:name,tracks},'bdo',name,u); }
function mmlMidi(x){ const m=parseMusic(x.u,{...x.opt,plain:true}); return sealed({ppq:m.ppq,tempos:m.tempos.map(t=>[t.t,t.us]),sig:[m.sig.n,m.sig.d],title:m.title||x.name.replace(/\.\w+$/,''),tracks:m.parts.map(P=>({name:P.name,ch:P.ch,prog:P.prog,drum:P.drum,notes:P.notes.map(({n,v,s,e})=>({n,v,s,e}))}))},'mml',x.name,x.u,x.opt); }

/* 길이(틱)를 MML로 적을 수 있는 길이들의 합으로: [글, ...]. 적을 수 없으면 null. 게임은 64분음표까지 받는다 */
const SPANS=(()=>{ const l=new Map(); for(let d=1;d<=64;d++) for(const [k,x] of [[Math.floor(WHOLE/d),`${d}`],[Math.floor(WHOLE/d)*3>>1,`${d}.`]]) if(!l.has(k)||l.get(k).length>x.length) l.set(k,x); const best=[[]]; for(let t=1;t<WHOLE*4;t++){ let b=null; for(const [k,x] of l) if(k<=t&&best[t-k]&&(!b||best[t-k].length+1<b.length)) b=[x,...best[t-k]]; best[t]=b; } return best; })();
const span=t=>{ const l=[]; while(t>=WHOLE*4){ l.push('1.'); t-=WHOLE*1.5; } const b=SPANS[t]; return b&&[...l,...b]; }, NAMES=['c','c+','d','d+','e','f','f+','g','g+','a','a+','b'];
/* 음들(겹치지 않고 차례대로, v는 0~15) -> MML. 길이(l)와 옥타브 기호를 가장 짧게 고른다 */
function writePart(notes){
  const tok=[]; let t=0, o=4, v=8; for(const n of notes){ for(const x of span(n.s-t)) tok.push(['','r',x]); let pre=''; if(n.v!==v) pre=`v${v=n.v}`; const k=Math.max(0,Math.floor(n.n/12)), d=k-o; pre+=Math.abs(d)>2?`o${k}`:(d<0?'<':'>').repeat(Math.abs(d)); o=k; span(n.e-n.s).forEach((x,i)=>tok.push([i?'&':pre,NAMES[n.n-k*12],x])); t=n.e; }
  const S=[...new Set(['4',...tok.map(x=>x[2])])], from=[]; let c=S.map(x=>x==='4'?0:Infinity); tok.forEach(([,,x],i)=>{ const y=S.indexOf(x), b=c.indexOf(Math.min(...c)), now=c.map((z,k)=>z+(k===y?0:x.length)), turn=c[b]+1+x.length; from[i]=turn<now[y]?b:-1; if(from[i]>=0) now[y]=turn; c=now; });      // c: 지금의 l이 그것일 때까지 가장 짧은 글자 수
  let k=c.indexOf(Math.min(...c)); const l=[]; for(let i=tok.length-1;i>=0;i--){ const y=S.indexOf(tok[i][2]); l[i]=k===y; if(k===y&&from[i]>=0){ l[i]='l'; k=from[i]; } } return tok.map(([pre,x,len],i)=>(l[i]==='l'?pre.startsWith('&')?`&l${len}`:`l${len}${pre}`:pre)+x+(l[i]?'':len)).join(''); }
const SPLIT='빠르기가 아주 짧은 음의 가운데서 바뀌어 적을 수 없습니다';
/* 파트의 글에서 빠르기를 모두 빼고 G([[틱, 빠르기]])를 제자리에 넣는다. 다른 것은 적힌 그대로 둔다. 음 가운데서 바뀌면 음을 나눠 잇는다 */
function weave(x,G){
  let L=WHOLE/4, dotted=false, t=0, o=4, out=''; const wait=[...G], ticks=(d,dot)=>{ const k=+d?Math.floor(WHOLE/d):L; return dot||(!+d&&dotted)?k+(k>>1):k; }, due=()=>{ while(wait.length&&wait[0][0]<=t) out+=`t${wait.shift()[1]}`; };
  for(const [all,c,sign,d1,p1,r,d2,p2,n,p3,l,d4,p4,k,num,mark] of x.matchAll(/([a-g])([+#-]?)(\d*)(\.*)|(r)(\d*)(\.*)|n(\d+)(\.*)|(l)(\d*)(\.*)|([otv])(\d+)|([<>&])/gi)){
    if(l){ if(+d4) L=Math.floor(WHOLE/d4); if(+d4||p4) dotted=!!p4; out+=all; } else if(mark){ if(mark==='<') o=Math.max(0,o-1); else if(mark==='>') o=Math.min(8,o+1); out+=all; } else if(k){ if(/t/i.test(k)) continue; if(/o/i.test(k)) o=Math.min(9,+num); out+=all; }
    else { const len=c?ticks(d1,p1):r?ticks(d2,p2):ticks('',p3); due(); if(!wait.length||wait[0][0]>=t+len){ out+=all; t+=len; continue; }
      const end=t+len, name=c?c+sign:r?'r':NAMES[n%12]; if(n) out+=`o${Math.floor(n/12)}`; while(t<end){ const to=wait.length&&wait[0][0]<end?wait[0][0]:end, l=span(to-t); if(!l) throw new Error(SPLIT); out+=l.map(y=>name+y).join(r?'':'&'); t=to; if(t<end){ if(!r) out+='&'; due(); } } if(n) out+=`o${o}`; } }
  return out; }
/* 바뀌는 빠르기만 [[틱, 빠르기]]. end 뒤에 바뀌는 것은 들리지 않는다 */
const paceOf=(T,end)=>{ let was=120; return [...T].sort((a,b)=>a[0]-b[0]).filter(([t,b])=>t<end&&b!==was&&(was=b,true)); };
/* MML로 옮길 것: { blocks: [{name, parts: 파트의 글}], pace: [[틱, 빠르기]] }. to: 'pc' | 'mobile' | 'ms2' */
function mmlOf(x,to){
  if(x.kind==='made') return x.M;      // 위의 "MML 만들기"가 만든 것
  if(x.kind==='midi') return midiMml(x.m,to); const {m}=x; if(m.mmls.some(S=>S.wide)) throw new Error('세기를 127까지 적는 다른 게임의 MML이라 마비노기의 16단계로 옮기면 손실이 생깁니다');
  const clean=(p,i,S)=>{ const d=S.from?.[i===3?1:0]||0, l=d?span(d):[]; if(!l) throw new Error(`${S.name}: 늦게 시작하는 만큼을 쉼표로 적을 수 없습니다`); return p&&l.map(y=>'r'+y).join('')+[...p.matchAll(/[a-g][+#-]?\d*\.*|r\d*\.*|n\d+\.*|l\d*\.*|[otv]\d+|[<>&]/gi)].map(y=>y[0]).join(''); };
  return {blocks:m.mmls.map(S=>({name:S.name,inst:S.inst,words:S.words,song:S.song===3||(S.how==='four'&&m.game==='pc'&&S.parts.length===4),parts:S.parts.map((p,i)=>clean(p,i,S))})),pace:m.pace}; }
/* 다른 데서 온 MIDI를 MML로. 한 가지라도 그대로 적을 수 없으면 적을 수 없는 것들(why)을 모두 적어 오류를 던진다 */
function midiMml(m,to){
  const why=[], all=m.parts.flatMap(P=>P.notes), top=all.reduce((a,n)=>Math.max(a,n.v),0), q=m.ppq/96; let unit=0; for(let k=15;k>0&&!unit;k--) if(all.every(n=>Math.abs(n.v*k/top-Math.round(n.v*k/top))<1e-6)) unit=top/k;
  if(!unit) why.push(`세기 ${new Set(all.map(n=>n.v)).size}가지(MML은 16단계)`); if(m.bent) why.push('음 휘기(피치벤드)'); if(m.pedal) why.push('페달'); if(all.some(n=>n.g!==1)||new Set(m.parts.map(P=>P.lvl)).size>1) why.push('파트마다 다르거나 도중에 바뀌는 음량');
  const pace=m.tempos.map(x=>[x.t/q,Math.round(60e6/x.us),x.us]), bad=pace.find(([t,b,us])=>Math.abs(60e6/b-us)>1||b<32||b>255); if(bad) why.push(`빠르기 ${+(60e6/bad[2]).toFixed(2)}(MML은 32~255의 정수)`);
  const off=all.filter(n=>n.s%q||n.e%q).length; if(off) why.push(`박자 눈금에 맞지 않는 음 ${off.toLocaleString()}개`); let lost=0, hits=new Set();
  const blocks=[]; for(const P of [...m.parts].sort((a,b)=>a.track-b.track)){ const I=P.drum?KIT:MML_INST.find(I=>I.gm===P.prog&&!I.song), name=P.drum?'드럼':I?.name||`${GM_NAMES[P.prog]} GM${P.prog}`, lanes=[];
    for(const n of [...P.notes].sort((a,b)=>a.s-b.s||b.n-a.n)){ const key=n.n-12; let k=key; if(P.drum){ k=+Object.keys(MABI_DRUM).find(x=>MABI_DRUM[x]===n.n&&x!=='38'); if(!k){ hits.add(n.n); k=0; } } else if(to!=='ms2'&&I){ k=[key,key-12,key-24,key+12,key+24].find(x=>x>=0&&tone(I,x,to==='pc')===key)??-1; } if(k<0||k>107) lost++; const x={n:k,v:Math.round(n.v/(unit||1)),s:n.s/q,e:n.e/q}; let L=lanes.find(l=>l.at(-1).e<=x.s); if(!L) lanes.push(L=[]); L.push(x); }
    const b=blocks.find(b=>b.name===name); if(b) b.lanes.push(...lanes); else blocks.push({name,inst:I,lanes}); }      // 악기가 같은 트랙은 한데 모은다. 한 사람이 맡을 수를 넘으면 players가 나눈다
  if(hits.size) why.push(`마비노기 드럼에 없는 소리 ${hits.size}가지`); if(lost) why.push(`적을 수 있는 높이를 벗어난 음 ${lost.toLocaleString()}개`);
  if(!why.length&&blocks.some(b=>b.lanes.some(l=>l.some((n,i)=>!span(n.e-n.s)||!span(n.s-(i?l[i-1].e:0)))))) why.push('64분음표보다 짧은 음이나 쉼');
  if(why.length) throw Object.assign(new Error(why.join(', ')),{why}); return {blocks:blocks.map(({name,inst,lanes})=>({name,inst,parts:lanes.map(writePart)})),pace:pace.map(([t,b])=>[t,b])}; }
const KIT=MML_INST.find(I=>I.drum===0);
/* 한 사람이 맡을 만큼씩(per) 나눈다 -> [{name, parts}]. 나눌 필요가 없으면 적힌 자리 그대로 둔다. 파트마다 악기가 다르면 악기마다 한 사람이다(모바일은 한 장을 여럿이 나눠 칠 수 있다) */
function players(M,per,pc){
  const list=[]; let nth=0; for(const b of M.blocks){
    const own=b.name&&!/^(악보|채널) \d+$/.test(b.name)?b.name:'', I=b.inst, L=named(own)[0]?.I, who=I&&(!L||L.gm!==I.gm||L.drum!==I.drum)?[I.name,own].filter(Boolean).join(' '):own, used=b.parts.filter(Boolean), many=new Set(b.words?.filter((w,i)=>b.parts[i])).size>1;
    const sets=!many?[[who,b.parts]]:!pc&&(used.length>3||M.made)&&used.length<=per?[['',b.parts,b.words]]:[...new Set(b.words)].map(w=>[w||who,b.parts.filter((p,i)=>p&&b.words[i]===w)]).filter(x=>x[1].length);
    for(const [name,parts,words] of sets){ const keep=parts.length<=per||(pc&&b.song), full=keep?[parts]:parts.filter(Boolean).reduce((l,p)=>(l.at(-1)?.length<per?l.at(-1).push(p):l.push([p]),l),[]);
      full.forEach((parts,i)=>{ if(parts.some(p=>mmlPart(p).notes.length)) list.push({name:name?full.length>1?`${name}${/\d$/.test(name)?'-':' '}${i+1}`:name:'',parts,words}); }); } }
  if(list.length>1) for(const b of list) if(!b.name&&!b.words) b.name=`연주자 ${++nth}`;
  for(const b of [...list]){ const twin=list.filter(x=>x.name===b.name&&!x.words); if(b.name&&twin.length>1) twin.forEach((x,i)=>{ x.name+=`${/\d$/.test(x.name)?'-':' '}${i+1}`; }); } return list; }      // 이름이 같으면 번호를 붙인다
const sameMml=(a,b)=>{ const key=l=>l.map(p=>mmlPart(p).notes.map(n=>`${n.n} ${n.v} ${n.s} ${n.e}`).join()).filter(Boolean).sort(), A=key(a), B=key(b); if(A.length!==B.length||A.some((x,i)=>x!==B[i])) throw new Error('다시 읽어 보니 음이 달라서 저장하지 않았습니다'); return a.reduce((n,p)=>n+mmlPart(p).notes.length,0); };
/* 한 사람의 파트들에 적힌 빠르기. 먼저 적힌 것이 이긴다 */
const paceIn=(parts,end)=>{ const T=new Map(); for(const p of parts) for(const [t,v] of mmlPart(p).tempos) if(!T.has(t)) T.set(t,v); return JSON.stringify(paceOf(T,end)); }, endOf=parts=>Math.max(...parts.map(p=>mmlPart(p).end));
const inRange=(M,max,what)=>{ const x=M.pace.find(([,b])=>b<32||b>max); if(x) throw new Error(`빠르기 ${x[1]}은 ${what}에 적을 수 없습니다(32~${max})`); };
/* 마비노기에 붙여 넣을 글. game: 'pc'(한 사람이 3파트) | 'mobile'(6파트) -> { list: [{name, code, size: 파트마다 글자 수}], text: 모두 적은 글, notes }.
 * PC판은 한 장에 적을 수 있는 글자 수가 있어, 넘으면 자브키엘의 악보집에 차례대로 넣을 여러 장으로 나눈다(글을 그대로 자른다) */
function mabiText(x,game){
  const pc=game==='pc', M=mmlOf(x,game); if(pc&&!(x.kind==='mml'&&x.m.game==='pc'&&x.m.mmls.every(S=>S.how!=='ms2'))) inRange(M,255,'마비노기 PC판'); const list=[], P=players(M,pc?3:6,pc);
  for(const b of P){ const end=endOf(b.parts), want=paceOf(M.pace,end), same=()=>paceIn(b.parts,end)===JSON.stringify(want);
    if(!same()){      // 빠르기가 다른 사람의 악보에만 적혀 있었거나 MIDI에서 온 것. 어느 파트에 적어도 되므로 마침 그때 음이 시작하는 파트에 적는다
      const at=b.parts.map(p=>new Set(mmlPart(p).at)), G=b.parts.map(()=>[]), fits=(i,e)=>{ try{ return paceIn([weave(b.parts[i],[e])],end)!=='[]'; }catch{ return false; } };
      for(const e of want){ let k=at.findIndex(a=>a.has(e[0])); if(k<0) k=b.parts.findIndex((p,i)=>p&&fits(i,e)); if(k<0) throw new Error(SPLIT); G[k].push(e); } b.parts=b.parts.map((p,i)=>p&&weave(p,G[i])); if(!same()) throw new Error('다시 읽어 보니 빠르기가 달라서 저장하지 않았습니다'); }
    const size=b.parts.length>3?[1200,800,500,1200]:GAMES.pc.page, n=pc?Math.max(1,...b.parts.map((p,i)=>Math.ceil(p.length/size[i]))):1;
    for(let k=0;k<n;k++){ const parts=n>1?b.parts.map((p,i)=>p.slice(k*size[i],(k+1)*size[i])):b.parts; if(n>1&&!parts[0]) parts[0]='<>'; list.push({name:(b.name+(n>1?` (${k+1}/${n})`:'')).trim(),words:b.words,code:`MML@${parts.join(',').replace(/,+$/,'')};`,size:parts.map(p=>p.length)}); } }
  const notes=sameMml(M.blocks.flatMap(b=>b.parts),P.flatMap(b=>b.parts)), body=list.map(b=>`${b.name||b.words?`[${b.words?.filter(Boolean).join(', ')||b.name}]\n`:''}${b.code}\n`).join('\n'), key=(m,q)=>m.parts.flatMap(P=>P.notes.map(n=>`${n.n} ${n.s/q} ${n.e/q}`)).sort().join();
  /* 모두 적은 글을 여기에 다시 넣어도 같은 악보가 되는가. 곡 이름 속의 말을 악기로 알아들으면 곡 이름을 뺀다 */
  const want=x.want||(x.kind==='midi'?key(x.m,x.m.ppq/96):key(parseMusic(x.u,{...x.opt,game}),1)), title=x.title||x.m.title||x.name.replace(/\.\w+$/,''), text=[`${title}${pc?'':' (마비노기 모바일)'}\n\n${body}`,pc?body:`마비노기 모바일\n\n${body}`].find(t=>key(parseMml(t,{game}),1)===want); if(!text) throw new Error('다시 읽어 보니 음이 달라서 저장하지 않았습니다');
  return {list,text,notes}; }
/* 메이플스토리2의 파일. 한 사람이 10파트이고, 빠르기는 모든 파트에 적어야 한다. song: 파일 이름 -> { files: [{name, text, size}], notes } */
function ms2Files(x,song=safeName(x.name.replace(/\.\w+$/,''))){
  const M=mmlOf(x,'ms2'); inRange(M,255,'메이플스토리2'); const P=players(M,10), text=l=>`<?xml version="1.0" encoding="utf-8"?>\n<ms2>\n${Array.from({length:10},(_,i)=>i?`\t<chord index="${i}"><![CDATA[${l[i]||''}]]></chord>`:`\t<melody><![CDATA[${l[0]}]]></melody>`).join('\n')}\n</ms2>\n`;
  const files=P.map((b,k)=>{ const parts=b.parts.filter(p=>mmlPart(p).notes.length).map(p=>{ const end=mmlPart(p).end, G=paceOf(M.pace,end), y=paceIn([p],end)===JSON.stringify(G)?p:weave(p,G); if(paceIn([y],end)!==JSON.stringify(G)) throw new Error('다시 읽어 보니 빠르기가 달라서 저장하지 않았습니다'); return y; }); return {name:`${song}${P.length>1?`.part${k+1}-${safeName(b.name)}`:''}.ms2mml`,who:b.name,text:text(parts),size:parts.reduce((a,p)=>a+p.length,0)}; });
  return {files,notes:sameMml(M.blocks.flatMap(b=>b.parts),files.flatMap(f=>mmlScores(f.text).list.flatMap(S=>S.parts)))}; }
/* ───────── MML 만들기 ─────────
 * MIDI를 마비노기나 메이플스토리2의 악보로 옮겨 적는다. 한 줄에는 한 음씩만 적을 수 있고 한 사람이 맡는 줄 수(per)가 정해져 있어서, 줄이 모자라면 덜 중요한 음을 줄이거나 뺀다.
 * 손실이 없는 방향만 하는 "형식 바꾸기"와 달리 검은사막 악보처럼 옮겨 적는 일이다. 적는 일(writePart, players, mabiText, ms2Files)은 형식 바꾸기와 함께 쓴다.
 *   mmlStart(m, game, o)   파트마다 처음 악기
 *   mmlMake(m, o)          옮겨 적기 -> { kept: 파트마다 남은 음의 수, hear: 들어 볼 MIDI(parseMidi와 같은 모양), ids: 들어 볼 때 쓸 검은사막 악기, ... }
 *   mmlText(r, game, 이름)  옮겨 적은 것을 글로 -> { list: [{name, code, size}], text, files }. 다시 읽어 견주고 다르면 오류를 던진다
 * 마비노기 PC판은 한 사람이 3줄, 모바일은 곡 전체가 6줄(합주는 한 장을 여럿이 나눠 친다), 메이플스토리2는 한 사람이 10줄이다. most: 몇 사람까지 고를 수 있게 할까, sheet: 한 장에 적을 수 있는 글자 수(줄을 모두 더해서), page: 줄마다의 글자 수(넘으면 여러 장으로 나눈다). 모바일의 한도는 알아내지 못했다 */
const GAMES={pc:{name:'마비노기 PC판',per:3,most:8,page:[1600,1200,900],inst:['류트','만돌린','우쿨렐레','하프','리라','피아노','전자 기타','바이올린','첼로','플루트','론카도라','휘슬','샬루모','튜바','실로폰','드럼','큰북','작은북','심벌즈']},
  mobile:{name:'마비노기 모바일',per:6,most:1,inst:['류트','만돌린','피아노','바이올린','플루트','샬루모','실로폰']},
  ms2:{name:'메이플스토리2',per:10,most:10,sheet:10000,inst:['피아노','기타','전자 기타','베이스 기타','하프','바이올린','첼로','플루트','클라리넷','색소폰','트럼펫','실로폰','드럼','큰북','작은북','심벌즈']}};
const HELD=/바이올린|첼로|플루트|론카도라|휘슬|샬루모|튜바|클라리넷|색소폰|트럼펫/;      // 소리가 이어지는 악기. 나머지는 치면 사라진다
const makeInst=name=>instsOf(name)[0].I;      // 이름이 가리키는 악기. 적어 둔 이름을 다시 읽어도 같은 악기가 된다
/* 드럼 건반(General MIDI) -> 마비노기 PC판 드럼의 흰 건반(MABI_DRUM의 반대. 비슷한 소리까지), 메이플스토리2의 세 타악기 */
const TO_MABI={35:29,36:29,37:36,38:33,39:36,40:35,41:31,42:45,43:31,44:47,45:31,46:43,47:40,48:41,49:48,50:41,51:52,52:48,53:53,54:45,55:50,56:53,57:48,59:52}, TO_THREE=k=>k<37||k===41||k===43?'큰북':k===42||k===44||k===46||k===49||k>50?'심벌즈':'작은북';
/* 파트마다 처음 악기. o.bass: 베이스를 피아노나 기타에, o.soft: 전기 기타를 류트나 기타로. 드럼이 없는 게임(모바일)에서는 드럼을 뺀다 */
function mmlStart(m,game,o={}){
  const G=GAMES[game], lute=game==='ms2'?'기타':'류트', pick=P=>{ const p=P.prog; if(P.drum) return '드럼'; if(p<8||(p>15&&p<24)||p>95) return '피아노'; if(p<16) return '실로폰'; if(p<26) return lute; if(p<32) return o.soft===false&&G.inst.includes('전자 기타')?'전자 기타':lute; if(p<40) return game==='ms2'?'베이스 기타':'첼로'; if(p===42||p===43) return G.inst.includes('첼로')?'첼로':'바이올린'; if(p===45||p===46) return G.inst.includes('하프')?'하프':'피아노'; if(p<56) return '바이올린'; if(p<64) return game==='ms2'?'트럼펫':game==='pc'?'튜바':'샬루모'; if(p<72) return game==='ms2'?(p<68?'색소폰':'클라리넷'):'샬루모'; if(p<80) return '플루트'; return p<88?'바이올린':'피아노'; };
  const ps=m.parts.map(P=>({on:!P.drum||G.inst.includes('드럼'),inst:pick(P),shift:0,auto:true,volume:100})), n=new Map(); ps.forEach((p,i)=>{ if(p.on&&!m.parts[i].drum&&!isBass(m.parts[i])) n.set(p.inst,(n.get(p.inst)||0)+m.parts[i].notes.length); });
  const to=o.bass===false?'':n.has('피아노')?'피아노':n.has(lute)?lute:''; ps.forEach((p,i)=>{ if(isBass(m.parts[i])&&to) p.inst=to; else if(!G.inst.includes(p.inst)) p.inst='피아노'; }); return ps; }
/* 눈금에서 얼마나 단순한 자리인가: 4분음표 0, 8분 1, 16분 2, 셋잇단 8분 3, 32분과 셋잇단 16분 4, 64분 5, 그 밖 7 */
const plainness=t=>t%96===0?0:t%48===0?1:t%24===0?2:t%32===0?3:t%12===0||t%16===0?4:t%6===0?5:7;
/* 16분음표와 셋잇단음표 자리 가까이에서 시작하는 음의 비율. 박자를 찾지 못한 곡은 0.4쯤이다(아무 데서나 시작해도 그만큼은 걸린다) */
const onGrid=(l,p)=>l.filter(t=>{ const x=((t-p)%48+48)%48; return [0,12,16,24,32,36,48].some(g=>Math.abs(x-g)<=1.5); }).length/Math.max(1,l.length);
/* 음이 시작하는 때들(틱, 오름차순)을 눈금에 맞춘다. 함께 친 음(25ms 안)은 한 자리로 모으고, 조금(tol) 안에 있는 가장 단순한 자리로 옮긴다. 글이 짧아지고 화음이 한꺼번에 울린다 -> 원래 때 -> 옮긴 때 */
function snap(times,ms,tol){
  const near=25/ms, far=40/ms, out=new Map(); let last=0, i=0;      // 첫 음도 맨 처음이거나 6틱은 쉬고 시작한다
  while(i<times.length){ let j=i+1; while(j<times.length&&times[j].t-times[j-1].t<=near&&times[j].t-times[i].t<=far) j++; let w=0, a=0; for(let k=i;k<j;k++){ w+=times[k].w; a+=times[k].t*times[k].w; } const t=w?a/w:times[i].t, r=tol/ms;
    let best=Math.round(t), top=Infinity; for(let p=Math.ceil(t-r);p<=t+r;p++){ const c=plainness(p)+4*Math.abs(p-t)/r; if(p>=0&&(p===last||p-last>=6)&&c<top){ top=c; best=p; } } if(top===Infinity) best=Math.max(0,Math.round(t)-last<3?last:Math.max(last+6,Math.round(t))); for(let k=i;k<j;k++) out.set(times[k].t,best); last=best; i=j; } return out; }
/* 한 악기의 음들(v: 세기 0~1, s와 e: 틱)을 줄 n개에 나눈다 -> [[음, ...], ...]. 줄이 모자라면 울리던 음 가운데 남은 소리가 가장 작은 것을 거기서 끝내고, 그것보다 덜 중요한 음은 뺀다.
 * 중요한 정도: 셀수록, 길수록. 함께 친 음 가운데 맨 위(가락)와 맨 아래(바탕)는 더 중요하게 본다. fade: 치면 사라지는 악기(울린 지 오래된 음은 끝내도 티가 덜 난다).
 * 비어 있는 줄이 여럿이면 바로 앞의 음과 가까운 줄에 적는다. 아직 쓰지 않은 줄은 한 옥타브 떨어진 것으로 본다(가락 하나는 한 줄에 이어 적는다) */
function spread(notes,n,ms,fade){
  const lanes=Array.from({length:n},()=>[]), far=(h,x)=>h.x?Math.abs(h.x.n-x.n):12, l=[...notes].sort((a,b)=>a.s-b.s||b.n-a.n), worth=x=>x.v**1.5*(.35+Math.min(1,(x.e-x.s)*ms/900))*x.up;
  for(let i=0;i<l.length;){ let j=i; while(j<l.length&&l[j].s===l[i].s) j++; const at=l[i].s, now=[]; for(let k=i;k<j;k++){ const twin=now.find(x=>x.n===l[k].n); if(twin){ twin.v=Math.max(twin.v,l[k].v); twin.e=Math.max(twin.e,l[k].e); (twin.with||=[]).push(l[k]); } else now.push({...l[k],from:l[k]}); } i=j;
    now.forEach((x,k)=>{ x.up=(k===0?1.6:k===now.length-1?1.3:1)*(x.lead||1); }); now.sort((a,b)=>worth(b)-worth(a)); now.length=Math.min(now.length,n);
    const held=lanes.map((L,k)=>({L,k,x:L.at(-1)})), rest=x=>x&&x.e>at?x.v**1.5*Math.min(1,(x.e-at)*ms/900)*(fade?Math.exp(-(at-x.s)*ms/1100):1)*x.up:0;      // rest: 여기서 끝내면 잃는 것
    for(const x of now){ const same=held.find(h=>h.x&&h.x.e>at&&h.x.n===x.n); let h=same||held.filter(h=>!h.x||h.x.e<=at).sort((a,b)=>far(a,x)-far(b,x))[0]; if(!h){ h=held.reduce((a,b)=>rest(b.x)<rest(a.x)?b:a,held[0]); if(!h||rest(h.x)*.8>worth(x)||(at-h.x.s)*ms<45) continue; } if(h.x&&h.x.e>at) h.x.e=at; h.L.push(x); held.splice(held.indexOf(h),1); } }
  return lanes.filter(L=>L.length); }
/* 글자 수를 줄이려고 음의 끝을 다듬는다. 다음 음까지의 사이를 음과 쉼표로 가장 짧게 적되, 원래 길이에서 멀어질수록 손해로 친다(keep이 클수록 원래 길이를 지킨다). 64분음표(6틱)보다 짧은 음과 쉼은 적을 수 없다 */
const PRICE=(()=>{ const c=[0]; for(let t=1;t<WHOLE*4;t++) c[t]=SPANS[t]?SPANS[t].reduce((a,x)=>a+1+x.length*.6,0):Infinity; return t=>t<c.length?c[t]:c[c.length-1]+Math.ceil(t/WHOLE)*1.6; })(), EASY_LENGTH=[...new Set([1,2,3,4,6,8,12,16,24,32,48,64].flatMap(d=>[Math.floor(WHOLE/d),Math.floor(WHOLE/d)*3>>1]))].sort((a,b)=>a-b);
function trim(L,keep,drum){ L.forEach((x,i)=>{ const room=i+1<L.length?L[i+1].s-x.s:Infinity, d=Math.max(6,Math.min(room,drum?Math.min(room,48):x.e-x.s)); let best=room===Infinity?d:room, top=Infinity; for(const y of [...EASY_LENGTH,d,room]){ if(y<6||y>room||(room-y>0&&room-y<6)) continue; const c=PRICE(y)+(room===Infinity?0:PRICE(room-y))+keep*Math.abs(Math.log(y/d)); if(c<top){ top=c; best=y; } } x.e=x.s+best; }); return L; }
/* 옮겨 적는다. o: { game, ps: [{on, inst, shift, auto, volume}], solo: 한 악기로 모을 때 그 이름, people: 몇 사람까지, bpm, transpose, vel, pedal, trim, tol: 눈금에 맞추는 정도(ms) } */
function mmlMake(m,o){
  const G=GAMES[o.game], pc=o.game==='pc', warn=[]; let b=o.bpm||m.bpm, k=1; while(b>255){ b/=2; k/=2; } while(b<32){ b*=2; k*=2; } const bpm=Math.round(b), q=m.ppq/96/k, ms=60000/bpm/96, bar=96*(o.beat===6?3:o.beat||4)*k, off=o.trim?Math.floor(m.first/q/bar)*bar:0;      // ms: 한 틱의 길이
  const parts=m.parts.map((P,i)=>{ const p=o.ps[i]; if(!p.on||(P.drum&&(o.solo||!G.inst.includes('드럼')))) return null; const inst=o.solo||p.inst, I=makeInst(inst); return {P,i,inst,I,drum:P.drum||I.drum!==undefined,volume:p.volume/100,p}; }), on=parts.filter(Boolean); if(!on.length) throw new Error('변환할 음이 없습니다. 파트를 하나 이상 켜 주세요');
  /* 악기가 사람 수보다 많으면 음이 적은 악기부터 비슷한 악기에 합친다: 이어지는 소리는 이어지는 것끼리, 치는 소리는 치는 것끼리. 드럼은 합칠 수 없어 그대로 둔다 */
  const one=o.game==='mobile', most=one?G.per:Math.max(1,Math.min(G.most,o.solo?1:o.people||G.most)), worthOf=x=>x.P.notes.reduce((a,n)=>a+(n.v*n.g/127)**1.5,0)*x.volume, hands=()=>new Set(on.flatMap(x=>!x.P.drum||x.inst!=='드럼'||o.game!=='ms2'?[x.inst]:['큰북','작은북','심벌즈'])).size;
  while(hands()>most){ const w=new Map(); for(const x of on) if(!x.drum) w.set(x.inst,(w.get(x.inst)||0)+worthOf(x)); if(w.size<2) break; const l=[...w].sort((a,b)=>a[1]-b[1]), held=n=>HELD.test(n), pair=l.map(([a],i)=>[a,l.slice(i+1).filter(([b])=>held(b)===held(a)).pop()?.[0]]).find(x=>x[1])||[l[0][0],l.at(-1)[0]]; for(const x of on) if(x.inst===pair[0]){ x.inst=pair[1]; x.I=makeInst(x.inst); } }
  const tick=m.constant?t=>t/q-off:t=>m.toMs(t)/(o.bpm?o.bpm/m.bpm:1)/ms; if(!m.constant) warn.push('빠르기가 바뀌는 곡이라 한 가지 빠르기로 적고 음의 때를 원곡에 맞췄습니다. 악보의 마디와는 어긋납니다'); const loud=on.reduce((a,x)=>Math.max(a,x.P.notes.reduce((c,n)=>Math.max(c,n.v*n.g*x.volume),0)),1), times=[], lead=new Set();
  for(const x of on) x.notes=x.P.notes.map(n=>{ const s=tick(n.s), end=o.pedal&&!x.P.drum&&n.pe>n.e?Math.min(n.pe,n.e+m.ppq*4):n.e, v=n.v*n.g*x.volume/loud; times.push({t:s,w:v+.01}); return {n:n.n+(x.P.drum?0:o.transpose||0),v:o.vel==='flat'?1:o.vel==='even'?.55+v*.45:v,s,e:tick(end),i:x.i,src:n,lead:!x.P.drum&&x.P.prog>51&&x.P.prog<55?2:isBass(x.P)?1.25:1}; }).filter(n=>n.v>0);      // lead: 노래 가락과 베이스는 줄이 모자라도 남긴다
  times.sort((a,b)=>a.t-b.t); const fine=onGrid(times.map(x=>x.t),0)<.7, at=snap(times,ms,o.tol??(fine?8:22));      // 박자를 찾지 못한 곡은 거의 그대로 둔다
  for(const x of on) for(const n of x.notes){ const s=at.get(n.s), d=n.e-n.s; n.s=s; n.e=s+Math.max(6,Math.round(d)); }
  /* 악기가 적을 수 있는 높이로. 음역이 있는 악기는 벗어나는 음이 가장 적은 옥타브로 파트를 옮기고, 그래도 벗어나면 접는다. PC판은 적힌 음과 울리는 음이 달라 울리는 높이가 맞게 적는다 */
  for(const x of on) if(!x.drum){ const I=x.I, can=n=>{ if(n>115) return -1; for(const d of [0,-12,-24,12,24]){ const w=n+d; if(w>=0&&w<=107&&(!pc||!I.hi||(w>=I.lo&&w<=I.hi))&&tone(I,w,pc)===n) return w; } return -1; }, fits=s=>x.notes.reduce((a,n)=>a+(can(n.n-12+s)<0?1:0),0); let s=x.p.shift||0; if(x.p.auto!==false){ let top=Infinity; for(const y of [0,12,-12,24,-24]){ const c=fits(y)/x.notes.length+Math.abs(y)/12*.06; if(c<top-1e-9){ top=c; s=y; } } }
    x.shift=s; x.folded=0; for(const n of x.notes){ let w=can(n.n-12+s); if(w<0){ x.folded++; for(const d of [12,-12,24,-24,36,-36,48,-48]){ w=can(n.n-12+s+d); if(w>=0) break; } } n.w=w; n.hear=w<0?-1:tone(I,w,pc)+12; } x.notes=x.notes.filter(n=>n.w>=0); }
  /* 악기마다 모은다. 메이플스토리2의 드럼은 타악기 셋으로 나눈다 */
  const by=new Map(), add=(name,n)=>{ if(!by.has(name)) by.set(name,[]); by.get(name).push(n); };
  for(const x of on) for(const n of x.notes){ if(!x.P.drum){ if(x.I.drum!==undefined) continue; add(x.inst,{...n,n:n.w}); continue; } const set=x.inst==='드럼'; if(o.game==='ms2'&&set) add(TO_THREE(n.src.n),{...n,n:48}); else if(!set) add(x.inst,{...n,n:48}); else { const w=TO_MABI[n.src.n]; if(w) add('드럼',{...n,n:w}); } }
  const groups=[...by].map(([name,notes])=>({name,I:makeInst(name),notes,drum:makeInst(name).drum!==undefined}));
  /* 줄을 나눈다. 악기마다 한 사람(모바일은 한 줄)에서 시작해, 더 줄 때 가장 많이 살아나는 악기에 한 사람(한 줄)씩 더한다. 노래 가락이 먼저다 */
  const unit=one?1:G.per, sum=L=>L.reduce((a,l)=>a+l.reduce((c,x)=>c+x.v**1.5*(.35+Math.min(1,(x.e-x.s)*ms/900))*x.lead**2,0),0), run=(g,c)=>{ const L=spread(g.notes.map(x=>({...x})),c*unit,ms,!HELD.test(g.name)); return {L,got:sum(L)}; };
  groups.sort((a,b)=>sum([b.notes])-sum([a.notes])); if(groups.length>most){ for(const g of groups.splice(most)) warn.push(`${g.name}: ${one?'줄':'사람'}이 모자라 뺐습니다`); } for(const g of groups){ g.c=1; g.now=run(g,1); g.all=sum([g.notes]); }
  let left=most-groups.length; while(left>0){ let best=null; for(const g of groups){ if(g.now.got>=g.all*.985) continue; g.more||=run(g,g.c+1); const gain=g.more.got-g.now.got; if(gain>g.all*(one?.002:.03)&&(!best||gain>best.gain)) best={g,gain}; } if(!best) break; const {g}=best; g.c++; g.now=g.more; g.more=null; left--; }
  /* 세기: 가장 센 음이 15. 게임은 세기의 제곱으로 내므로 원곡의 크기 차이가 남게 바꾼다(읽을 때의 반대). 조금 달라진 것은 적지 않아 글자를 아낀다 */
  const kept=new Map(), sounds=(g,n)=>g.I.drum===0?MABI_DRUM[n]:g.I.drum||tone(g.I,n,pc)+12, mean=L=>L.reduce((c,x)=>c+x.hear,0)/L.length;
  /* 한 악기를 적는다 -> 사람마다 그 사람의 줄들 [[{L, t: 글}, ...], ...]. keep: 음의 길이를 지키는 정도, calm: 세기가 이만큼 달라져야 새로 적는다, per: 한 사람이 맡을 줄 수. 긴 줄을 멜로디 자리에 적는다(적을 수 있는 글자 수가 가장 많다) */
  const write=(g,lanes,keep,calm,per=G.per)=>{ const l=lanes.map(L=>{ trim(L,keep,g.drum); let v=-9; for(const x of L){ const w=15*x.v**.8; if(Math.abs(w-v)>=calm) v=Math.max(1,Math.min(15,Math.round(w))); x.loud=v; x.hear=sounds(g,x.n); } return {L,t:writePart(L.map(x=>({n:x.n,v:x.loud,s:x.s,e:x.e})))}; }).sort((a,b)=>mean(b.L)-mean(a.L)), out=[]; for(let i=0;i<l.length;i+=per) out.push(l.slice(i,i+per).sort((a,b)=>b.t.length-a.t.length)); return out; };
  const pages=t=>t.reduce((a,p)=>a+Math.max(1,...p.map((x,i)=>Math.ceil(x.t.length/G.page[i]))),0);      // PC판: 몇 장이 되나
  const same=g=>g.now.L.map(L=>L.map(x=>({...x}))); let tight=false;
  const text=groups.map(g=>{ let t=write(g,same(g),6,g.drum?2.4:1.4); const big=()=>G.sheet&&t.some(p=>p.reduce((a,x)=>a+x.t.length+5,0)>G.sheet);      // 줄마다 빠르기(t120)도 적는다
    /* 한 장에 다 적을 수 없으면(메이플스토리2) 차례로: 세기와 길이를 단순하게 적는다, 사람이 남으면 줄을 나눠 맡는다, 줄을 줄여 덜 중요한 음을 뺀다 */
    for(const [keep,calm] of [[3,2.4],[1.5,4]]) if(big()) t=write(g,same(g),keep,calm);
    while(big()&&left>0&&t.length<g.now.L.length){ left--; t=write(g,same(g),1.5,4,Math.ceil(g.now.L.length/(t.length+1))); }
    const c=t.length; for(const [n,keep,calm] of [[8,1.5,4],[6,1.5,4],[5,1.5,4],[4,1.5,4],[3,1.5,4],[3,.5,9],[2,.5,9]]) if(big()){ tight=true; t=write(g,spread(g.notes.map(x=>({...x})),Math.min(n*c,g.now.L.length),ms,!HELD.test(g.name)),keep,calm,n); }
    if(G.page) for(const [keep,calm] of [[3,2.4],[1.5,4]]){ if(pages(t)<=t.length) break; const u=write(g,same(g),keep,calm); if(pages(u)<pages(t)) t=u; } return t; });      // 조금 넘쳐서 한 장이 더 드는 것이면 단순하게 적어 줄인다
  if(tight&&fine&&!o.tol) return mmlMake(m,{...o,tol:22});      // 박자를 찾지 못한 곡은 때를 그대로 적느라 글이 길다. 음을 빼야 할 만큼 길면 다른 곡처럼 눈금에 맞춰 다시 적는다
  const blocks=groups.map((g,i)=>({name:g.name,inst:g.I,drum:g.drum,lanes:text[i].flatMap(p=>p.map(({L})=>L.map(x=>{ for(const y of [x.from,...(x.with||[])]) kept.set(y.src,{s:x.s,e:x.e,v:x.loud,hear:x.hear}); return {n:x.n,v:x.loud,s:x.s,e:x.e,hear:x.hear}; })))}));
  const notes=m.parts.map(P=>P.notes.filter(x=>kept.has(x)).map(x=>{ const y=kept.get(x); return {n:y.hear,v:Math.max(1,Math.round(127*(y.v/15)**1.25)),s:y.s,e:y.e,pe:y.e,c:P.ch,g:1}; })), all=notes.flat(), first=all.reduce((a,n)=>Math.min(a,n.s),Infinity), last=all.reduce((a,n)=>Math.max(a,n.e),0);
  return {blocks,text,bpm,ms,warn,fine:fine&&!o.tol,length:last*ms,kept:m.parts.map((P,i)=>({all:P.notes.length,n:notes[i].length,shift:parts[i]?.shift||0,folded:parts[i]?.folded||0,inst:parts[i]?.inst||''})),
    hear:{...m,ppq:96,bpm,constant:true,lo:bpm,hi:bpm,toMs:t=>t*ms,first,last,warn:[],parts:m.parts.map((P,i)=>({...P,notes:notes[i],cc7:100,lvl:1,min:notes[i].reduce((a,n)=>Math.min(a,n.n),127),max:notes[i].reduce((a,n)=>Math.max(a,n.n),0)}))},
    ids:m.parts.map((P,i)=>{ const I=parts[i]?.I; return !parts[i]||!notes[i].length?-1:P.drum||I.drum!==undefined?13:gmToGame(I.gm)[0]; })}; }
/* 옮겨 적은 것(mmlMake)을 글로. 마비노기는 붙여 넣을 글, 메이플스토리2는 파일 */
function mmlText(r,game,title){
  const one=game==='mobile', want=r.blocks.flatMap(b=>b.lanes.flatMap(L=>L.map(x=>`${x.hear} ${x.s} ${x.e}`))).sort().join(), flat=r.text.map(l=>l.flat()), pace=[[0,r.bpm]];
  const words=r.blocks.flatMap((b,i)=>flat[i].map(()=>b.name)), only=new Set(words).size<2;      // 모바일은 모두 한 장이다. 악기가 여럿이면 줄마다 악기를 적는다
  const blocks=one?[{name:only?words[0]:'',inst:only?r.blocks[0].inst:undefined,words:only?undefined:words,parts:flat.flat().map(x=>x.t)}]:r.blocks.flatMap((b,i)=>r.text[i].map(p=>({name:b.name,inst:b.inst,parts:p.map(x=>x.t)})));
  const x={kind:'made',name:title,title,M:{blocks,pace,made:true},want}; return game==='ms2'?{...ms2Files(x,safeName(title)),list:null}:mabiText(x,game); }
/* 무엇인지 알아본다. 검은사막 악보: {u, s, mine: 바꿔도 되는가}, MML: {u, m, opt}, MIDI: {u, m, seal: 넣어 둔 것, same: 그 뒤로 고치지 않았는가, inner: 넣어 둔 원래 파일} */
function openSwap(name,u,opt){
  if(u[0]===9&&!u[1]&&!u[2]&&!u[3]){ const s=decodeScore(u); return {kind:'bdo',name,u,s,open:s.tail[0]===1}; }
  let midi=false; for(let i=0;i+14<=u.length&&i<4096&&!midi;i++) midi=u[i]===77&&u[i+1]===84&&u[i+2]===104&&u[i+3]===100; if(!midi) return {kind:'mml',name,u,opt,m:parseMusic(u,opt)};
  const m=parseMidi(u), seal=readSeal(u); if(!seal||!seal.file) return {kind:'midi',name,u,m}; const same=sumOf(m)===seal.sum; return {kind:'midi',name,u,m,seal,same,inner:same?openSwap(seal.name,fromB64(seal.file),{...seal.opt,...opt}):null}; }

return {INST,inst,ARTS,GM_NAMES,ICE,loudOf,encodeScore,decodeScore,decodeHeader,isBlank,fillAuthor,scoreInfo,ownerOf,editInfo,sameBytes,parseMidi,parseMml,parseMusic,isMml,defaults,joinBass,start,limitFive,usedIds,convert,build,rematch,printOf,looksMade,seems,drumShare,hitsOf,drumList,whose,safeName,gameBpm,openSwap,scoreMidi,mmlMidi,mabiText,ms2Files,GAMES,mmlStart,mmlMake,mmlText};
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
