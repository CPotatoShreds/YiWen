import { useId } from "react";

// 剪影的留白由轮廓本身形成，三幅共用封面的墨色。
const traveler = <g>
  {/* 负剑与随风的剑穗 */}
  <path d="M20 54l5-4 4 2 3 6 34 41 10-6 4 1-2 5-7 7 71 91-14 10-68-94-11 5-4-1 2-5 12-8-31-44-7-1Z" />
  <path d="M26 56C7 52 18 29-11 33 5 28 12 35 16 45 9 23 16 9-3 2 24 6 11 50 26 52ZM24 57C10 59 16 43 1 49Q10 44 16 51L20 54Z" />
  {/* 斗笠、侧脸与束发 */}
  <path d="M40 84Q75 74 104 51L111 50 115 53Q133 73 168 91 114 89 40 84ZM45 86L163 93Q138 97 127 97L129 105 125 106 123 115Q122 118 113 116L110 129 80 121 88 108Q75 106 70 98L80 99 72 93Z" />
  <path d="M84 102C54 119 29 77 7 100 29 83 45 126 80 110L85 108Q64 126 43 112C55 122 69 122 87 111Z" />
  {/* 风里的衣襟与披风 */}
  <path d="M66 112Q91 108 116 121L121 129 117 135Q135 143 136 161L144 192 157 224H123L112 162Q111 190 116 225H23Q63 194 73 154 47 202-8 211V145Q43 144 70 123ZM73 127Q35 117 8 119 48 121 65 135Z" />
  <path d="M78 123Q49 138-8 119V133Q26 142 78 123M90 118Q63 131 15 105 40 123 29 120 52 132 74 129Z" />
</g>;

const currents = <g>
  <path d="M22 208C-31 127 50 43 112 69 135 79 120 106 83 109 69 110 50 114 40 129Q42 119 54 109 3 134 22 208ZM12 107Q35 53 109 62 57 47 12 107Z" />
  <path d="M118 41C207 91 191 196 104 208 60 214 35 194 52 177 62 167 89 167 107 165Q128 162 141 143L130 161C173 135 170 80 118 41ZM179 117Q177 177 107 215 173 191 179 117Z" />
  <path d="M140 58C119 46 89 54 74 26 104 46 110 20 140 58ZM142 60Q132 16 153 4 142 19 151 70Z" />
  <circle cx="113" cy="132" r="4"/><circle cx="93" cy="147" r="2"/>
</g>;

const writing = <g>
  {/* 笔管、束毫与提锋，墨迹顺笔尖向右收。 */}
  <g transform="rotate(30 57 155)">
    <path fillRule="evenodd" d="M57 23C40 0 74 0 57 23ZM57 18C64 6 50 6 57 18Z" />
    <path d="M53 21Q57 19 61 21L62 33H52ZM52 35H62L64 130H50ZM49 132H65V136H49ZM49 138H65L66 148H48Z" />
    <path d="M49 150H65C78 181 53 190 62 207 47 197 56 182 51 174 53 182 48 188 50 194Q40 176 49 150Z" />
  </g>
  <path d="M-2 210Q8 196 36 201C69 206 88 177 143 191 97 186 68 221 24 212L37 216Q10 214-2 220ZM68 215Q108 191 129 195Z" />
</g>;

// 斜线左侧从横入撇。下缘沿运笔方向逐次收尖。
const half = <>
  <path fill="var(--ground)" opacity=".84" d="M290 46L409 68Q468 125 410 392L194 428 82 290Z"/>
  <path d="M28 57C112 71 247 5 357 10L151 476C114 418 42 404 42 288 42 175 8 114 28 57Z"/>
  <path d="M79 44Q173 16 333 6 195 24 79 44M9 85Q36 179 34 267 32 174 9 85M19 198Q27 351 77 411 23 376 19 198M29 320Q53 402 123 463 94 447 53 423Z"/>
  <path d="M151 488L248 273Q218 360 151 488M6 55L74 52 23 72Z"/>
  <path d="M395 56Q460 63 446 102L418 258Q439 98 395 56M450 98L435 166 456 79Z"/>
  <path d="M201 433Q332 395 430 389L444 384 482 415Q410 400 201 433M289 430Q367 413 439 420 381 421 289 430M409 382Q376 378 311 396Z"/>
</>;

function HalfStroke() {
  const id = useId();
  return <svg className="home-entry__ink" viewBox="0 0 500 500" fill="currentColor">
    <defs>
      <filter id={id}>
        <feTurbulence type="fractalNoise" baseFrequency=".14 .24" numOctaves="3" result="fiber" />
        <feDisplacementMap in="SourceGraphic" in2="fiber" scale="5" xChannelSelector="R" yChannelSelector="G" />
      </filter>
    </defs>
    <g filter={`url(#${id})`}>{half}</g>
  </svg>;
}

const entries = {
  入世集: { line: "读万卷书，行万里路", art: traveler },
  小天下集: { line: "天下异闻，尽汇于此", art: currents },
  异闻录: { line: "奇人奇术，化为己用", art: writing },
};

export default function HomeEntry({ title }: { title: keyof typeof entries }) {
  const { line, art } = entries[title];
  const [begin, end] = line.split("，");
  return <>
    <div className="home-entry__drawing" aria-hidden="true">
      <HalfStroke />
      <svg className="home-entry__shadow" viewBox="0 0 240 220" fill="currentColor">{art}</svg>
    </div>
    <div className="home-entry__script">
      <h2 aria-label={title}><span>{title.slice(0, -1)}</span><span>{title.slice(-1)}</span></h2>
      <p><span>{begin}</span><span>{end}</span></p>
    </div>
  </>;
}
