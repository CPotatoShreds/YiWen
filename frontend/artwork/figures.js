window.jhfigures = (() => {
  const { ink, paper, red, tea, glow, repeat, round, brush, path, line, dot, at, motion, ripple, smoke } = window.jhink

  function head(hat=false) {
    return path("M-4 2L-5 -8Q1 -16 6 -9L8 -4 6 -4 5 0 2 0 3 5Z")
      + (hat?path("M-19 -7L-3 -19Q4 -16 18 -8Q-5 -5 -19 -7"):dot(-4,-13,3.6,3.5))
  }
  function scholar(coat=ink, pose="stand") {
    const walk=pose==="walk" || pose==="umbrella"
    const leg=path("M-2 0L3 0 2 15 8 18 7 20 -3 19Z")
    const robe=path("M-9 -52L-3 -58 4 -56 9 -44 6 -36 10 -17 15 -8 -6 -5 -22 -8 -14 -21 -8 -37 -13 -29Z",coat)
      +path("M-3 -56L3 -47 5 -51 1 -42Z M-1 -34L-10 -9 -7 -11Z",paper,.68)
      +line("M-8 -35L6 -37",2.6)
      +motion(path("M-6 -39Q-15 -13 -48 -13L-33 -10 -36 -6 -14 -8 0 -32Z",coat,.91),"wind",5)
    const sleeve=path("M-7 -51Q-2 -54 5 -45L17 -45 11 -29 -3 -32Z",coat)
      +line("M-5 -49L2 -42 15 -44",1,paper,.55)
    const umbrella=line("M15 -32L11 -90",1.6)
      +path("M-27 -69Q-11 -82 10 -87Q34 -84 49 -75Q16 -74 -27 -69",red)
      +line("M-18 -72L10 -86 35 -76M10 -86L6 -73",.75,paper,.65)
    return at(walk?motion(leg,"step",1.9):leg,-5,-19,1,1,1,walk?3:0)
      +at(walk?motion(leg,"step",1.9,.95):leg,4,-19,1,1,1,walk?-29:0)
      +at(head(pose==="hat"),1,-57)
      +robe+sleeve+(pose==="umbrella"?umbrella:"")
      +(pose==="staff"?line("M17 -49L23 0",2.2):"")
      +(pose==="back"?path("M-19 -72L-22 -70 -5 -35 -1 -38Z M-21 -60L-12 -65 -11 -63 -21 -58"):"")
      +(pose==="moon"?at(motion(path("M0 0L51 -19 58 -24 0 -2Z"),"reach",12),14,-43):"")
      +(pose==="sweep"?at(motion(line("M0 0L23 36",2)+path("M17 26L19 45 40 43 22 25Z",tea),"reach",4),15,-44):"")
  }
  function seated(pose="qin",coat=ink) {
    return at(head(),-4,-41)
      +path("M-8 -41Q-20 -38 -20 -18L-32 -3 -6 0 26 -1Q37 -23 9 -16L1 -40Z",coat)
      +line("M-5 -38L2 -25 6 -14 18 -15",1,paper,.7)
      +path("M-20 -4L-6 -8 10 -5Z",paper,.54)
      +at(motion(path("M0 -5Q7 -7 14 4L27 6 25 11 17 10 12 17 -3 12Z",coat)
        +line("M0 3L8 10 22 9",1,paper,.66),"reach",pose==="chess"?9:6),-6,-31)
      +(pose==="qin"?path("M-22 -15L43 -18 48 -15 42 -12 -20 -11Z")+line("M-16 -14L40 -16",.9,paper,.85):"")
      +(pose==="tea"?path("M16 -30H29L26 -24H19Z")+at(smoke(),22,-30,.6):"")
      +(pose==="feet"?path("M13 -7L28 -9 33 20 40 23 29 23 22 1 22 24 29 27 18 27Z"):"")
  }
  function ox() {
    return path("M-56 -63Q-31 -77 12 -65L34 -68 51 -58 66 -55 70 -45 57 -41 42 -46Q32 -26 25 -24L30 -1 19 -1 12 -25Q-6 -20 -29 -29L-36 -4 -31 0 -45 0 -42 -18Q-65 -34 -56 -63Z")
      +path("M-25 -33L-13 -1 -23 -1 -33 -25M31 -32L47 -5 41 -2 22 -26Z")
      +path("M44 -59Q10 -66 20 -88Q21 -71 45 -67Q62 -72 64 -91Q75 -69 44 -59")
      +dot(51,-56,1.6,1.5,paper)+line("M60 -55L57 -44Q50 -34 28 -38",1,paper,.68)
      +at(motion(line("M0 0Q-6 6 -6 30L-16 49",3),"step",4),-54,-61)
      +at(head(),-10,-98)+path("M-16 -95Q-25 -84 -22 -65L1 -62 7 -42 13 -44 8 -70 -1 -77 14 -86 9 -92 -4 -86 -7 -96Z",red)
      +line("M-5 -96L31 -84",2)
  }
  function horse(rider=true,donkey=false) {
    const leg=path("M-4 -4L5 1 2 17 3 34 8 40 -1 40 -3 19 -6 13Z")
    const legs=(x,angle)=>at(motion(leg,"step",2.4,x>0?1.2:0),x,-40,1,1,1,angle)
    return at(legs(-27,5)+legs(21,-24)+legs(-20,-27)+legs(27,4)
      +at(motion(path("M0 0Q-21 1 -20 28L-31 47Q-11 38 -10 16L0 8Z"),"wind",3),-33,-57)
      +path("M-36 -33Q-49 -72 -13 -61L15 -59Q26 -61 32 -74Q38 -86 49 -81L58 -75 66 -61 62 -56 45 -65 39 -48Q36 -29 25 -30L13 -39Q4 -32 -17 -41L-25 -28Z")
      +at(motion(path("M0 0Q-20 -1 -35 18L-26 15 -38 22Q-27 22 -13 18Z"),"sway",2.8),41,-79)
      +path(donkey?"M42 -80L32 -104 46 -82 50 -104 50 -78Z":"M43 -79L42 -90 50 -78 25 -68 14 -68 27 -78Z")
      +line("M-36 -45Q-35 -60 -14 -57M24 -47L36 -68",1,paper,.38)
      +line("M55 -75L47 -65Q27 -48 2 -59M60 -67L56 -60",1,paper,.76)
      +dot(53,-73,1,1,paper)
      +(rider?at(at(head(true),1,-35)+path("M-5 -35L4 -33 10 -20 23 -14 20 -11 8 -13 5 -6 17 -3 14 16 19 20 9 20 7 3 -16 3 -9 -22Z",red)
        +motion(path("M-6 -27Q-22 -19 -43 -23L-35 -18 -40 -14Q-23 -8 -6 -18Z",red),"wind",4)
        +line("M19 -12Q36 0 47 -9",1.3),-3,-59):""),0,0,1,1,donkey?.81:1)
  }
  function fisher() {
    return path("M177 189Q189 172 196 144Q198 132 208 128L207 117H224L221 131Q229 134 231 149L239 163Q251 158 256 169L264 185Q223 193 177 189")
      +path("M188 118Q205 109 215 99Q225 111 242 119Q216 124 188 118M216 139Q229 155 247 152L250 158Q234 163 219 157Z")
      +line("M208 133L191 172M213 131L208 156M218 138L225 151",2,paper,.45)
      +line("M241 157Q334 81 377 123",2)+line("M377 123Q380 163 373 204",1.3)
  }
  const figure = art => `<g class="figure">${art}</g>`
  function craft(kind="fisher") {
    // 沿用 InkLandscape.paintBoat 的乌篷、蓑衣及船身轮廓。
    const hull=path("M48 161C102 189 221 203 350 154Q340 182 309 193Q248 211 171 207C101 205 67 189 48 161")
    const cabin=path("M90 182Q95 142 109 141L148 138Q162 138 168 190Z",ink,.68)
      +path("M133 188Q137 140 149 139Q162 141 167 191Z",ink,.75)
    const sail=path("M147 15Q162 77 116 155L277 146Q280 80 147 15",tea,.72)
      +line("M146 7L168 195M149 43L197 45M146 73L233 71M141 103L257 98M128 132L271 124",3)
    const boat=at(hull+(kind==="ice"?"":cabin)+(kind==="sail"?sail:kind==="moored"?at(lamp(),179,176):figure(fisher())),-200,-205)
    const r=brush(19)
    return motion(boat,"bob",6)
      +motion(at(boat,0,7,1,.14,-.37)+repeat(19,()=>dot(r(270)-135,r(29)+5,r(47),1.9,paper,.73)),"water",7)
      +ripple(0,8,3)+(kind==="ice"?figure(motion(dot(173,0,3,6,red),"bob",3)+ripple(173,1,.55)):"")
  }
  function leadHorse() {
    return at(horse(false),0,0,.92)+line("M59 -56Q78 -26 101 -45")
      +at(scholar(ink,"hat"),106,-3,.98)
  }
  function lamp() {
    return motion(dot(0,0,66,66,glow)+dot(0,0,7,12,"#ffe3a7")+dot(0,-12,7,2),"glint",3)
  }
  function roof() {
    return path("M-95 0Q-48 3 -5 -52L0 -65 5 -52Q46 2 95 0L82 9Q0 3 -82 9Z")
      +line("M-78 2Q-42 2 0 -50Q27 -8 78 2M-20 3L0 -47 20 3",1.4,paper,.62)
      +path("M-66 8H66L54 18H-54Z")
  }
  function pavilion() {
    return at(roof(),0,-92)
      +line("M-52 -80V-6M52 -80V-6M-28 -80V-6M28 -80V-6M-62 -29H62",5)
      +path("M-72 -8H72L78 0H-78ZM-50 -78L-50 -53 -25 -78M50 -78L50 -53 25 -78")
  }
  function hut(broken=false) {
    return path("M-81 0V-89H81V0Z","#665d4d")
      +path(broken?"M-121 -72L-82 -112 -28 -117 -32 -85 10 -103 31 -88 50 -111 82 -108 111 -72Z":"M-126 -71L-71 -115H76L119 -71Z")
      +line("M-94 -75H96M-77 -68V0M77 -68V0",6)
      +path("M-31 0V-67H25V0Z")
      +at(lamp(),-5,-33)
      +at(motion(path("M0 0L-20 4 -20 66 0 68Z","#403931"),"wind",6),25,-67)
      +line("M-63 -46H-41M-63 -36H-41M42 -46H64M42 -36H64",5,paper,.58)
  }
  function bridge() {
    return path("M-322 2Q-152 -105 0 -102Q176 -98 322 2H132C83 -107 -92 -105 -129 2Z",ink,.8)
      +line("M-314 -19Q0 -225 314 -19",4)
      +repeat(17,i=>{
        const x=(i-8)*38
        return line(`M${x} ${round(-124+x*x/960)}v28`,4)
      })
  }
  function eaves() {
    return path("M0 0H1200V19Q1046 77 0 138Z")
      +repeat(61,i=>at(path("M0 -6Q11 19 22 -7Z")+line("M2 -3Q10 11 20 -4",1,paper,.51)
        +(i%4?"":motion(dot(11,6,1.8,6,"#545951",.65),"drip",2.6+i%5,i*.31)),i*20,round(137-i*1.18-i*i*.012)))
      +path("M0 136L390 102 267 148 151 257V600H93V130ZM148 158V221L226 151Z",ink,.93)
      +line("M103 152L104 596M114 230L111 312M124 201V505M142 338V422",2,paper,.2)
      +repeat(37,i=>line(`M${i*33} -1l-34 ${round(124-i*2.56)}`,1.5,paper,.17))
  }
  function pennant() {
    return line("M0 0V-147",3)+at(motion(path("M0 0Q27 12 68 3L49 19 72 35Q32 26 0 36Z",red),"sway",3),0,-144)
  }

  return { figure, scholar, seated, ox, horse, fisher, craft, leadHorse, lamp, roof, pavilion, hut, bridge, eaves, pennant }
})()
