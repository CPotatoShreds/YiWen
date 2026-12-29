import "./CoverImpressions.css";

const outlines = {
  lacquer: "M24 4H336Q336 19 354 20V231Q337 231 336 247H24Q23 231 6 231V20Q24 19 24 4Z",
  frost: "M7 16L74 12 106 14 189 7 235 8 349 4 346 43 350 97 346 127 349 188 344 218 314 220 303 226 255 225 242 230 153 231 126 238 59 238 9 246 12 220 7 153 10 102Z",
  stele: "M13 61L23 56 23 40 49 36Q70 5 180 4T311 36L337 40 337 56 347 61 347 232 333 246 25 246 13 234Z",
  brush: "M13 46L34 45 21 40 144 22 98 31 263 9 227 17 348 8 304 17 355 15 330 23 347 26 319 34 338 33 336 46 325 51 344 51 332 60 347 61 330 69 340 72 334 79 353 76 335 86 344 88 327 96 336 103 328 107 337 113 332 120 354 118 326 129 341 132 335 138 345 143 330 149 336 160 322 164 350 162 337 168 344 179 306 188 341 184 331 191 348 192 296 206 326 203 211 223 254 220 93 239 136 231 29 249 48 238 13 241 23 224 5 229 17 206 11 161 7 124 16 83 7 91Z",
  moon: "M6 126C6 34 58 4 180 4S354 34 354 126 302 248 180 248 6 218 6 126Z",
  fanleaf: "M3 45Q180 -38 357 45L314 252Q180 204 46 252Z",
};

export function ImpressionDefs() {
  return <svg width="0" height="0" aria-hidden="true" style={{ position: "absolute" }}>
    <defs>
      {Object.entries(outlines).map(([key, d]) => <clipPath id={`cut-${key}`} key={key}><path d={d} /></clipPath>)}
      <filter id="print-fray" x="-5%" y="-5%" width="110%" height="110%">
        <feTurbulence baseFrequency=".08 .18" numOctaves="4" seed="8" result="rough" />
        <feDisplacementMap in="SourceGraphic" in2="rough" scale="6" xChannelSelector="R" yChannelSelector="G" />
      </filter>
      <filter id="print-grain" colorInterpolationFilters="sRGB">
        <feTurbulence type="fractalNoise" baseFrequency=".029 .042" seed="25" numOctaves="5" result="cloud" />
        <feTurbulence type="fractalNoise" baseFrequency=".58" numOctaves="3" seed="4" />
        <feComposite in2="cloud" operator="arithmetic" k2=".61" k3=".39" />
        <feColorMatrix values="0 0 0 0 1  0 0 0 0 .98  0 0 0 0 .93  3.5 0 0 0 -2.1" />
      </filter>
      <radialGradient id="print-wear">
        <stop offset=".58" stopColor="white" stopOpacity=".08" />
        <stop offset="1" stopColor="white" stopOpacity=".56" />
      </radialGradient>
      <mask id="print-edges"><rect width="360" height="260" fill="url(#print-wear)" /></mask>
      <linearGradient id="print-fold">
        <stop stopColor="#300306" stopOpacity=".38" /><stop offset=".47" stopColor="#3c0304" stopOpacity=".1" />
        <stop offset=".51" stopColor="#ffab8a" stopOpacity=".14" /><stop offset="1" stopColor="#ffb394" stopOpacity=".02" />
      </linearGradient>
      <radialGradient id="print-patina" cx=".42" cy=".3" r=".79">
        <stop stopColor="white" stopOpacity=".08" /><stop offset=".65" stopColor="#220707" stopOpacity=".04"/>
        <stop offset="1" stopColor="#180304" stopOpacity=".36" />
      </radialGradient>
    </defs>
  </svg>;
}

export function Impression({ design, initial }: { design: string; initial: string }) {
  const d = outlines[design as keyof typeof outlines];
  const rough = design === "brush" || design === "frost";
  return <svg className="print-face" aria-hidden="true" viewBox="0 0 360 260" preserveAspectRatio="none">
    <g filter={rough ? "url(#print-fray)" : undefined}>
      {design !== "brush" && <path d={d} fill="var(--base)" transform="translate(0 8)" />}
      {design === "frost" && <path d={d} fill="#aa3127" transform="translate(4 4)" />}
      <g clipPath={`url(#cut-${design})`}>
        <path d={d} fill="var(--dye)" />
        {design === "fanleaf" && Array.from({ length: 14 }, (_, i) =>
          <path key={i} d="M151 -30H209L180 692Z" fill="url(#print-fold)" transform={`rotate(${(i - 6.5) * 4.56} 180 692)`} />)}
        {design === "moon" && <>
          <circle cx="248" cy="-31" r="64" fill="#ac3025" filter="url(#print-fray)" />
          <path d={d} fill="none" stroke="#484744" strokeWidth="11" opacity=".36" filter="url(#print-fray)" />
        </>}
        <path d={d} fill="url(#print-patina)" />
        {initial && <text x="271" y="218" textAnchor="middle" transform="rotate(-13 268 134)">{initial}</text>}
        {design === "stele" && <path d="M288 8l-10 29 12 8-6 14 17 12-4 33 8 19-10-18 3-33-18-12 6-14-13-7 9-31Z" filter="url(#print-fray)" fill="#d34b36" />}
        <rect width="360" height="260" filter="url(#print-grain)" mask="url(#print-edges)" />
        <path d={d} fill="none" stroke="var(--scuff)" strokeWidth="5" filter="url(#print-fray)" />
        {design === "lacquer" && <path d={d} fill="none" stroke="#ffdfc1" opacity=".52" strokeWidth="1.1" transform="translate(6 6) scale(.967 .952)" filter="url(#print-fray)" />}
      </g>
    </g>
    {design === "brush" && <path d="M5 39L174 16 71 34ZM143 22L275 6 214 16ZM215 226L349 200 309 212ZM62 251L206 228 167 239ZM6 71L2 178 9 130ZM287 159L359 149 324 158Z" fill="var(--dye)" filter="url(#print-fray)" />}
  </svg>;
}
