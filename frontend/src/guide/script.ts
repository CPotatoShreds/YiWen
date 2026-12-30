export const presets = [
  {
    name: "照溪娘", bio: "溪畔洗镜的少女，认得水里每一张脸，唯独认不出自己。",
    art: "借影渡", effect: "借水中倒影换位，避开近身的一击。",
    detail: "须先看清自己的倒影。换位后水面起皱，待波纹平复才能再借。",
  },
  {
    name: "白七郎", bio: "纸扎铺里走出的白衣郎，袖里藏着半城的旧灯笼。",
    art: "灯下客", effect: "点亮一盏纸灯，唤出一道循声而动的假身。",
    detail: "假身能替人引开追兵，却没有影子。灯灭即散，遇雨难用。",
  },
  {
    name: "温砚", bio: "替山鬼写信的书生。天亮前要把借来的字一一还回去。",
    art: "封字诀", effect: "在物上写一个止字，使它暂时停在原处。",
    detail: "只对无生命之物有效，一次只能留一个字。墨干或字迹被抹去，物便复动。",
  },
];

export const chapters = [
  ["初见蓑翁", "sail", "/home"],
  ["异闻录", "createHero", "/yiwenlu"],
  ["入世集", "world", "/home"],
  ["小天下集", "volumes", "/scenarios"],
] as const;
export type Chapter = typeof chapters[number][1];

export type Cue = {
  target?: string;
  readyOn?: string;
  inputs?: string;
  title?: string;
  hint?: string;
  lines?: string[];
  next?: string;
  field?: "required" | "optional";
  example?: string;
  choice?: "hero" | "art";
  observe?: boolean;
  options?: string;
  back?: string;
  route?: string;
};

