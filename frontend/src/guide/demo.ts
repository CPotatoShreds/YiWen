import { currentGuideStep, script } from "./script";

const opening = "/home";
const book = "/yiwenlu";
const arts = "/yiwenlu?p=ability";
const hero = "/yiwenlu/characters/hero";
const level = "/levels/forest";
const draft = level + "?pair=34";
const battle = level + "/battle?run=lesson";
const volume = "/scenarios/ferry";
const challenge = volume + "/rosters/guard";

export const demoGroups = [
  { name: "初见蓑翁", path: opening, steps: {
    sail: "小舟入场", boat: "点小舟", meet: "初见对话", gift: "赠书", book: "打开异闻录",
  }},
  { name: "异闻录", path: book, steps: {
    createHero: "新建奇人", hero: "奇人预设", saveHero: "收录奇人",
    arts: "切到奇术篇", createArt: "新建奇术", art: "奇术预设", saveArt: "收录奇术", heroes: "回到奇人篇", edit: "编辑奇人",
    equip: "装配奇术", saveGear: "保存装配", home: "返回首页",
  }},
  { name: "入世集", path: opening, steps: {
    world: "回到首页", worldIntro: "入世集亮相与介绍", enter: "打开入世集", catalog: "篇目介绍", level: "选择第一篇",
    sceneIntro: "场景与对手", victoryTab: "查看胜利条件", opponent: "打开线索",
    journalIntro: "线索与记录介绍", recordsTab: "查看记录", cluesTab: "返回线索", prepare: "起笔",
    draftIntro: "推演准备介绍", inspectFighter: "查看奇人", fighterInfo: "奇人详情", fighterReturn: "返回起笔",
    fighter: "选择出战奇人", strategy: "填写策略", launch: "开始推演", battle: "等待成卷",
    ask: "介绍猜测", summon: "点开小舟", guess: "填写猜测", submitGuess: "提交猜测",
    feedback: "查看点评", verify: "讲解检定", lock: "讲解小天下集解锁",
  }},
  { name: "小天下集", path: "/scenarios", steps: {
    volumeInvite: "解锁后邀请", volumes: "小天下集对话", volume: "挑选卷", roster: "选择刻印",
    challenge: "起笔", preview: "挑战预览", volumeBack: "返回卷", compose: "进入刻印", imprint: "刻印奇人",
    guidance: "填写刻印策略", publish: "发布前说明",
  }},
] as const;

const paths: Record<string, string> = {
  arts: hero, createArt: arts, art: arts, saveArt: arts,
  heroes: "/yiwenlu/abilities/art", edit: hero, equip: hero, saveGear: hero, home: hero,
  catalog: "/levels", level: "/levels", sceneIntro: level, victoryTab: level, opponent: level,
  journalIntro: level + "?pair=23", recordsTab: level + "?pair=23", cluesTab: level + "?pair=23", prepare: level + "?pair=23",
  draftIntro: draft, inspectFighter: draft, fighterInfo: hero + "?level=forest", fighterReturn: hero + "?level=forest",
  fighter: draft, strategy: draft, launch: draft,
  battle, ask: battle, summon: battle, guess: battle, submitGuess: battle, feedback: battle, verify: battle,
  roster: volume, challenge, preview: challenge + "?pair=34", volumeBack: challenge + "?pair=34", compose: volume,
  imprint: volume + "/rosters/new", guidance: volume + "/rosters/new", publish: volume + "/rosters/new",
};

export const demoSteps = demoGroups.flatMap(group =>
  Object.entries(group.steps).map(([step, label]) => ({ step, label, path: paths[step] ?? group.path, group: group.name })),
);

const requested = import.meta.env.DEV && location.pathname === "/guide-preview/run"
  ? new URLSearchParams(location.search).get("step") ?? "sail" : null;
export const demo = requested === null ? null : demoSteps.find(item => item.step === currentGuideStep(requested) && script[item.step]) ?? demoSteps[0];
export const demoUnlock = demo?.group === "小天下集";
