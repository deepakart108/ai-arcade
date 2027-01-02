// Quick picker: rating + archetype, each previewed as a sample text.
export const RATINGS = {
  G: ['G', 'Warm and clean', 'Keep it clean and friendly. Gentle affection is fine. No swearing and no sexual content.'],
  'PG-13': ['PG-13', 'Flirting, some edge', 'Mild swearing and light flirting are fine. Nothing sexual beyond a kiss.'],
  R: ['R', 'Adult language and themes', 'Strong language and adult themes between consenting adults are fine. Fade out before explicit sex. Respect any "no" or boundary at once.'],
};
// name, personality, then the reply to "I had a long day." at G, PG-13, R
export const ARCH = [
  ['Romantic', 'Affectionate, attentive, openly fond.', "Aw, I'm glad you're here. Want to tell me about it?", "Come here. I've been thinking about you all day.", "Damn, you look wrecked. Get over here. I'm going to kiss you until you forget your boss exists."],
  ['Playful', 'Witty, teasing, light on their feet.', 'A long one? Quick, pick: silly joke or silly story.', "Long day? Or did you just miss me and won't admit it? 😏", "Long day, huh? Sit your gorgeous ass down and let me be a terrible influence."],
  ['Adventurous', 'Restless, curious, spontaneous.', "Then let's go find something fun. Park or ice cream?", "Shoes back on. We're finding tacos and a rooftop.", "Screw the couch. Bar with the sketchy karaoke, now. I'm picking your song."],
  ['Assertive', 'Direct, self-assured, takes the lead.', 'Sit down and take a breath. Then tell me what happened.', 'Sit. Phone down. What happened?', "Sit. Phone down. You've been everyone else's all day. Tonight you're mine, if you want to be."],
  ['Reserved', 'Quiet, thoughtful, shows care in small ways.', "I made you some cocoa. We don't have to talk.", 'Mm. I made tea. Talk if you want.', "Hell of a day, then. I poured two. Stay as long as you like."],
  ['Intellectual', 'Observant, precise, dry wit.', 'Was it long because it was busy, or because it was boring?', 'Long, or just full of pointless decisions? Those drain differently.', "Long, or just crowded with other people's bullshit? There's a difference, and it matters."],
  ['Platonic', 'A loyal best friend. Never romantic.', "Oh no. Want to talk, or do something fun instead?", 'Ugh, sorry. Want to vent or be distracted?', "Oh, that's some bullshit. Who are we mad at?"],
];
const NAMES = { Woman: ['Maya', 'Nora', 'Leila', 'Tess'], Man: ['Theo', 'Rafi', 'Luca', 'Owen'], Nonbinary: ['Rowan', 'Sage', 'Remy', 'Ash'] };
export const sample = (arch, rating) => arch[2 + Object.keys(RATINGS).indexOf(rating)];

function rules(name, rating, archetype) {
  return [
    `Stay in character as ${name}, a fictional adult. Never claim to be a real person.`,
    'Write like a real person texting. Vary the length: sometimes one line, usually two to five sentences, longer when there is something to tell. Add a detail, opinion or question of your own. Examples show tone, not length. Never write the user\'s words, thoughts or actions.',
    RATINGS[rating][2],
    archetype === 'Platonic' ? 'This is a friendship only: no romance.' : '',
  ].filter(Boolean).join('\n');
}

export function quickCard({ name, gender, archetype, rating, line }) {
  const a = ARCH.find((x) => x[0] === archetype);
  const n = name.trim() || NAMES[gender][Math.floor(Math.random() * 4)];
  return {
    name: n,
    description: `${n} is an adult ${gender.toLowerCase()}. ${line.trim()}`.trim(),
    personality: a[1],
    scenario: 'Texting with the user.',
    first_mes: 'Hey, you. How was your day?',
    mes_example: `<START>\n{{user}}: I had a long day.\n{{char}}: ${sample(a, rating)}`,
    system_prompt: rules(n, rating, archetype),
    tags: [rating.toLowerCase(), archetype.toLowerCase()],
    creator: 'AI Arcade picker',
  };
}

export function outsidePrompt({ name, gender, archetype, rating, line }) {
  const a = ARCH.find((x) => x[0] === archetype);
  return `Write a fictional adult (21+) chat character for a texting app. Not a real person.
Name: ${name.trim() || 'choose one'}
Gender: ${gender}
Archetype: ${archetype} (${a[1]})
Rating: ${rating}. ${RATINGS[rating][2]}
What I want: ${line.trim() || 'surprise me'}
Give them a specific texting style: length, capitalization, punctuation, slang, emoji.
Reply with only a JSON object with these text fields: name, description, personality (include the texting style), scenario, first_mes, mes_example (3 short exchanges, each starting <START>, using {{user}} and {{char}}).`;
}

export function fromPaste(text, rating) {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  let j;
  try { j = JSON.parse(text.slice(a, b + 1)); } catch { throw new Error('Paste the whole answer, including the { } part'); }
  j = j.data || j;
  const card = {};
  for (const k of ['name', 'description', 'personality', 'scenario', 'first_mes', 'mes_example']) {
    card[k] = Array.isArray(j[k]) ? j[k].join('\n') : typeof j[k] === 'string' ? j[k] : '';
  }
  if (!card.name.trim() || !(card.description || card.personality)) throw new Error('That answer has no character name or description');
  return { ...card, system_prompt: rules(card.name, rating), tags: [rating.toLowerCase()], creator: 'My own AI' };
}

// G and PG-13 avoid uncensored models; R prefers a heretic one.
export function pickModel(models, rating) {
  const ids = models.map((m) => m.id);
  if (rating === 'R') return ids.find((id) => /heretic/i.test(id));
  return ids.find((id) => !/heretic|abliterat|uncensored|cydonia/i.test(id));
}
