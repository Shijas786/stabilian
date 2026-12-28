import { drawingSize } from './resolution.js'
const $=q=>document.querySelector(q)
const cv=$('canvas'),ctx=cv.getContext('2d'),system=matchMedia('(prefers-reduced-motion:reduce)')
let W,H,L,X,Y,frame=0,clock=0,prev=0
const motionKey='shield.study.motion'
function initialStill(){
 try{
  const choice=sessionStorage.getItem(motionKey)
  if(choice!==null)return choice==='paused'
 }catch{}
 return system.matches
}
let still=initialStill()
const clamp=x=>Math.max(0,Math.min(1,x))
const ease=x=>clamp(x)**2*(3-2*clamp(x))
const part=(p,a,b)=>ease((p-a)/(b-a))
let waveLeft,waveWidth,waveY,slowFrames=0,reduced=false
function resize(){
 W=Math.max(1,innerWidth);H=Math.max(1,innerHeight)
 waveLeft=0;waveWidth=W;waveY=H*.63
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
const chapters=[{
 tag:'Blend protection',title:'One policy.',accent:'One vault.',
 description:$('.feature p').textContent,short:'Vault',alt:cv.getAttribute('aria-label'),drawing:paths
},...featureStudies(stellar,count)]
const last=chapters.length
const nextButton=$('.next')
document.body.style.height=`${100+165*last}vh`
let current=-1
const number=n=>String(n).padStart(2,'0')
const titles=$('.titles'),first=$('.feature')
const panels=[$('#opening'),...chapters.map((item,i)=>{
 const panel=i?first.cloneNode(true):first
 panel.querySelector('.kicker').textContent=`${number(i+1)}  /  ${item.tag}`
 panel.querySelector('h2').replaceChildren(item.title+' ',Object.assign(document.createElement('i'),{textContent:item.accent}))
 panel.querySelector('p').textContent=item.description
 if(i)titles.append(panel)
 return panel
})]
const copy=panels.map(panel=>({
 panel,title:panel.querySelector('h1,h2'),label:panel.querySelector('.kicker'),description:panel.querySelector('p')
}))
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
 tint.style.opacity=.58*(1-warmth)
 mist.style.transform=still?'none':`translate(${4*sin(scene*.9)}%,${3.5-1.1*scene}%) scale(${1.06*(1.12+.05*sin(scene*1.3))}) rotate(${scene*1.2}deg)`
 const offset=still?0:scene-current
 panels[current].style.opacity=Math.max(.35,clamp(1.75-Math.abs(offset)*4.6))
 panels[current].style.transform=`translateY(${-offset*90}px)`
}
function selectChapter(n){
 if(current===n)return
 if(current>=0)panels[current].setAttribute('aria-hidden','true')
 current=n
 panels[n].setAttribute('aria-hidden','false')
 const item=chapters[Math.max(n-1,0)]
 if($('.micro'))$('.micro').innerHTML=`<b>${number(Math.max(1,n))}</b> &nbsp; / &nbsp; ${item.short}`
 cv.setAttribute('aria-label',n?item.alt:'Flowing pencil strokes that assemble into a Stellar token when you scroll.')
 document.body.classList.toggle('reverse',n===last)
 const label=nextButton.querySelector('span')
 if(label)label.textContent=n===last?'Back to lines':n===0?'Scroll to assemble':'Next feature'
 else nextButton.setAttribute('aria-label',n===last?'Back to top':'Scroll down')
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
const extent=()=>document.documentElement.scrollHeight-innerHeight
const progress=()=>clamp(scrollY/extent())*last
let scene
function draw(now){
 frame=0
 if(!still&&!reduced){
  slowFrames=now-prev>28&&now-prev<120?slowFrames+1:0
  if(slowFrames>=24){
   reduced=true
   resize()
  }
 }
 const dt=Math.min(50,now-prev)*.001
 if(!still)clock+=dt
 prev=now
 const raw=progress()
 const timing=typeof compose==='function'?pacing[style]:{hold:.12,follow:5.5}
 if(still||scene===undefined||Math.abs(raw-scene)<.0001)scene=raw
 else scene+=(raw-scene)*(1-Math.exp(-dt*timing.follow))
 // Hold each finished drawing at both ends of the scroll interval.
 const k=Math.min(last-1,Math.floor(scene))
 const u=clamp((scene-k-timing.hold)/(1-2*timing.hold))
 // The opening is already a wave. Later transitions need a wave still before the next illustration.
 let step=u
 if(still){
  const wave=k>0&&u>=.34&&u<=.66
  step=wave ? .5 : Math.round(u)
 }
 const index=still?k+Math.floor(step):Math.round(scene)
 selectChapter(index)
 if(typeof compose==='function')compose(index,k,step)
 else backdrop(k,u)
 document.documentElement.style.setProperty('--pencil',scene/last)
 if(k===0)sketch(step,clock)
 else morph(chapters[k-1].drawing,chapters[k].drawing,step,clock)
 if(!still)request()
}
function request(){if(!frame&&!document.hidden)frame=requestAnimationFrame(draw)}
function motion(value){
 painted=undefined
 still=value
 if(reduced)resize()
 document.body.classList.toggle('still',still)
 $('.motion').textContent=still?'Play motion':'Pause motion'
 $('.motion').title=$('.motion').textContent
 request()
}
let travel
function halt(){cancelAnimationFrame(travel)}
function goTo(n){
 halt()
 const y0=scrollY,end=extent()*n/last,start=performance.now()
 const ms=n===1&&current===0?4200:Math.max(1800,Math.abs(n-progress())*1050)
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
$('.motion').onclick=()=>{
 halt()
 motion(!still)
 try{sessionStorage.setItem(motionKey,still?'paused':'playing')}catch{}
}
system.addEventListener('change',e=>{
 try{sessionStorage.removeItem(motionKey)}catch{}
 motion(e.matches)
})
for(const event of ['wheel','touchstart'])addEventListener(event,halt,{passive:true})
addEventListener('resize',resize);addEventListener('scroll',request,{passive:true});document.addEventListener('visibilitychange',request)
motion(still);resize()
