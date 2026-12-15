window.jhscenes = (() => {
  const { ink, paper, red, tea, wash, haze, glow, repeat, brush, path, line, dot, at, flip, dry, broken, bleed, stroke, motion, ridge, hills, mist, cliff, rocks, river, ripple, shower, leaves, smoke, dust } = window.jhink
  const { bamboo, reeds, willow, pine, plum, lotus } = window.jhgrove
  const { figure, scholar, seated, ox, horse, fisher, craft, leadHorse, lamp, roof, pavilion, hut, bridge, eaves, pennant } = window.jhfigures

  const winter="#e5e7e1", night="#8b958e", rain="#dbdfd5", sand="#f2e1be"
  function birds(x,y,s=1) {
    return at(motion([[0,0],[39,16],[73,35],[122,39],[168,7],[204,-5]].map(([u,v],i)=>
      at(path("M-17 -8Q-5 -7 0 -3Q8 -11 18 -8Q8 -8 0 2Q-6 -5 -17 -8"),u,v,.5+i%3*.22)).join(""),"cloud",21),x,y,s)
  }
  function moon(x=770,y=168,size=76) {
    return dot(x,y,size,size,"#fff9e7")
  }
  function bank(y=495) {
    return at(dry(path("M-8 -15L65 -23 111 -17 270 -9 341 -15 435 1 541 12 339 21 423 35 197 43 266 63 -8 93Z",wash,.75))
      +rocks(381)+at(reeds(53,15),-34,17,.75),0,y)
  }
  function crags(x,y,s,seed=6) {
    const r=brush(seed)
    return at(broken(repeat(22,()=>{
      const u=r(280), v=r(51)-u*.26
      return stroke(r,u,v,u-85-r(106),v+r(96)+21,14+r(35),wash)
    }))+rocks(176,seed),x,y,s,.8)
  }
  function farPines(x,y,s=1) {
    const r=brush(x)
    return at(broken(repeat(51,()=>{
      const u=r(268), h=r(54)*(1-u/312)+8
      return at(path("M-1 0V-51L-5 -44 -3 -52 -11 -49 -1 -66 4 -55 2 -58 12 -44 4 -48 9 -40 2 -42 1 0Z M0 -50L-16 -25 -6 -28 -20 -9 14 -15 9 -25 14 -21Z"),u,r(16),.54+r(.78),.27+r(.68),h/50)
    }))+rocks(244),x,y,s,.71)
  }
  function deck() {
    return dry(path("M-10 -2L309 -4 296 0 259 2 276 11 224 19 202 29 159 35 -10 48Z",wash)
      +line("M-5 -5L282 -6M0 7L263 5M-4 22L220 17M2 37L179 32",3,ink,.65))
  }
  function dunes() {
    const r=brush(198)
    const dune=(d,a)=>dry(path(d,tea,a*.55))+bleed(path(d,tea,a*.72))
    return dune("M-20 300Q103 317 238 266T571 335Q730 360 981 217Q1062 183 1220 171V611H-20Z",.17)
      +dune("M-10 276Q171 258 423 345T958 350L1220 246V610H-10Z",.18)
      +dune("M-15 477Q278 334 578 426Q819 350 1251 309L1210 650H-15Z",.25)
      +dry(repeat(145,()=>at(path("M0 0Q73 -27 193 -31Q75 -24 0 0",tea,r(.12)),r(1270)-110,443+r(166),r(1.6)+.12)))
      +dune("M-10 564Q296 456 794 492T1222 471V620H-10Z",.48)
      +broken(repeat(31,()=>{
        const x=r(1310), y=465+r(160)
        return at(stroke(r,x,y,x-370,y+56,7+r(26),tea),0,0,1,r(.32))
      }))+at(dot(0,0,900,98,haze),662,343,1,.74,1,-5)+dust()
  }
  function footprints(x,y,step,count) {
    return repeat(count,i=>at(dot(0,0,3,1.6,ink,.32),x+step*i,y+i*6+i%2*6,1,1,1,i%2?8:-10))
  }
  function arch() {
    return river(448)+at(broken(bridge()),631,448,.46,.74)+at(bridge(),631,448,.46,.07,-.21)
      +at(rocks(468),-34,449,1.11)+at(rocks(440,32),749,448)
      +farPines(85,438,1.18)+flip(farPines(9,0,.93),1123,444)+ripple(630,476,.78)
  }
  function highlands() {
    return ridge([[-12,168],[64,123],[133,158],[227,80],[264,99],[421,233],[592,318],[712,290],[875,383],[1209,312]],132,.38)
      +at(cliff(126),133,221,-.79,.19,.72)+at(crags(120,328,.77),0,0,1,.22)
      +mist(311)
  }
  function forest() {
    return at(bamboo(15,9),-10,447,1.5,.13,1)
      +flip(bamboo(39,15),1198,467,1.8,.11)
      +mist(427)+ridge([[-22,410],[122,431],[398,463],[582,491],[841,475],[1270,415]],137,.24)
  }
  function lattice() {
    return dry(path("M0 0H1200V600H0ZM40 26V558H1150V26Z",ink,.83)
      +line("M66 44H1127V541H66ZM84 44V539M1109 44V539",4,ink,.79))
  }
  function teaTable() {
    return path("M-87 -53L96 -57 89 -49 -80 -47ZM-64 -48H-55V0H-64ZM57 -51H65V0H57Z")
      +dot(0,-73,27,20)+dot(0,-93,21,3)+dot(0,-99,5)
      +line("M-22 -80Q-52 -98 -34 -74L-20 -68",4)
      +path("M16 -82Q32 -74 42 -93L49 -94Q42 -76 21 -65Z")
      +at(smoke(),44,-94,1.7)+at(lamp(),-5,-34,.62)
  }
  function brook() {
    return hills(346,.29)+river(390)+at(rocks(390),-40,402,1.2)+at(rocks(320,72),855,390)
      +at(reeds(),969,412,.88)+at(rocks(100,87),750,513,1.37)+ripple(810,527)
  }
  function cascade() {
    return ridge([[-20,128],[72,46],[120,99],[227,105],[304,199],[408,152],[600,342]],213,.85)
      +flip(cliff(71),247,88,1.52)+at(cliff(),362,171,1.31)
      +motion(path("M312 184Q345 258 305 462L345 469Q333 361 342 177Z",paper,.88)
        +line("M339 209Q346 338 316 436M354 226L353 418",3,paper),"glint",5)
      +at(rocks(264),-13,463,1.25)+at(rocks(295),389,471,1.06)
      +mist(472)+ripple(355,478,1.7)
  }
  function rampart() {
    return path("M-10 0V-162H395V0H256V-53A45 45 0 0 0 166 -53V0Z",ink,.85)
      +repeat(15,i=>path(`M${i*26} -159v-16h17v16Z`))
      +at(roof(),205,-236,1.35)+path("M119 -160V-217H292V-160Z")
      +line("M139 -199H276M139 -181H276",4,paper,.45)
      +dry(repeat(51,i=>line(`M${i*41%370} ${-4-i*31%150}h${10+i%25}`,1.6,paper,.19)))
  }
  const scenes = {
    水上江湖: {
      泛舟江上: ()=>hills(406,.48)+at(hills(406,.4),0,812,1,.13,-1)+river(412)
        +farPines(48,397,.92)+flip(farPines(19,0,1.32),1247,406)+mist(384)
        +at(craft(),846,489,.27,.83),
      寒江独钓: ()=>ridge([[-12,62],[66,171],[163,298],[298,338],[490,416]],84,.34)
        +ridge([[764,411],[950,374],[1002,283],[1212,204]],77,.23)
        +flip(cliff(),60,149,.51,.27)+mist(355)+river(414)
        +at(rocks(246),-48,409,1,.49)+at(craft("ice"),425,473,.26)+shower(true,96),
      芦汀夜泊: ()=>moon(901,121,39)+hills(363,.39)+river(396)+mist(348)
        +at(craft("moored"),410,474,.41)+at(reeds(52,48),57,483,1.17)
        +at(reeds(32),-28,528,1.37,.61)+at(rocks(365),-19,508)
        +motion(dot(404,486,14,3,glow),"water",4),
      古渡候舟: ()=>hills(384)+river(375)+at(motion(craft(),"ride",49),1008,411,-.13,.65,.13)
        +at(pine(),92,429,1.19)+bank(438)+at(deck(),40,445,.98)
        +figure(at(scholar(),302,440,.31))+dry(line("M360 440L357 477M380 447V482",4))+ripple(370,480,.52),
      远浦归帆: ()=>ridge([[-8,370],[175,311],[230,337],[402,378],[620,399],[965,287],[1099,311],[1210,379]],97,.55)
        +river(408)+mist(370)+flip(farPines(48,0,1.45),1182,403)
        +[[257,461,.21],[428,444,.16],[639,423,.12],[696,419,.084]].map(([x,y,s])=>at(motion(craft("sail"),"ride",28,10+x%7),x,y,s,.77)).join(""),
      柳岸送别: ()=>hills(400,.38)+river(387)+bank(478)+at(willow(),77,470,1.07)
        +figure(at(scholar(),430,482,.32))+at(motion(craft(),"ride",40),774,460,.23),
      荷塘听雨: ()=>hills(362,.37)+at(dry(pavilion()),926,382,.34,.57)+farPines(957,382,.88)
        +river(386)+at(craft("moored"),741,445,.21)+shower()
        +repeat(13,i=>ripple(i*92,422+i*41%168,.53))+at(lotus(),-16,579,1.19)+flip(lotus(2),1224,607,.78)
    },
    山林隐逸: {
      竹里抚琴: ()=>hills(387,.36)+forest()+at(bamboo(33,7),72,459,1.2,.61)
        +crags(67,519,1.27)+at(rocks(138),360,478)+figure(at(seated(),495,473,.44))
        +at(bamboo(14,4),-64,538,1.19)+at(reeds(53,16),25,571,1.5)+leaves(),
      松下对弈: ()=>hills(366,.37)+mist(353)+crags(133,505,1.5)+at(rocks(355),238,460)
        +at(pine(),211,461,1.41)+figure(at(seated("chess"),470,453,.44)
          +flip(seated("chess"),509,453,.44)+path("M477 442H502V446H477ZM483 446H496V457H483Z")),
      临流濯足: ()=>brook()+at(pine(),105,397,1.06,.85)+crags(-13,455,1.1)
        +dry(path("M241 413L279 399 454 398 446 412 305 433Z",wash))
        +figure(at(seated("feet"),439,401,.41)+ripple(449,413,.37)),
      倚杖听泉: ()=>brook()+cascade()+crags(764,482,.89)+flip(pine(),1153,415,.73)
        +figure(flip(scholar(ink,"staff"),840,463,.31)),
      松间明月: ()=>moon(743,185,69)+brook()+motion(dot(680,223,317,57,haze),"cloud",31,9)
        +crags(-11,518,1.38)+at(pine(),91,483,1.49)
        +motion(repeat(14,i=>dot(718+i*51%57,429+i*11,8+i*29%33,.98,paper,.56)),"water",7),
      山亭观云: ()=>highlands()+at(cliff(),806,218,1.38)+crags(1053,434,1.46,58)
        +at(dry(pavilion()),840,219,.38,.93)+figure(flip(scholar(),842,216,.27))
        +at(pine(),923,260,.53)+mist(506)
    },
    行旅与归途: {
      烟雨独行: ()=>hills(391,.61)+at(cliff(),1019,193,1.33,.42)+mist(339)
        +broken(path("M-10 419L184 403 314 443 850 377 1204 313V601H0Z",wash,.47)
          +path("M52 600Q317 484 597 450L918 377Q761 432 580 472L193 600Z",rain,.85))
        +farPines(912,382,.87)+figure(at(motion(scholar(ink,"umbrella")+ripple(0,0,.59),"stride",14),524,479,.36))
        +crags(-28,565,1.16)+at(reeds(89),-55,603,1.25)+shower(false,122),
      踏雪寻梅: ()=>hills(368,.29)+figure(footprints(676,454,-15,24)+at(scholar(ink,"walk"),686,453,.32))
        +flip(plum(),1098,468,1.21)+crags(917,487,.82)+leaves(red)+shower(true),
      骑驴过桥: ()=>hills(380,.42)+arch()+figure(at(motion(horse(true,true),"ride",24),620,402,.29))
        +at(willow(),17,458,.98),
      长亭送别: ()=>hills(368,.38)+mist(314)+broken(path("M0 600L994 378 331 600Z",wash,.27))
        +at(dry(pavilion()),389,472,.53)+figure(at(scholar(),445,473,.33)+flip(scholar(),478,474,.31)
          +at(horse(false),558,478,.39))+at(willow(),9,481,1.1)+at(rocks(550),-17,487),
      雪夜归人: ()=>hills(383,.52)+at(dry(hut()),921,442,.59)+flip(pine(),1160,451,1.29)
        +farPines(636,441,.81)+at(rocks(267),856,449)
        +dry(line("M852 442V414H816V442M808 415H860M822 418V441M829 418V441",3))
        +at(lamp(),844,422,.35)+figure(footprints(379,490,-10,17)
          +at(motion(scholar(ink,"hat"),"ride",26),398,486,.33))+shower(true,138),
      驿路风尘: ()=>dunes()+at(dry(hut()),981,374,.24,.48)+at(pennant(),954,358,.32)
        +at(reeds(63),13,540,.86,.66)+figure(at(motion(leadHorse(),"ride",38),387,498,.33))
    },
    檐下人间: {
      檐下听雨: ()=>hills(395,.57)+river(422)+mist(381)+flip(willow(),1230,427,.87,.73)
        +shower(false,116)+at(dry(eaves()),-51,-36,.85,.86,1)+bank(482)+at(deck(),-30,477)
        +figure(at(seated("tea"),149,471,.58))+at(reeds(61),-73,546,.82)
        +repeat(7,i=>ripple(498+i*101,485+i*33%104,.77)),
      孤灯夜读: ()=>moon(854,145,45)+hills(417)+river(430)+mist(403)
        +flip(bamboo(54,6),1204,559,1.14,.33)+bank(455)
        +at(pine(),58,444,1.25,.86)+at(dry(hut()),342,449,.88)
        +at(path("M-36 -64H34V-3H-36Z","#c1a27b")+at(lamp(),21,-23,.65)
          +figure(at(seated("read"),-13,-5,.57))+line("M-38 -7H36M-37 -61H34",4),342,449,.83)
        +at(reeds(),-30,492,1.13),
      临窗煮茶: ()=>hills(409,.55)+at(cliff(),971,203,.91,.54)+mist(353)
        +at(bamboo(13,3),948,571,.86,.47)+lattice()+at(teaTable(),241,542,.64),
      溪桥酒肆: ()=>hills(363,.47)+arch()+at(dry(hut()),291,441,.45)+at(dry(hut()),388,444,.59)
        +at(smoke(),380,380,.85)+at(pennant(),443,438,.41)+flip(reeds(),1215,522,1.32),
      山寺暮钟: ()=>highlands()+at(dry(pavilion()),838,315,.54,.8)+at(roof(),764,297,.66,.82)
        +ridge([[300,471],[497,333],[842,305],[1203,253]],206,.92)+farPines(553,324,.91)
        +flip(pine(),1144,347,.82)+crags(879,395,1.4)+mist(416)+birds(184,176,.72),
      庭院扫叶: ()=>hills(406,.29)+broken(path("M-10 373L1208 319V536H-10Z",wash,.53)
        +line("M-8 368L1208 313",8))+at(pine(87,true),220,512,1.43)+crags(113,556,1.16)
        +figure(at(scholar(ink,"sweep"),740,508,.38))
        +repeat(58,i=>dot(756+i*39%174,511+i*23%18,2+i%6,1.3,tea,.64))+leaves(tea)
    },
    侠客名场面: {
      竹林对峙: ()=>hills(416,.21)+forest()+at(bamboo(48,7),-20,469,1.25,.58)+flip(bamboo(3,6),1195,461,1.26,.66)
        +figure(at(scholar(ink,"back"),370,490,.39)+flip(scholar(ink,"back"),823,483,.34))
        +at(bamboo(61,4),48,540,1.09)+flip(bamboo(36,5),1167,574,1.31)
        +at(reeds(),0,590,1.17)+flip(reeds(),1200,595,1.08)+leaves(),
      崖边负剑: ()=>flip(highlands(),1200,0)+flip(cliff(),392,274,1.67)+flip(pine(),291,313,.68)
        +figure(at(scholar(ink,"back"),372,274,.34))+mist(547),
      月下试剑: ()=>moon(610,185,82)+hills(412,.4)+mist(395)+at(rocks(643),235,488,1.2)
        +flip(pine(),1132,477,1.04)+crags(897,526,1.2)+figure(at(scholar(ink,"moon"),548,482,.37))+leaves(),
      古桥相逢: ()=>hills(381,.48)+arch()+figure(at(scholar(),544,416,.31)+flip(scholar(),718,416,.31))
        +flip(willow(),1172,467,.93),
      风雪破庙: ()=>hills(388,.51)+flip(cliff(),114,186,.94,.52)+at(dry(hut(true)),363,469,.84)
        +at(rocks(301),120,477,.97)+farPines(49,456,.88)+figure(flip(scholar(ink,"hat"),726,498,.39))+shower(true,153),
      孤城策马: ()=>hills(427,.48)+at(dry(rampart()),-17,439,.56,.72)+at(pennant(),149,348,.39)
        +farPines(155,445,.73)+at(rocks(326),-28,441,1,.56)+figure(flip(motion(horse(),"ride",21),980,493,.28))+dust()
    },
    天地苍茫: {
      大漠孤骑: ()=>dot(293,176,42,42,"#b6542e",.47)+dunes()
        +figure(at(motion(horse(),"ride",41),782,502,.31))+at(reeds(28,11),-25,613,.59),
      关山望月: ()=>moon(815,163,73)+highlands()+at(dry(rampart()),97,439,.47,.82)
        +at(pennant(),146,361,.4)+figure(at(scholar(),276,364,.23))
        +ridge([[-12,460],[154,426],[295,456],[376,441],[661,500],[1023,539],[1222,504]],162,.97)
        +at(reeds(),57,560)+mist(223),
      平沙落雁: ()=>river(393)+broken(path("M0 353L393 391 889 396 1232 438 896 432 644 409 0 397Z",tea,.57))
        +ridge([[-32,294],[166,340],[287,311],[653,393],[839,362],[1230,313]],62,.19)
        +birds(435,319,.9)+birds(158,147,.5)+at(reeds(),-45,453,.86)+flip(reeds(),1246,568,1.31)
        +ripple(728,450,1.23),
      雪岭行客: ()=>ridge([[-5,252],[169,76],[260,213],[452,36],[677,271],[830,112],[927,247],[1082,85],[1205,196]],196,.59)
        +mist(308)+broken(path("M0 581L268 490 473 482 492 446 732 391 1041 350 725 400 516 453 482 491 287 506 65 611Z",ink,.55))
        +figure(repeat(4,i=>at(motion(scholar(ink,"staff"),"ride",53),539+i*47,442-i*11,.25-i*.021)))
        +shower(true,128),
      秋原牧笛: ()=>hills(352,.37)+dry(path("M0 360Q335 512 634 451T1204 380V600H0Z",tea,.38))
        +flip(pine(458,true),1110,405,.86)+figure(at(ox(),530,472,.31))
        +at(reeds(37),-39,594,1.3)+at(reeds(128),783,593,1.29)+birds(174,132,.68),
      云海孤峰: ()=>ridge([[591,457],[788,342],[966,175],[1022,162],[1208,33]],198,.29)+at(cliff(),776,196,1.56)+at(pine(),884,226,.51)
        +figure(flip(scholar(red),808,196,.29))+mist(501)
    }
  }
  const first = ["泛舟江上","寒江独钓","竹里抚琴","烟雨独行","山亭观云","檐下听雨","竹林对峙","大漠孤骑"]
  const grounds = {
    寒江独钓:winter, 踏雪寻梅:winter, 雪岭行客:winter,
    荷塘听雨:rain, 烟雨独行:rain, 檐下听雨:rain, 竹林对峙:rain,
    芦汀夜泊:night, 松间明月:night, 雪夜归人:night, 孤灯夜读:night, 风雪破庙:night, 月下试剑:night, 关山望月:night,
    大漠孤骑:sand, 驿路风尘:sand, 孤城策马:sand
  }
  const materials = {
    山石地形: {
      远山:()=>hills(), 孤峰:()=>at(cliff(),493,110,1.22), 溪石:()=>at(rocks(),273,318,2),
      坡岸:()=>bank(354), 沙丘:dunes, 关山:highlands
    },
    草木: {
      斜松:()=>at(pine(),477,493,1.29), 风竹:()=>at(bamboo(),453,580,.87),
      垂柳:()=>at(willow(),424,507,1.09), 老梅:()=>at(plum(),357,483,1.1),
      芦苇:()=>at(reeds(),337,491,1.95), 荷叶:()=>at(lotus(),304,422,1.32),
      秋树:()=>at(pine(32,true),461,507,1.45)
    },
    人物坐骑: {
      倚杖:()=>at(scholar(ink,"staff"),600,448,4), 撑伞:()=>at(scholar(ink,"umbrella"),563,481,4),
      抚琴:()=>at(seated(),555,411,5), 听雨:()=>at(seated("tea"),546,413,5),
      负剑:()=>at(scholar(red,"back"),608,439,4), 行客:()=>at(scholar(ink,"walk"),604,450,4),
      骑马:()=>at(horse(),590,488,2.99), 候马:()=>at(horse(false),590,445,3.43),
      骑驴:()=>at(horse(true,true),590,471,3.33), 牧童:()=>at(ox(),590,462,2.72),
      雁阵:()=>birds(271,278,2.67), 垂钓:()=>at(fisher(),-337,-223,3.44),
      牵马:()=>at(leadHorse(),490,426,3.25), 弈者:()=>at(seated("chess",red),592,440,5)
    },
    建筑器物: {
      乌篷舟:()=>at(craft(),582,398,2.46), 钓舟:()=>at(craft("ice"),567,386,2.54),
      帆船:()=>at(craft("sail"),608,438,1.77), 拱桥:()=>at(bridge(),600,386,1.43),
      山亭:()=>at(pavilion(),600,468,2.29), 深檐:eaves, 柴门小屋:()=>at(hut(),600,461,2.72),
      城关:()=>at(rampart(),312,511,1.44), 酒旗:()=>at(pennant(),525,456,2.23),
      窗框:lattice, 茶炉:()=>at(teaTable(),600,481,2.44), 灯火:()=>at(lamp(),600,310,3.6)
    },
    天气水气: {
      流云:()=>mist(344), 斜雨:()=>shower(), 疏雪:()=>shower(true),
      茶汽:()=>at(smoke(),585,491,4), 风沙:dust, 落叶:leaves, 月轮:()=>moon(600,300,159)
    },
    水面: {
      江水:()=>river(264), 涟漪:()=>ripple(600,300,5), 溪流:brook, 山泉:cascade
    }
  }

  return { scenes, first, grounds, materials, night }
})()
