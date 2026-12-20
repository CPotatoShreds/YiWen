const byId = id => document.getElementById(id)
const air = byId("air")
const cue = byId("cue")
const play = byId("play")
const choices = document.querySelectorAll(".choices button")
const papers = [
  { sound:"潮声", file:"tide", verse:"一夜潮声到枕边", seconds:18 },
  { sound:"鸟鸣", file:"grove", verse:"枝头留得一庭秋", seconds:20 },
]
let current = 0

function listen(audio) {
  byId("notice").textContent = ""
  audio.play().catch(error=>{
    if (error.name!=="AbortError") byId("notice").textContent = "未能播放声音，请检查浏览器的音频权限。"
  })
}
function updatePlay() {
  play.setAttribute("aria-pressed",String(!air.paused))
  play.textContent = (air.paused ? "听" : "暂停") + papers[current].sound
}
play.onclick = ()=>air.paused ? listen(air) : air.pause()
air.onplay = air.onpause = updatePlay
choices.forEach((button,i)=>{
  button.onclick = ()=>{
    if (i===current) return
    const playing = !air.paused
    current = i
    const {file,verse,seconds} = papers[i]
    const image = button.querySelector("img").src
    choices.forEach(item=>item.setAttribute("aria-pressed",String(item===button)))
    byId("landscape").src = byId("paper").href = image
    byId("name").textContent = button.textContent
    byId("verse").textContent = verse
    byId("length").textContent = `${seconds} 秒循环`
    air.src = byId("loop").href = file+".wav"
    if (playing) listen(air)
    updatePlay()
  }
})

const effects = [
  ["leaf","展卷","纸页轻翻"],
  ["seal","落印","印石叩案"],
  ["pool","推演","水滴入池"],
  ["dawn","看破","清弦渐起"],
]
let replay = 0
function clearCue() {
  byId("effects").querySelector(".playing")?.classList.remove("playing")
}
cue.onended = cue.onerror = clearCue
for (const [file,name,sound] of effects) {
  const item = document.createElement("div")
  item.className = "effect"
  item.innerHTML = `
    <button aria-label="试听${name}，${sound}">
      <img src="${file}.svg" alt="">${name}
    </button>
    <div class="files">
      <a download href="${file}.svg" aria-label="下载${name}动效">动效 SVG</a>
      <a download href="${file}.wav" aria-label="下载${sound}音效">音效 WAV</a>
    </div>`
  const button = item.querySelector("button")
  button.onclick = ()=>{
    clearCue()
    button.classList.add("playing")
    // 给独立 SVG 新的播放时间轴，离线打开时也能重播。
    button.querySelector("img").src = `${file}.svg?play=${++replay}`
    cue.src = file+".wav"
    listen(cue)
  }
  byId("effects").append(item)
}

// 本地文件链接在部分浏览器里会直接打开，保留原来的试听页。
if (location.protocol==="file:") {
  document.querySelectorAll("a[download]").forEach(link=>{
    link.target = "_blank"
    link.rel = "noopener"
    link.textContent = link.textContent.replace("下载","查看")
    if (link.ariaLabel) link.ariaLabel = link.ariaLabel.replace("下载","查看")
    link.removeAttribute("download")
  })
}
document.addEventListener("visibilitychange",()=>{
  if (document.hidden) {
    air.pause()
    cue.pause()
    clearCue()
  }
})
