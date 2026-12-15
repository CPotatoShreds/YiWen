const { paper, painting } = window.jhink
const { scenes, first, grounds, materials, night } = window.jhscenes

const byId = id => document.getElementById(id)
const page = byId("page")
const tabs = document.querySelectorAll("nav button")
const scaleInput = byId("scale").querySelector("input")
const alphaInput = byId("alpha").querySelector("input")
const figures = byId("figures").querySelector("input")
const reduced = matchMedia("(prefers-reduced-motion: reduce)")
const allScenes = Object.assign({}, ...Object.values(scenes))
const gallery = {首批八景:Object.fromEntries(first.map(name=>[name,allScenes[name]])), ...scenes}
let library = gallery
let group, names, index

function choices(id, values, choose) {
  byId(id).replaceChildren(...values.map((name,i)=>{
    const button = document.createElement("button")
    button.textContent = name
    button.onclick = ()=>choose(i)
    return button
  }))
}
function mark(buttons, selected) {
  Array.from(buttons).forEach((button,i)=>button.setAttribute("aria-pressed",String(i===selected)))
}
function adjust() {
  const layer = page.querySelector("#subject")
  if (!layer) return
  layer.setAttribute("opacity",alphaInput.value/100)
  layer.setAttribute("transform",`translate(600 300) scale(${scaleInput.value/100}) translate(-600 -300)`)
}
function showFigures() {
  const layers = page.querySelectorAll(".figure")
  byId("figures").hidden = library===materials || !layers.length
  layers.forEach(layer=>layer.setAttribute("display",library===materials || figures.checked ? "inline" : "none"))
}
figures.onchange = showFigures
function select(i) {
  index = (i+names.length)%names.length
  const title = names[index]
  const single = library===materials
  const art = group[title]()
  const background = single ? (["茶汽","流云","疏雪","月轮","灯火"].includes(title)?night:paper) : grounds[title]
  page.innerHTML = painting(title, single ? `<g id="subject">${art}</g>` : art, background, single?paper:background)
  showFigures()
  scaleInput.value = alphaInput.value = 100
  byId("title").textContent = title
  byId("position").textContent = `${index+1} / ${names.length}`
  mark(byId("list").children,index)
}
function openGroup(i) {
  group = Object.values(library)[i]
  names = Object.keys(group)
  mark(byId("groups").children,i)
  choices("list",names,select)
  select(0)
}
function openLibrary(i) {
  library = i===0 ? gallery : materials
  byId("scale").hidden = byId("alpha").hidden = i===0
  mark(tabs,i)
  choices("groups",Object.keys(library),openGroup)
  openGroup(0)
}
function playback() {
  byId("pause").disabled = reduced.matches
  byId("pause").textContent = reduced.matches ? "已减少动态效果" : page.classList.contains("still") ? "继续动效" : "暂停动效"
}
byId("previous").onclick = ()=>select(index-1)
byId("next").onclick = ()=>select(index+1)
byId("pause").onclick = ()=>{
  page.classList.toggle("still")
  playback()
}
reduced.onchange = playback
scaleInput.oninput = alphaInput.oninput = adjust
tabs.forEach((button,i)=>button.onclick=()=>openLibrary(i))
byId("download").onclick = ()=>{
  const svg = page.firstElementChild.cloneNode(true)
  // 单件只导出墨迹，去掉衬纸与纸纹，保留动效和缩放。
  if (library===materials) svg.querySelectorAll(":scope > rect").forEach(rect=>rect.remove())
  svg.querySelectorAll('.figure[display="none"]').forEach(layer=>layer.remove())
  const file = new Blob([new XMLSerializer().serializeToString(svg)], {type:"image/svg+xml"})
  const link = document.createElement("a")
  link.href = URL.createObjectURL(file)
  link.download = names[index]+".svg"
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),30000)
}
openLibrary(location.hash==="#materials" ? 1 : 0)
playback()
