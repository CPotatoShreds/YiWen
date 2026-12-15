window.jhink = (() => {
  // 画心 1200 × 600。局部素材以落脚点为原点，正向朝右。
  const ink = "#242722", paper = "#f8f2e5", red = "#ab3622", tea = "#956642"
  const wash = "url(#wash)", haze = "url(#haze)", glow = "url(#glow)"
  const repeat = (count, draw) => Array.from({length: count}, (_, i) => draw(i)).join("")
  const round = n => Math.round(n * 10) / 10
  function brush(seed) {
    return (extent = 1) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return round(seed / 4294967296 * extent)
    }
  }
  const path = (d, color = ink, alpha = 1) => `<path d="${d}" fill="${color}" opacity="${alpha}"/>`
  const line = (d, weight = 1, color = ink, alpha = 1) =>
    `<path d="${d}" stroke="${color}" stroke-width="${weight}" opacity="${alpha}" fill="none"/>`
  const dot = (x,y,w,h=w,color=ink,alpha=1) =>
    `<ellipse cx="${round(x)}" cy="${round(y)}" rx="${w}" ry="${h}" fill="${color}" opacity="${alpha}"/>`
  const at = (art,x=0,y=0,s=1,a=1,sy=s,angle=0) =>
    `<g transform="translate(${x} ${y}) rotate(${angle}) scale(${s} ${sy})" opacity="${a}">${art}</g>`
  const flip = (art,x,y,s=1,a=1) => at(art,x,y,-s,a,s)
  const dry = art => `<g filter="url(#grain)">${art}</g>`
  const broken = art => `<g filter="url(#broken)">${art}</g>`
  const motion = (art, key, seconds, delay=key==="ride"||key==="stride"?seconds/2:0) =>
    `<g style="animation:jh-${key} ${seconds}s ${-delay}s ${["rain","snow","fall","drip","ripple","smoke","ride"].includes(key) ? "linear" : "ease-in-out"} infinite">${art}</g>`

  function painting(title, art, ground=paper, fogColor=ground) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 600" role="img" aria-label="${title}" stroke-linecap="round" stroke-linejoin="round">
    <title>${title}</title>
    <style>
    @keyframes jh-wind {50% {transform:rotate(2.6deg)}}
    @keyframes jh-sway {50% {transform:rotate(-4deg)}}
    @keyframes jh-bob {50% {transform:translateY(-2px) rotate(.65deg)}}
    @keyframes jh-cloud {50% {transform:translateX(85px);opacity:.48}}
    @keyframes jh-water {50% {transform:translateX(8px);opacity:.57}}
    @keyframes jh-glint {50% {opacity:.4}}
    @keyframes jh-ripple {from {transform:scale(.25);opacity:0} 22% {opacity:.68} to {transform:scale(1.3);opacity:0}}
    @keyframes jh-rain {to {transform:translate(-47px,135px)}}
    @keyframes jh-snow {50% {transform:translate(-14px,60px)} to {transform:translate(-8px,120px)}}
    @keyframes jh-fall {from {opacity:0} 22%,76% {opacity:.8} to {transform:translate(156px,335px) rotate(275deg);opacity:0}}
    @keyframes jh-drip {0%,58% {opacity:0} 60% {opacity:1} 65% {transform:translateY(6px)} 96%,100% {transform:translateY(390px);opacity:0}}
    @keyframes jh-smoke {from {opacity:0} 36% {opacity:.64} to {transform:translate(10px,-46px) scaleX(1.6);opacity:0}}
    @keyframes jh-ride {from {transform:translate(-45px,2.5px);opacity:0} 5%,95% {opacity:1} to {transform:translate(45px,-2.5px);opacity:0}}
    @keyframes jh-stride {from {transform:translate(-34px,10px);opacity:0} 7%,93% {opacity:1} to {transform:translate(34px,-10px);opacity:0}}
    @keyframes jh-step {50% {transform:rotate(17deg)}}
    @keyframes jh-reach {0%,65%,100% {transform:rotate(0)} 80% {transform:rotate(-15deg)}}
    @media (prefers-reduced-motion:reduce) {g[style*="jh-"] {animation:none!important}}
    </style>
    <defs>
      <filter id="grain" x="-10%" y="-15%" width="120%" height="130%" color-interpolation-filters="sRGB">
        <feTurbulence type="fractalNoise" baseFrequency=".09 .14" numOctaves="4" seed="5" result="n"/>
        <feDisplacementMap in="SourceGraphic" in2="n" scale="6"/>
      </filter>
      <filter id="broken" x="-15%" y="-25%" width="130%" height="150%" color-interpolation-filters="sRGB">
        <feTurbulence baseFrequency=".076 .131" type="fractalNoise" numOctaves="5" seed="14" result="tooth"/>
        <feDisplacementMap in="SourceGraphic" in2="tooth" scale="10" xChannelSelector="R" yChannelSelector="G" result="edge"/>
        <feColorMatrix in="tooth" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  1.6 .8 0 0 -.39"/>
        <feComposite in="edge" operator="in"/>
      </filter>
      <filter id="bleed" x="-25%" y="-50%" width="150%" height="200%"><feGaussianBlur stdDeviation="8 5"/></filter>
      <filter id="fibres"><feTurbulence type="fractalNoise" baseFrequency=".48 .72" numOctaves="3" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/></filter>
      <linearGradient id="wash" x2="0" y2="1"><stop stop-color="#303732"/><stop offset=".45" stop-color="#495650" stop-opacity=".56"/><stop offset="1" stop-color="#66716c" stop-opacity="0"/></linearGradient>
      <radialGradient id="haze"><stop stop-color="${fogColor}"/><stop offset="1" stop-color="${fogColor}" stop-opacity="0"/></radialGradient>
      <radialGradient id="glow"><stop stop-color="#ffd58c"/><stop offset="1" stop-color="#df7c27" stop-opacity="0"/></radialGradient>
    </defs>
    <rect width="1200" height="600" fill="${ground}"/>
    ${art}
    <rect width="1200" height="600" filter="url(#fibres)" opacity=".135" style="mix-blend-mode:multiply" pointer-events="none"/>
    </svg>`
  }

  // 一笔里分出数根枯锋，收笔处时断时续。沿落笔方向取点，避免满山平均铺纹。
  function stroke(r,x,y,u,v,w,color=ink) {
    const dx=u-x, dy=v-y, len=Math.hypot(dx,dy)
    const point=(t,k)=>round(x+dx*t+dy*k/len)+" "+round(y+dy*t-dx*k/len)
    const strands=repeat(15,()=>{
      const t=r(.35)-.09, k=r(w)-w*.47, end=.46+r(.72)
      return `M${point(t,k)}L${point(t+.16,k+r(w*.18))} ${point(end,k*.46)} ${point(t+.26,k-r(w*.06))}Z`
    })
    return path(strands,color,.62)+path(`M${point(0,0)}L${point(.13,w*.39)} ${point(.47,w*.17)} ${point(1,0)} ${point(.25,-w*.32)}Z`,color,.37)
  }
  function bleed(art) {
    return `<g filter="url(#bleed)">${art}</g>`
  }
  function ridge(points, depth=165, alpha=.4, seed=11, color=wash) {
    const r=brush(seed)
    let edge="", strokes=""
    for (let i=1; i<points.length; i++) {
      const [x,y]=points[i-1], [u,v]=points[i]
      const n=Math.ceil(Math.hypot(u-x,v-y)/5)
      const bend=r(46)-25
      for (let j=0; j<n; j++) {
        const t=j/n, px=round(x+(u-x)*t)
        const py=round(y+(v-y)*t+Math.sin(t*3.14)*bend+6*Math.sin(px/13)+r(8))
        edge+=`${px} ${py} `
        if(j%5===0 && r(10)>4) {
          const h=depth*(.22+r(.63))
          strokes+=at(stroke(r,px,py,px-h*(.42+r(.82)),py+h,8+r(30),color),0,0,1,.32+r(.5))
        }
      }
    }
    const base=Math.max(...points.map(p=>p[1]))+depth
    const face=path(`M${edge}L${points.at(-1)[0]} ${base} H${points[0][0]}Z`,color)
    return at(bleed(face)+broken(strokes+face)+at(strokes,0,0,1,.33),0,0,1,alpha)
  }
  function hills(y=388,a=.5) {
    const seed=y*1787, r=brush(seed)
    return ridge([[-38,y-83],[110,y-154],[154,y-130],[213,y-73-r(128)],[371,y-58],[471,y-80],[589,y-46],
        [745,y-118],[852,y-33-r(103)],[1030,y-218],[1070,y-202],[1116,y-126-r(158)],[1244,y-191]],132,a*.46,seed)
      +ridge([[-28,y-119],[118,y-61],[177,y-72],[355,y],[530,y+12],[799,y-31],[999,y-122],[1088,y-72],[1224,y-179]],65,a*.74,seed+6)
      +at(broken(repeat(14,()=>{
        const x=r(289)+939, h=r(49)
        return stroke(r,x,y-66-h,x-137,y+2,14+r(35),wash)
      })),0,0,1,a*.57)
      +mist(y+7)
  }
  function mist(y=350) {
    return motion(at(dot(0,0,590,81,haze),245,y,1,.95,1,-7)+at(dot(0,0,525,43,haze),903,y-46,1,.88,1,-13),"cloud",35)
      +motion(at(dot(0,0,819,97,haze),658,y+60,1,.92,1,-6),"cloud",47,12)
  }
  // 崖顶留一小块落脚石。向下劈出竖面，右侧短斧劈，山脚用斜笔接住。
  function cliff(seed=273) {
    const r=brush(seed)
    const rock=path("M-61 317L-29 221 -24 170 -12 149 -11 65 2 6 27 -1 64 5 103 39 121 77 158 95 219 193 342 248 416 498 -212 503Z",wash,.73)
    const planes=path("M6 7L28 -1 54 9 52 35 24 142 18 123 -38 291 -16 141 -8 118Z M53 13L88 48 48 137 19 261 34 126Z",paper,.79)
      +path("M21 2L64 4 101 43 86 45 110 57 143 99 97 78 73 112 72 79 51 157 62 40Z M-20 146L-27 210 -52 245 -89 323 -59 240 -59 215Z",ink,.89)
    const cuts=[
      [8,7,-17,161,14],[31,4,25,73,4],[16,88,-26,271,9],[49,14,33,151,19],
      [68,31,148,139,53],[79,32,220,175,25],[98,61,41,260,41],[63,130,-16,342,17],
      [-26,166,-101,359,30],[118,100,65,271,20],[157,126,286,257,78],
      [182,151,-47,345,33],[166,170,37,439,59],[213,207,-140,494,52],
      [104,260,-86,425,33],[319,211,54,498,86],[358,215,14,513,32]
    ]
    const strokes=cuts.map(([x,y,u,v,w])=>stroke(r,x,y,u,v,w)).join("")
    const cracks=repeat(75,i=>{
      const [x,y,u,v]=cuts[i%cuts.length]
      const t=r(.64), px=round(x+(u-x)*t+r(24)-12), py=round(y+(v-y)*t)
      const length=.16+r(.65)
      return path(`M${px} ${py}l${r(6)} -${r(9)} ${round((u-x)*length)} ${round((v-y)*length)}Z`,i%5?ink:paper,.28+r(.57))
    })
    const chips=repeat(100,()=>{
      const x=r(113)-8, y=r(21)+Math.max(0,x-51)*.78
      return dot(x,y-9,r(4),r(2.6),ink,r(.87))
    })
    return bleed(rock)+dry(planes)+broken(strokes+chips)+at(strokes,1,0,1,.59)+cracks
      +at(dot(0,0,406,33,haze),53,216,1,.76,1,-27)
      +at(dot(0,0,356,59,haze),-61,315,1,.91,1,-34)
  }
  function rocks(width=290, seed=9) {
    const r=brush(seed)
    return dry(repeat(42,()=> {
      const x=r(width), h=r(20)+2
      return at(path("M-2 2L4 -7 19 -11 27 -9 32 -3 43 2Z",wash)+path("M1 1L4 -6 20 -10 13 -5 32 -2Z",ink,.56), x,r(12),r(1.4)+.25,r(.7)+.2,h/10)
    }))
  }
  function river(y=408, seed=47) {
    const r=brush(seed)
    return at(path("M0 0H1200V300H0Z",wash,.035)
      + repeat(4, i=>motion(repeat(44,()=>{
        const x=r(1240)-60, top=r(249)
        return path(`M${x} ${top} q${r(45)} -2 ${r(107)+16} 0 q-45 ${r(3)} -86 0`,ink,r(.13))
      }),"water",7+i*2,i)),0,y)
  }
  function ripple(x,y,s=1) {
    return at(repeat(3,i=>motion(line("M-57 0Q-46 -7 10 -5T63 0Q47 7 -23 5Q-47 4 -57 0",.94),"ripple",5,1.67*i)),x,y,s,.33)
  }
  function shower(snow=false, count=90) {
    const r=brush(112), step=snow?120:135
    // 每排间隔等于一个周期的位移，斜雨的起点也随行错开。
    return repeat(4,i=>motion(repeat(Math.ceil(count/4),()=>{
      const x=r(1740)-150, y=r(step)-step, size=.8+r(1.7)
      return repeat(7,j=>snow ? dot(x-j*8,y+j*step,size,1.8,"#fff",.96)
        : line(`M${x-j*47} ${y+j*step} l-12 34.47`,.85,i%2?paper:ink,.16))
    }),snow?"snow":"rain",snow?5+i:1+i*.1,i))
  }
  function leaves(color=ink) {
    const r=brush(36)
    return repeat(17,i=>at(motion(path("M0 0Q7 -12 33 -8Q12 -4 0 0",color),"fall",8+i%4,i*2.35),r(987),r(245)-5,.5+r(.6)))
  }
  function smoke() {
    return repeat(3,i=>motion(path("M0 0C-24 -21 16 -25 -6 -54C23 -25 -22 -20 0 0",paper,.96),"smoke",5,i*1.67))
  }
  function dust() {
    const r=brush(63)
    return repeat(4,i=>motion(repeat(53,()=>dot(r(1200),r(119)+433,r(64),r(1.9),tea,r(.3))),"cloud",6+i*2,i))
  }

  return { ink, paper, red, tea, wash, haze, glow, repeat, round, brush, path, line, dot, at, flip, dry, broken, bleed, stroke, motion, painting, ridge, hills, mist, cliff, rocks, river, ripple, shower, leaves, smoke, dust }
})()
