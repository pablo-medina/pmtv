export function Globe({ small = false }: { small?: boolean }) {
  return (
    <div className={`globe-art ${small ? 'small' : ''}`} aria-hidden="true">
      <div className="orbit orbit-one" />
      <div className="orbit orbit-two" />
      <svg viewBox="0 0 500 500" fill="none">
        <defs>
          <radialGradient id={small ? 'sphere-small' : 'sphere'} cx="34%" cy="30%" r="75%">
            <stop stopColor="#515d52" />
            <stop offset=".55" stopColor="#25342e" />
            <stop offset="1" stopColor="#10221e" />
          </radialGradient>
          <clipPath id={small ? 'clip-small' : 'clip'}>
            <circle cx="250" cy="250" r="185" />
          </clipPath>
        </defs>
        <circle
          cx="250"
          cy="250"
          r="185"
          fill={`url(#${small ? 'sphere-small' : 'sphere'})`}
          stroke="#8baf92"
          strokeOpacity=".25"
        />
        <g
          clipPath={`url(#${small ? 'clip-small' : 'clip'})`}
          stroke="#a5b99b"
          strokeOpacity=".19"
          strokeWidth=".8"
        >
          {[42, 96, 147].map((radius) => (
            <ellipse key={radius} cx="250" cy="250" rx={radius} ry="185" />
          ))}
          {[125, 175, 225, 275, 325, 375].map((y) => (
            <ellipse key={y} cx="250" cy={y} rx="185" ry="26" />
          ))}
          <path d="M65 250h370M250 65v370" />
          <g fill="#b4c6a2" fillOpacity=".2" strokeOpacity=".3" strokeLinejoin="round">
            <path d="m92 151 30-15 18 10 20-17 28 11 12 23 35 9-4 26-23 9-17 31-28 4-16-27-24-11-8-32-17-4z" />
            <path d="m190 248 26 1 13 21 29 15 3 27-17 20-8 35-23 30-14-14-2-39-18-31-8-38z" />
            <path d="m257 129 34-17 33 10 17-10 30 13 30 31 23 5 19 36-13 22-34-1-22 20-25-11-8 26-26 7-15-24-28-6 7-30-16-19z" />
            <path d="m278 221 26 13 23 1 22 31-3 36-22 38-22 12-8-25-17-24-9-39z" />
            <path d="m370 333 26-13 28 17 3 29-30 8-23-14z" />
          </g>
        </g>
        <g fill="#f4b790">
          <circle cx="283" cy="176" r="4" />
          <circle cx="161" cy="199" r="4" />
          <circle cx="216" cy="339" r="4" />
          <circle cx="368" cy="216" r="4" />
        </g>
        <path
          d="M216 339Q300 175 368 216M161 199Q230 117 283 176"
          stroke="#f4b790"
          strokeOpacity=".5"
          strokeDasharray="3 5"
        />
      </svg>
      <div className="globe-satellite">
        <span />
      </div>
    </div>
  );
}
