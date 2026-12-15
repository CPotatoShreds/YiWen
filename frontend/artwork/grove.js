window.jhgrove = (() => {
  const { ink, paper, red, tea, repeat, round, brush, path, line, dot, at, dry, broken, stroke, motion } = window.jhink

  // 竹枝着节，叶片从小枝分出。前后竹丛可分层遮住人物。
  function spray(seed) {
    const r=brush(seed)
    return line("M0 0Q41 -49 128 -50M34 -29Q66 -64 76 -87M72 -43L117 -24",1.3)
      + repeat(13,i=>{
        const t=i/13
        const x=round(82*t+46*t*t), y=round(-98*t+48*t*t)
        return at(path("M0 0Q18 -10 59 12Q34 5 21 6Q9 6 0 0"),x,y,.52+r(.7),.6+r(.4),.55+r(.8),i%2 ? r(64) : -r(67)-9)
      })+path("M72 -80Q74 -100 107 -117Q91 -107 72 -80M63 -68Q56 -76 62 -109Q67 -92 63 -68M107 -28Q144 -33 161 -13Q135 -25 107 -28M109 -29Q127 -22 136 8Q117 -12 109 -29")
  }
  function bamboo(seed=55, count=6) {
    const r=brush(seed)
    return repeat(count,i=>{
      const x=r(320), angle=r(32)-15
      const stalk=repeat(7,j=>at(
        path("M-8 1Q-4 -55 -7 -114L8 -114Q5 -40 8 -1Z",ink,.83)
        +path("M-5 -9L-3 -110 -1 -90Z",paper,.4)
        +path("M-11 -1Q0 -5 11 -2L7 3Q0 0 -10 2")
        + (j>0 && j<6 && r(9)>3 ? at(motion(spray(i+j*6),"wind",5+r(6),i),0,0,(r(9)>4?1:-1)*(.6+r(.65)),1,.58+r(.64)):""),0,-115*j))
      return at(stalk,x,r(34),.3+r(.62),.34+r(.53),.85+r(.3),angle)
    })
  }
  function reeds(seed=38,count=32) {
    const r=brush(seed)
    return repeat(count,i=>{
      const h=r(102)+35, x=r(66)-16
      return at(motion(path(`M-2 0 Q0 -${round(h*.8)} ${x} -${h} Q4 -${round(h*.75)} 1 0`)
        +path("M0 0Q-7 -68 -39 -70Q-14 -70 0 0M0 0Q9 -69 65 -76Q19 -76 0 0")
        +(i%4?"":at(path("M0 0Q6 -18 31 -32L16 -15 28 -22Q17 -10 0 0",ink,.63),x,-h)),
      "wind",4+r(5),i),r(270),r(21),.59+r(.74),.25+r(.75))
    })
  }
  function willow() {
    const r=brush(43)
    const trunk=path("M-35 6Q12 -38 -8 -138L-22 -206Q-14 -294 86 -359Q28 -287 14 -248L6 -216Q30 -45 19 -21L56 6L10 -4Z")
      +path("M16 -243Q63 -288 75 -372L73 -320Q129 -379 226 -387Q145 -369 73 -310L52 -265")
      +line("M-2 -19Q12 -73 -11 -198L-2 -253",2,paper,.5)
    // 叶柄沿下垂曲线取点，受风时只摆动枝梢以下。
    return broken(trunk)+[[4,-230,154,-316,286,-276],[68,-320,211,-412,345,-356],
      [22,-273,83,-363,111,-425],[-8,-224,-37,-318,-143,-291]].map(([x,y,c,d,u,v])=>
      path(`M${x} ${y} Q${c} ${d} ${u} ${v} Q${c} ${d+5} ${x} ${y+14}Z`)
      +repeat(14,i=>{
        const t=(i+.42+r(.57))/14, b=1-t
        const px=round(b*b*x+2*b*t*c+t*t*u), py=round(b*b*y+2*b*t*d+t*t*v)
        const length=95+r(143), bow=r(66)-25, end=r(77)
        const strand=line(`M0 0Q${bow} ${round(length*.48)} ${end} ${length}`,1.2)
          +repeat(13,j=>{
            const p=(j+r(.8))/13
            return at(path("M0 0Q-1 18 13 29Q9 14 0 0"),
              round(2*bow*p*(1-p)+end*p*p),round(length*(.96*p+.04*p*p)),
              j%2?.92:-.72,.61+r(.39),.43+r(.54),-r(23))
          })
        return at(motion(strand,"sway",8+r(1),r(1)),px,py,1,.17+r(.62))
      })).join("")
  }
  function pine(seed=77,autumn=false) {
    const r=brush(seed)
    const trunk=path("M-26 8Q-9 -4 7 -33L18 -35Q49 -49 25 -72L28 -88 25 -91Q54 -121 81 -126L87 -135 104 -138Q133 -172 117 -198L89 -218 108 -234 111 -246 144 -271 120 -243 112 -220Q149 -209 141 -174L132 -166 126 -147 104 -126 96 -127Q56 -105 47 -79L52 -68 48 -45 22 -26 13 -10 53 4 2 -3Z")
      +path("M48 -89L-7 -103 -24 -122 -71 -127 -117 -158 -65 -134 -11 -127 1 -111 52 -100ZM119 -170L185 -180 199 -206 229 -203 273 -246 234 -195 206 -197 191 -173 115 -157ZM125 -197L45 -235 -47 -214 35 -241 60 -234 68 -232 122 -213Z")
      +line("M0 -6L38 -53 36 -85 52 -107 113 -141 130 -181 121 -197",3,paper,.55)
      +stroke(r,5,3,48,-58,12)+stroke(r,36,-99,109,-141,9)
    const crowns=[[141,-270,1],[5,-230,.72],[-105,-155,.6],[267,-247,.87],[212,-202,.53],[97,-158,.47],[-31,-131,.49]]
    const needles=crowns.map(([x,y,s])=>at(
      repeat(14,()=>{
        const dx=r(163)-83, dy=r(29)-31
        return line(`M0 0L${round(dx*.63)} ${round(dy*.33)} ${dx} ${dy}`,1.6,ink,.83)
          +repeat(9,()=>at(path("M-13 3L-7 -3 -3 -1 1 -9 2 -2 12 -5 6 -1 17 2 6 1 4 4Z",autumn?(r(10)>4?red:tea):ink,.25+r(.59)),dx+r(38)-17,dy+r(17)-10,.21+r(.96)))
      }),x,y,s)).join("")
    return broken(trunk+needles)+dry(at(trunk,1,0,1,.5)+at(needles,2,0,1,.71))
  }
  function plum() {
    const r=brush(81)
    return broken(path("M-34 3L23 -58 2 -145 103 -192 145 -268 159 -271 116 -177 30 -135 44 -61 99 -26 45 -42 3 7Z")
      +path("M104 -182L255 -211 359 -276 260 -203 97 -170M19 -125L-28 -225 -115 -254 -20 -232 24 -150"))
      +[[125,-215],[238,-204],[321,-250],[-13,-204],[49,-150]].map(([x,y],i)=>at(
        line("M0 0Q61 -81 162 -60M75 -55L96 -132M33 -31L28 -83",2.6)
        +repeat(10,()=>{
          const t=r(100)/100
          return at(repeat(5,j=>at(dot(0,-4,3.5,3.9,red,.8),0,0,1,1,1,j*72))+dot(0,0,1,1,paper),
            round(122*t+40*t*t),round(-162*t+102*t*t+r(14)-7),.44+r(.65))
        }),x,y,i===3?-1:1,1,1)).join("")
  }
  function lotus(seed=84) {
    const r=brush(seed)
    return broken(repeat(10,i=>{
      const h=42+r(148)
      return at(line(`M0 0Q-12 -60 17 -${h}`,2)
        +at(motion(i===5?path("M0 0Q-25 -3 -27 -37L-8 -23 -3 -55 10 -28 31 -47Q33 -8 0 0",red)
          :path("M-78 -16Q-61 -44 -37 -28Q-13 -41 16 -27Q54 -36 79 -6Q64 23 18 9L3 -3 11 12Q-49 24 -78 -16",ink,.82)
          +line("M1 -4L-44 -26M1 -4L52 -17M1 -4L-56 4",1,paper,.38),"wind",4+r(4),i),17,-h),r(440),r(40),.58+r(.64),.55+r(.45))
    }))
  }

  return { bamboo, reeds, willow, pine, plum, lotus }
})()
