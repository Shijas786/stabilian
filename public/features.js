function featureStudies(stellar,strokeCount){
 const frames=[]
 let curves=[]
 function trace(sample,weight=.83,drift=0){
  const knots=Array.from({length:81},(_,i)=>sample(i/80))
  let length=0
  for(let i=1;i<knots.length;i++)length+=Math.hypot(knots[i][0]-knots[i-1][0],knots[i][1]-knots[i-1][1])
  curves.push({sample,weight,drift,length,pieces:1})
 }
 function line(x,y,r,s,weight,drift){
  trace(u=>[x+(r-x)*u,y+(s-y)*u],weight,drift)
 }
 function oval(x,y,w,h,weight,drift,a=0,b=tau){
  trace(u=>[x+w*cos(a+(b-a)*u),y+h*sin(a+(b-a)*u)],weight,drift)
 }
 function vector(d,weight=.86,drift=0,transform=(x,y)=>[x,y]){
  const path=document.createElementNS('http://www.w3.org/2000/svg','path')
  path.setAttribute('d',d)
  const l=path.getTotalLength()
  trace(u=>{const p=path.getPointAtLength(u*l);return transform(p.x,p.y)},weight,drift)
 }
 function slab(x,y,r,h,lip=21,back=1,drift=0){
  for(const side of [-1,1]){
   const edge=x+r*side
   line(edge,y,x,y+h,.95,drift)
   line(edge,y,edge,y+lip,.85,drift)
   line(edge,y+lip,x,y+h+lip,.85,drift)
   line(edge,y,edge-r*side*back,y-h*back,.75,drift)
  }
  line(x,y+h,x,y+h+lip,.9,drift)
 }
 function layers(x,y,r,h,count){
  const gap=r*.23, lip=r*.07
  for(let i=count-1;i>=0;i--)slab(x,y+gap*i,r,h,lip,i?(gap-lip)/(2*h):1)
 }
 function dollar(cx,cy,r,drift){
  const transform=(x,y)=>[cx+x*r,cy+y*r]
  vector('M.31 -.32 C.28 -.64 -.34 -.63 -.34 -.28 C-.34 .07 .34 -.08 .34 .28 C.34 .59 -.29 .63 -.33 .31',1,drift,transform)
  for(const sign of [-1,1]){
   line(cx,cy+sign*.52*r,cx,cy+sign*.68*r,.95,drift)
   const center=sign===1?0:PI
   oval(cx,cy,r*.78,r*.8,.87,drift,center-1.14,center+1.14)
  }
 }
 function token(x,y,r,drift){
  oval(x,y,r,r,.98,drift)
  oval(x,y,r*.91,r*.91,.74,drift)
  dollar(x,y,r*.93,drift)
 }
 // Split long contours so every chapter has exactly the same set of moving strands.
 function finish(tag,title,accent,description,short,alt){
  if(curves.length>strokeCount)throw Error('Too many contours: '+tag)
  for(let i=curves.length;i<strokeCount;i++){
   const longest=curves.reduce((a,b)=>a.length/a.pieces>b.length/b.pieces?a:b)
   longest.pieces++
  }
  const drawing=[]
  for(const {pieces,sample,weight,drift} of curves){
   for(let j=0;j<pieces;j++){
    const points=Array.from({length:33},(_,k)=>sample((j+k/32)/pieces))
    drawing.push({points,opacity:weight,drift})
   }
  }
  frames.push({tag,title,accent,description,short,alt,drawing})
  curves=[]
 }

 // Oracle: a suspended lens, two inputs and a single shared focal point.
 for(let i=0;i<6;i++){
  const radius=438-i*26,height=228-i*14
  for(const sign of [-1,1])trace(u=>[512+radius*(2*u-1),425+sign*height*sin(PI*u)**.93],i?.58:.94,1)
 }
 for(const r of [178,165,88,72,26])oval(512,425,r,r,.92,1)
 for(let i=0;i<19;i++){
  const t=(i-9)/9
  trace(u=>[512+165*t*sin(u*PI),425+165*cos(u*PI)],.51,1)
 }
 for(const s of [-1,1]){
  const x=512+285*s
  oval(x,144,35,35,.93)
  oval(x,144,22,22,.7)
  line(x,179,x,223)
  line(x,223,512+226*s,258)
 }
 for(let i=0;i<6;i++)oval(512,840-i*26,52+i*32,17+i*9,.69)
 finish('Multi-oracle guard','Two sources.','One trigger.','Reflector and Chainlink price XLM. Stale prices or excessive disagreement stop settlement.','Oracle','Two price sources feed one suspended lens.')

 // Shared executable: one Stellar plate above three independent ledgers.
 slab(512,228,285,130,28,1,1)
 for(const path of stellar.split('M').filter(Boolean))vector('M'+path,.98,1,(x,y)=>[512+(x-12)*11,228+(y-12)*6])
 for(let i=0;i<4;i++)oval(512,440+i*21,82-i*10,21-i*2,.68)
 for(const side of [-1,1]){
  const x=512+side*286
  line(512+side*65,480,x,535)
  line(x,535,x,590)
  layers(x,636,142,68,3)
  oval(x,636,46,17,.85)
  oval(x,636,31,11,.68)
 }
 line(512,514,512,727)
 layers(512,809,166,77,3)
 oval(512,809,54,19,.85)
 oval(512,809,37,12,.68)
 finish('Immutable vault code','Pinned logic.','Separate funds.','Every vault keeps the exact code it was created with. No one can change it while it holds your USDC.','Logic','One shared Stellar plate connects three separate vaults.')

 // Passkey: continuous fingerprint ridges and a separate sensing surface.
 for(let i=0;i<13;i++){
  const r=272-19*i,c=512,h=303-20*i
  const top=392-h
  vector(`M${c-r-58} ${556+i*9} C${c-r+40} 430 ${c-r-95} ${top} ${c} ${top} C${c+r*1.27} ${top} ${c+r*1.16} ${402+i*13} ${c+r+4} ${492+i*9}`,.89,1)
  if(i<11)vector(`M${c+r-4} ${529+i*8} Q${c+r-12} ${589+i*6} ${c+r-64} ${650+i*6}`,.82,1)
 }
 for(let i=0;i<6;i++)oval(512,800+i*19,325-i*44,79-i*9,.63)
 finish('Passkeys · Sponsored fees','Sign with','a passkey.','Your device signs without a seed phrase. Stabilian sponsors eligible transaction fees.','Passkey','Fingerprint ridges float above a series of sensing rings.')

 // Premium and collateral references.
 for(const side of [-1,1]){
  for(let i=0;i<8;i++){
   const x=512+side*(280+i*14)
   oval(x,485,81,268,.69)
  }
  for(let i=0;i<7;i++){
   const y=485+(i-3)*28
   line(512+side*164,y,512+side*285,y,.52)
  }
  for(let i=0;i<3;i++)oval(512+side*321,834+i*21,131-i*18,39-i*5,.68)
 }
 token(512,485,143,1)
 finish('Three Blend markets','XLM or wETH.','One marketplace.','Each Blend pool has its own factory and price guard, so a problem in one market never reaches another.','Markets','A USDC token passes between two wireframe portals.')

 // Registry: a contract folio with an outlined verification seal.
 for(let i=2;i>=0;i--){
  const x=225-i*30,y=90+i*27
  if(i===0)vector(`M${x} ${y}H672L803 221V844H225Z`,.98)
  else vector(`M${x+30} ${y}H${x}V${y+754}H${x+578}V${y+727}`,.82)
 }
 vector('M672 90V221H803',.92)
 for(const path of stellar.split('M').filter(Boolean))vector('M'+path,.98,0,(x,y)=>[389+(x-12)*5.6,248+(y-12)*5.6])
 for(let i=0;i<7;i++){
  const y=390+i*45
  line(311,y,[692,619,715,544,468,490,429][i],y,.8)
 }
 for(const r of [165,143,110])oval(755,720,r,r,.88,1)
 for(let i=0;i<32;i++){
  const a=tau*i/32
  line(755+124*cos(a),720+124*sin(a),755+141*cos(a),720+141*sin(a),.7,1)
 }
 vector('M690 718L737 765L822 671',1,1)
 finish('Stellar Registry','Inspect','the evidence.','Check the contract identity, source and transaction receipt before relying on a policy.','Registry','A contract folio bears a circular verification seal.')

 token(512,193,125,1)
 for(let i=0;i<7;i++){
  const x=512+(i-3)*33
  line(x,364,x,560-Math.abs(i-3)*26,.74)
 }
 for(let i=0;i<4;i++)vector(`M346 ${420+i*46}L512 ${530+i*46}L678 ${420+i*46}`,.89)
 layers(512,760,312,124,2)
 for(let i=0;i<4;i++)oval(512,760,147-i*31,46-i*10,.75)
 finish('Blend · Settlement','Less debt.','Same collateral.','When your Blend health or price trigger is reached, an authorized payout goes directly to Blend — even offline, with Telegram alerts. Unused USDC returns to the provider.','Payout','USDC moves directly into the linked Blend loan.')
 return frames
}
