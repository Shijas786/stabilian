import { drawingSize } from './resolution.js'
const $=q=>document.querySelector(q)
const cv=$('canvas'),ctx=cv.getContext('2d'),system=matchMedia('(prefers-reduced-motion:reduce)')
let W,H,L,X,Y,frame=0,clock=0,prev=0
const fullMotion=new URLSearchParams(location.search).get('motion')==='full'
const motion=$('#motion')
let still=system.matches&&!fullMotion
const clamp=x=>Math.max(0,Math.min(1,x))
const ease=x=>clamp(x)**2*(3-2*clamp(x))
const part=(p,a,b)=>ease((p-a)/(b-a))
let waveLeft,waveWidth,waveY,slowFrames=0,reduced=false,extent
function resize(){
 W=Math.max(1,innerWidth);H=Math.max(1,innerHeight)
 extent=Math.max(1,document.documentElement.scrollHeight-H)
 waveLeft=0;waveWidth=W;waveY=H*.63
 document.body.classList.toggle('simple-layers',reduced&&!still)
 const [width,height]=drawingSize(W,H,devicePixelRatio,reduced&&!still)
 if(cv.width!==width)cv.width=width
 if(cv.height!==height)cv.height=height
 ctx.setTransform(width/W,0,0,height/H,0,0)
 L=Math.min(W*.9,H*.53);X=(W-L)/2;Y=H*.63-L*.5
 request()
}
function sketch(p,t){
 ctx.clearRect(0,0,W,H)
 ctx.strokeStyle=ink
 ctx.lineCap='round'
 ctx.lineJoin='round'
 const base=waveY,unit=L/1024
 const arrival=part(p,.56,.96)
 for(const path of paths){
  const {points,start,dur,side,fraction:f}=path
  const u=ease((p-start)/dur),v=1-u
  if(!u){
   ctx.globalAlpha=path.weight
   ctx.lineWidth=path.width
   ctx.beginPath()
   pencilWave(f,t,base,L,waveLeft,waveWidth,ctx)
   ctx.stroke()
   continue
  }
  const curve=pencilWave(f,t,base,L,waveLeft,waveWidth)
  const sweep=sin(u*PI)*L*.095*side
  const float=still?0:arrival*unit*(path.group>=.48?12*sin(t*1.22):path.group>=.2?6*sin(t*1.22-path.group*6):0)
  ctx.globalAlpha=path.weight*v+path.opacity*u
  ctx.lineWidth=path.width*v+u*Math.max(.67,clamp(L/520)*.97)
  ctx.beginPath()
  for(let i=0;i<points.length;i++){
   const q=i/(points.length-1),r=1-q
   const [x,y]=curve(q)
   const ax=x*v+(X+points[i][0]*unit)*u
   const ay=y*v+(Y+points[i][1]*unit+float)*u+3*r*q*(r-q)*sweep
   if(!i)ctx.moveTo(ax,ay)
   else ctx.lineTo(ax,ay)
  }
  ctx.stroke()
 }
 ctx.globalAlpha=1
}
const first=$('#chapter').content.firstElementChild
const chapters=[{
 tag:'Blend protection',title:'One policy.',accent:'One vault.',
 description:first.querySelector('p').textContent,short:'Vault',alt:cv.getAttribute('aria-label'),drawing:paths
},...featureStudies(stellar,count)]
const last=chapters.length
const nextButton=$('.next')
document.body.style.height=`${100+100*last}vh`
let current=-1
const number=n=>String(n).padStart(2,'0')
const titles=$('.titles')
const panels=[$('#opening'),...chapters.map((item,i)=>{
 const panel=first.cloneNode(true)
 panel.querySelector('.kicker').textContent=`${number(i+1)}  /  ${item.tag}`
 panel.querySelector('h2').replaceChildren(item.title+' ',Object.assign(document.createElement('i'),{textContent:item.accent}))
 panel.querySelector('p').textContent=item.description
 return panel
})]
const mist=$('.mist'),ember=$('.ember'),tint=$('.tint')
const colors=[
 [150,178,182],[140,182,168],[166,184,140],[134,168,206],
 [150,160,208],[205,150,130],[214,188,128],[198,158,176]
]
let painted
function backdrop(k,u){
 if(painted===scene)return
 painted=scene
 const mix=u**3*(u*(6*u-15)+10)
 const rgb=colors[k].map((v,i)=>Math.round(v+(colors[k+1][i]-v)*mix))
 const warmth=k===4?mix:k===5?1-mix:0
 ember.style.opacity=warmth
 tint.style.backgroundColor=`rgb(${rgb.join(',')})`
 tint.style.opacity=(reduced&&!still ? .18 : .58)*(1-warmth)
 mist.style.transform=still||reduced?'none':`translate(${4*sin(scene*.9)}%,${3.5-1.1*scene}%) scale(${1.06*(1.12+.05*sin(scene*1.3))}) rotate(${scene*1.2}deg)`
}
function selectChapter(n){
 if(current===n)return
 const previous=current
 current=n
 titles.replaceChildren(panels[n])
 if(!still&&previous>=0){
  const dy=n>previous?14:-14
  panels[n].animate([{opacity:0,transform:`translateY(${dy}px)`},{opacity:1,transform:'none'}],
   {duration:220,easing:'ease-out'})
 }
 const item=chapters[Math.max(n-1,0)]
 cv.setAttribute('aria-label',n?item.alt:'Flowing pencil strokes that assemble into a Stellar token when you scroll.')
 document.body.classList.toggle('reverse',n===last)
 nextButton.setAttribute('aria-label',n===last?'Back to top':'Scroll down')
}
// Settled illustrations only drift vertically. Reuse their contours between transitions.
function settled(drawing,t){
 ctx.clearRect(0,0,W,H)
 const unit=L/1024
 ctx.save()
 const sx=cv.width/W,sy=cv.height/H
 ctx.strokeStyle=ink
 ctx.lineCap='round'
 ctx.lineJoin='round'
 ctx.lineWidth=Math.max(.67,clamp(L/520)*.97)/unit
 for(const stroke of drawing){
  if(!stroke.contour){
   const path=new Path2D()
   for(const [x,y] of stroke.points)path.lineTo(x,y)
   stroke.contour=path
  }
  ctx.setTransform(sx*unit,0,0,sy*unit,sx*X,sy*(Y+unit*liftAt(stroke,t,still)))
  ctx.globalAlpha=stroke.opacity
  ctx.stroke(stroke.contour)
 }
 ctx.restore()
}
function morph(a,b,progress,t){
 ctx.clearRect(0,0,W,H)
 ctx.strokeStyle=ink
 ctx.lineCap='round'
 ctx.lineJoin='round'
 ctx.lineWidth=Math.max(.67,clamp(L/520)*.97)
 const unit=L/1024
 for(let j=0;j<count;j++){
  const start=a[j],end=b[j],f=paths[j].fraction
  const u=part(progress,.035+.16*f,.81+.16*f),v=1-u
  const stretch=sin(PI*u)**2
  const lift=unit*(liftAt(start,t,still)*v+liftAt(end,t,still)*u)
  const phase=f*3.5+t*.18
  const spread=sin(f*tau)*.23
  ctx.globalAlpha=(start.opacity*v+end.opacity*u)*(1-.77*stretch)
  ctx.beginPath()
  for(let k=0;k<=32;k++){
   const q=k/32
   const from=start.points[k],to=end.points[k]
   const x=X+unit*(from[0]*v+to[0]*u)
   const y=Y+unit*(from[1]*v+to[1]*u)+lift
   const wx=waveLeft+waveWidth*(1.24*q-.12)
   const wy=waveY+L*(spread*cos(PI*q)+.2*sin(q*5+phase)+.08*(f-.5))
   const xx=x+(wx-x)*stretch,yy=y+(wy-y)*stretch
   if(k===0)ctx.moveTo(xx,yy)
   else ctx.lineTo(xx,yy)
  }
  ctx.stroke()
 }
 ctx.globalAlpha=1
}
const progress=()=>clamp(scrollY/extent)*last
let scene
function draw(now){
 frame=0
 if(!still&&!reduced){
  const elapsed=now-prev
  slowFrames=elapsed>28&&elapsed<250?slowFrames+1:Math.max(0,slowFrames-1)
  if(slowFrames>=8){
   reduced=true
   painted=undefined
   resize()
  }
 }
 const dt=Math.min(50,now-prev)*.001
 if(!still)clock+=dt
 prev=now
 const raw=progress()
 if(still||scene===undefined||Math.abs(raw-scene)<.0001)scene=raw
 else scene+=(raw-scene)*(1-Math.exp(-dt*13))
 // Hold each finished drawing at both ends of the scroll interval.
 const k=Math.min(last-1,Math.floor(scene))
 const u=clamp((scene-k-.06)/.88)
 // The opening is already a wave. Later transitions need a wave still before the next illustration.
 let step=u
 if(still){
  const wave=k>0&&u>=.34&&u<=.66
  step=wave ? .5 : Math.round(u)
 }
 const index=still?k+Math.floor(step):Math.round(scene)
 selectChapter(index)
 backdrop(k,u)
 if(step===1)settled(chapters[k].drawing,clock)
 else if(k>0&&step===0)settled(chapters[k-1].drawing,clock)
 else if(k===0)sketch(step,clock)
 else morph(chapters[k-1].drawing,chapters[k].drawing,step,clock)
 if(!still)request()
}
function request(){if(!frame&&!document.hidden)frame=requestAnimationFrame(draw)}
function updateMotionButton(){
 if(!motion)return
 const label=still?'Play animation':'Pause animation'
 motion.hidden=!system.matches
 motion.title=label
 motion.setAttribute('aria-label',label)
 motion.querySelector('span').textContent=label
 motion.querySelector('path').setAttribute('d',still?'M5 3 17 10 5 17Z':'M4 3h4v14H4ZM12 3h4v14h-4Z')
}
function setStill(value){
 halt()
 painted=undefined
 still=value
 updateMotionButton()
 if(reduced)resize()
 request()
}
updateMotionButton()
motion?.addEventListener('click',()=>setStill(!still))
system.addEventListener('change',e=>setStill(e.matches))
let travel
function halt(){cancelAnimationFrame(travel)}
function goTo(n){
 halt()
 const y0=scrollY,end=extent*n/last,start=performance.now()
 const ms=Math.min(1500,Math.max(400,Math.abs(n-progress())*900))
 function run(now){
  const f=still?1:clamp((now-start)/ms)
  scrollTo(0,y0+(end-y0)*ease(f))
  if(f<1)travel=requestAnimationFrame(run)
 }
 travel=requestAnimationFrame(run)
}
nextButton.onclick=()=>goTo(current===last?0:current+1)
$('.position').addEventListener('click',halt)
$('.brand').onclick=e=>{e.preventDefault();goTo(0)}
addEventListener('keydown',e=>{
 if(e.ctrlKey||e.metaKey||e.altKey||e.shiftKey||$('dialog[open]'))return
 const dir={ArrowRight:1,ArrowLeft:-1,PageUp:-1,PageDown:1}[e.key]
 if(!dir)return
 e.preventDefault()
 goTo(Math.max(0,Math.min(last,current+dir)))
})
for(const event of ['wheel','touchstart'])addEventListener(event,halt,{passive:true})
addEventListener('resize',resize);addEventListener('scroll',request,{passive:true});document.addEventListener('visibilitychange',request)
resize()