const save = ".codex__edit-actions .btn-primary";
const start = ".journal footer .btn-primary";
const create = ".codex__create button";
const entryInputs = ".codex__name-input, .codex__edit textarea";
export const script: Record<string, Cue> = {
  sail: {},
  boat: { readyOn: ".home-gate", target: ".guide-boat", next: "meet" },
  meet: { lines: [
    "小友，方才那阵雾里，你可看见了什么？",
    "这世间，有人能借一池月色渡河，也有人能把一场雨收进袖里。凡人只当是传说，我却亲眼见过。",
    "我是谁？唤我蓑翁便好。来，接着这本书。",
  ], next: "gift" },
  gift: { lines: [
    "此书名叫《异闻录》。把你遇见的奇人、见识过的奇术收录其上，便可借用他们的力量。",
    "我送你一百墨迹。参悟奇术、推演和猜测都要用墨，记得每日来签到添些。",
    "翻开书，这就去收录你的第一位奇人吧。",
  ], next: "book" },
  book: { target: 'a[href="/yiwenlu"]', next: "createHero" },
  createHero: { target: create, hint: "从奇人篇起笔。", next: "hero" },
  hero: { lines: [
    "先写奇人的名号。奇人的简要介绍，可写下身世、性格等，也可留空。",
  ], choice: "hero", next: "saveHero" },
  saveHero: { target: save, inputs: entryInputs, hint: "收录这位奇人。" },
  arts: { target: ".codex__tab:last-child", next: "createArt", route: "/yiwenlu?p=ability" },
  createArt: { target: create, next: "art" },
  art: { lines: [
    "先给奇术取个名号，再用一句话写清效果。详述可以写它如何施展、有什么限制，也可以留空。",
  ], choice: "art", next: "saveArt" },
  saveArt: { target: save, inputs: entryInputs, hint: "收录后会用墨迹参悟奇术。" },
  heroes: { target: ".codex__tab:first-child", hint: "回到奇人篇，将奇术交给他。", next: "edit", route: "/yiwenlu?p=character" },
  edit: { target: '.codex__actions [title="编辑"]', hint: "点笔，编辑这位奇人。", next: "equip" },
  equip: { target: ".codex__pick-item", hint: "选中刚收录的奇术。每人最多装配四门。", next: "saveGear" },
  saveGear: { target: save, hint: "点「保存」，完成装配。" },
  home: { target: ".nav-back", hint: "回到渡口。", next: "world" },
  world: { lines: ["人已到，术也齐了。纸上的本事，终归得去世间试一试。"], next: "worldIntro" },
  worldIntro: { readyOn: 'a[href="/levels"]', lines: [
    "这部《入世集》记着一篇篇江湖遭遇。每篇都有自己的场景、规矩和要达成的目标。",
    "带上异闻录里的奇人，看看对手，写下应对之策。推演会按双方的奇术和行动展开，并依篇中的条件判定结果。",
  ], next: "enter" },
  enter: { target: 'a[href="/levels"]', next: "catalog" },
  catalog: { readyOn: "a.level-row", lines: [
    "这些篇目依次开放。达成这一篇的胜利条件，下一篇便可翻阅。我们先从第一篇试起。",
  ], next: "level" },
  level: { target: "a.level-row", next: "sceneIntro" },
  sceneIntro: { readyOn: ".scene .passage", lines: [
    "左页记着此地的来由。下方「规则」写的是从头到尾都要遵守的约束，右页可看对手的来历与装配了几门奇术。",
    "尚未看破的奇术只显示门数。先读眼前的规则，再点「胜利条件」，弄清要做到什么才算赢。",
  ], next: "victoryTab" },
  victoryTab: { target: '.scene [role="tab"]:last-child' },
  opponent: { target: ".opponent footer .btn-primary", next: "journalIntro", route: "?pair=23" },
  journalIntro: { readyOn: ".journal .journal-head", lines: [
    "这页就是你的案头。别忘了回来翻「线索」：每一门奇术的猜测点评都会记在这里，初来时空白也无妨。",
    "「记录」留着这一篇的往期对局。以后可以回读正文，也能把旧局的奇人和策略带回起笔页。先点开看一眼，再翻回线索。",
  ], next: "recordsTab" },
  recordsTab: { target: '.journal [role="tab"]:last-child' },
  cluesTab: { target: '.journal [role="tab"]:first-child' },
  prepare: { target: start, next: "draftIntro", route: "?pair=34" },
  draftIntro: { readyOn: ".draft .fighter-detail", lines: [
    "到了起笔页。右边名册里只列装配了奇术的奇人，点名字可选他出战。",
    "点名字旁的小箭头，可回异闻录细看他的介绍和装配。先去看看，再回来写一笔应对之策。",
  ], next: "inspectFighter" },
  inspectFighter: { target: ".draft .fighter-detail" },
  fighterInfo: { readyOn: ".codex__view", lines: [
    "这里能看到这位奇人的来历和他装配的奇术。知道他有什么手段，临场下笔才有分寸。现在回起笔页选人。",
  ], next: "fighterReturn" },
  fighterReturn: { target: ".nav-back", next: "fighter" },
  fighter: { target: ".draft .fighter-row .codex__item", next: "strategy" },
  strategy: { target: ".draft textarea", field: "optional", example: "先借树木遮身，留心对方起手的动作。待他露出破绽，再用奇术脱身。", hint: "写下应对之策，留白则由奇人自行应对。", next: "launch" },
  launch: { target: ".draft footer .btn-primary", hint: "开始推演，按实际用量消耗墨迹。", back: "strategy" },
  battle: { target: ".scenario-book:has(.failed-sheet) .scenario-adjourn__actions button:first-child, [role=alert] button", hint: "静候落笔。若未成卷，可在原局重试。" },
  ask: { lines: [
    "胜负已分。你从对手的行迹里，瞧出了几分门道？",
    "有时候，各路奇术太过诡谲，难以看透，可点击此处唤我出来为你解答一二。",
    "入世集每局落定，无论胜负，都添三次猜测机会，留在这一篇里。得到一回点评，便用去一次。",
  ], next: "summon" },
  summon: { target: ".guess-fab", hint: "点小舟，唤蓑翁。", next: "guess" },
  guess: { target: ".guess-window textarea", hint: "说说你猜的奇术效果。", field: "required", example: "他似乎能在近身时突然加快动作，打人一个措手不及。", next: "submitGuess" },
  submitGuess: { target: ".guess-submit", hint: "道出猜测，静候点评。", back: "guess" },
  feedback: { target: ".guess-log", observe: true, hint: "看过点评，再决定下次从何处猜起。", next: "verify" },
  verify: { lines: ["点评里说中了几处，还得另行检定看破。积攒线索，待有把握时再试。", "看破对手的全部奇术，便能通读这场推演的全文。且随我回渡口吧。"], next: "lock", route: "/home" },
  lock: { lines: ["你看，那边还有一部《小天下集》。每卷各有天地，别的异闻师会在卷中留下奇人刻印。", "过了入世集前三篇，便可去挑战这些刻印，或留下自己的，等人来会。山水有相逢，去吧。"], next: "waiting" },
  volumeInvite: { title: "小天下集已开卷", hint: "可要蓑翁领你选卷、识刻印，走一遍挑战与刻印的门道？" },
  volumes: { lines: ["这里便是小天下集。各卷的境遇、规矩和胜负条件各异。今日只带你走一遍，不会开战，也不落印。"], next: "volume" },
  volume: { target: ".volume-gallery", options: ".volume-cover", hint: "从卷架挑一卷，看看卷里的天地。", next: "roster" },
  roster: { target: ".scenario-roster-grid:has(.scenario-roster-card)", options: ".scenario-roster-card", hint: "选一枚奇人刻印，看看他留下的招式。", next: "challenge" },
  challenge: { target: start, hint: "起笔，看看如何挑战。", next: "preview", route: "?pair=34" },
  preview: { target: ".draft footer .btn-primary", observe: true, hint: "选好奇人、写下策略后，便可在这里挑战。今日先不动手。", next: "volumeBack" },
  volumeBack: { target: '.nav-back[aria-label="返回卷"]', next: "compose" },
  compose: { target: ".scenario-roster-section a.btn-primary", hint: "试着留下自己的刻印。", next: "imprint" },
  imprint: { target: ".imprint .codex__item", hint: "选一位奇人。刻印会记下他此刻的模样与奇术。" },
  guidance: { target: ".imprint textarea", hint: "给他留下应战策略，也可留白。", field: "optional", next: "publish" },
  publish: { target: ".imprint footer .btn-primary", observe: true, hint: "正式刻印后，旁人便可来挑战。此处只作演示，不会发布。", next: "done" },
};

// Resume previously stored editor checkpoints at the combined form step.
export function currentGuideStep(step: string) {
  if (step === "invite") return "sail";
  if (step === "heroName" || step === "bio") return "saveHero";
  if (step === "artName" || step === "effect" || step === "detail") return "saveArt";
  return step;
}
