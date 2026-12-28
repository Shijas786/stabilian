const {cos,sin,PI}=Math
let seed=4822
function rand(){seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed/4294967296}
const paper=document.createElement('canvas')
paper.width=paper.height=245
const noise=paper.getContext('2d'),grain=noise.createImageData(245,245)
for(let i=0;i<grain.data.length;i+=4){const c=rand()*255;grain.data.set([c,c,c,255],i)}
noise.putImageData(grain,0,0)
document.documentElement.style.setProperty('--grain',`url(${paper.toDataURL()})`)
const tau=2*PI
const paths=[]
const ink='#101010'
function strand(group,opacity,fn){
 const points=[]
 for(let i=0;i<=32;i++)points.push(fn(i/32))
 paths.push({points,group,opacity})
}
function edge(group,x,y,x1,y1,opacity=.86){
 strand(group,opacity,u=>[x+(x1-x)*u,y+(y1-y)*u])
}
function arc(group,x,y,rx,ry,start,end,parts,opacity,angle=0){
 for(let k=0;k<parts;k++){
  strand(group,opacity,u=>{
   const a=start+(end-start)*(k+u)/parts
   const dx=rx*cos(a),dy=ry*sin(a)
   return [x+dx*cos(angle)-dy*sin(angle),y+dy*cos(angle)+dx*sin(angle)]
  })
 }
}

// Omit the hidden rear edges of each lower sheet instead of painting a fill over them.
for(let layer=3;layer>=0;layer--){
 const y=674+layer*68,span=345,depth=143,lip=23
 const group=(3-layer)*.055
 for(const sign of [-1,1]){
  const corner=512+sign*span
  const visible=layer===0?.68:(68-lip)/(2*depth)
  edge(group,corner,y,corner-sign*span*visible,y-depth*visible)
  edge(group,corner,y,512,y+depth)
  edge(group,corner,y,corner,y+lip)
  edge(group,corner,y+lip,512,y+depth+lip)
 }
 edge(group,512,y+depth,512,y+depth+lip)
}
for(let j=0;j<12;j++){
 const f=j/11,r=48+222*powCurve(f)
 arc(.2+.27*f,512,638-202*f,r,r*.265,0,tau,6,.72)
}
function powCurve(f){return f*f*(2.55-1.55*f)}

const angle=.18
const face=(x,y,offset=0)=>[502+x*cos(angle)-y*sin(angle)+offset,191+x*sin(angle)+y*cos(angle)+offset*.17]
arc(.48,521,194.23,128,151,-PI/2,PI/2,8,.94,angle)
for(let j=0;j<13;j++){
 const a=PI*(j/12-.5)
 edge(.5,...face(128*cos(a),151*sin(a)),...face(128*cos(a),151*sin(a),19),j===0||j===12?.95:.48)
}
arc(.5,502,191,128,151,0,tau,14,1,angle)
arc(.53,502,191,116,138,0,tau,12,.73,angle)

// Sample the two contours of the Stellar mark independently so no connecting stroke is drawn.
const stellar='M12.283 1.851A10.154 10.154 0 0 0 1.876 12.775 1.85 1.85 0 0 1 .872 14.56L0 15.005v2.074l2.568-1.309.832-.424.82-.417 14.71-7.496 1.653-.842L24 4.85V2.776l-3.387 1.728-2.89 1.473-13.955 7.108a8.313 8.313 0 0 1 12.296-8.333l1.654-.843.247-.126a10.15 10.15 0 0 0-5.682-1.932M24 6.925 5.055 16.571l-1.653.844L0 19.15v2.072L3.378 19.5l2.89-1.473 13.97-7.117q.07.544.07 1.092A8.312 8.312 0 0 1 7.93 19.248l-.101.054-1.793.914a10.155 10.155 0 0 0 16.089-8.994 1.85 1.85 0 0 1 1.003-1.785L24 8.992z'
for(const contour of stellar.split('M').filter(Boolean)){
 const path=document.createElementNS('http://www.w3.org/2000/svg','path')
 path.setAttribute('d','M'+contour)
 const length=path.getTotalLength()
 for(let j=0;j<10;j++){
  strand(.56,1,u=>{
   const p=path.getPointAtLength(length*(j+u)/10)
   return face((p.x-12)*7.7,(p.y-12)*9.1)
  })
 }
}
const count=paths.length
paths.forEach((path,i)=>{
 const rank=rand()
 path.start=.045+path.group+.072*rank
 path.dur=.273+.08*rand()
 path.weight=.13+.24*rand()
 path.width=.55+.55*rank
 path.side=rand()>.5?1:-1
 path.fraction=((i*73)%count)/count
})
function pencilWave(f,t,base,L,leftEdge,width,ctx){
 const left=base+L*(1.26*(f-.5)+.072*sin(f*6+t*.26))
 const right=base-L*(.97*(f-.5)+.09*cos(f*5+t*.18))
 const wave=L*(.38+.18*sin(f*6+t*.25))
 const lift=L*.058*sin(f*6+t*.53)
 if(ctx){
  ctx.moveTo(leftEdge-.12*width,left)
  ctx.bezierCurveTo(leftEdge+.28*width,base-wave+lift,leftEdge+.66*width,base+wave+lift,leftEdge+1.12*width,right)
  return
 }
 return q=>{
  const r=1-q
  const x=leftEdge+width*(-.12*r**3+.84*r*r*q+1.98*r*q*q+1.12*q**3)
  const y=r**3*left+3*r*r*q*(base-wave+lift)+3*r*q*q*(base+wave+lift)+q**3*right
  return [x,y]
 }
}
function liftAt(path,t,paused){
 if(paused)return 0
 if(path.drift!==undefined)return 10*path.drift*sin(t*1.22)
 return path.group>=.48?12*sin(t*1.22):path.group>=.2?6*sin(t*1.22-path.group*6):0
}
