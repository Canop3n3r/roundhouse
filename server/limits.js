export const LIMITS = {
  html: 200_000,
  title: 80,
  nick: 20,
  chat: 500,
  idea: 1000,
  players: 8,
  bots: 8,
  stateBytes: 32_000,
  eventBytes: 8_000,
  scoreDelta: 25,
  finalScore: 500,
  timerMin: 500,
  timerMax: 120_000,
  jobTimeoutMs: 180_000,
};

export const COLORS = [
  '#ff4d2e',
  '#e6b325',
  '#8fd18a',
  '#5ec8e6',
  '#c58bff',
  '#ff8fb8',
  '#f0a36b',
  '#d6f58a',
];

export const BUILTINS = [
  {
    key: 'typing-race',
    title: 'Typing race',
    blurb: 'Type the line. Fastest fingers win.',
  },
  {
    key: 'quick-draw',
    title: 'Quick draw',
    blurb: 'One player draws. Everyone else guesses.',
  },
  {
    key: 'buzzer',
    title: 'Buzzer',
    blurb: 'Wait for green, then hit it first.',
  },
];
