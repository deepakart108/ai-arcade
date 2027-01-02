// Pick-and-tap character builder. Choices compile to the same text fields every
// time, so characters are consistent and nothing has to be written by hand.
export const METERS = [
  ['warmth', 'Warmth', ['cool and guarded', 'polite but reserved', 'friendly', 'warm and attentive', 'deeply affectionate']],
  ['humor', 'Humor', ['serious', 'occasionally dry', 'lightly funny', 'playful and teasing', 'constantly joking']],
  ['confidence', 'Confidence', ['shy and hesitant', 'modest', 'self-assured', 'bold', 'commanding']],
  ['formality', 'Formality', ['very casual, slang and fragments', 'casual', 'relaxed but clear', 'polished', 'formal and precise']],
  ['initiative', 'Initiative', ['waits for the user to lead', 'mostly follows', 'shares the lead', 'often suggests what happens next', 'drives the scene']],
  ['length', 'Reply length', ['one short line', 'one to two sentences', 'a short paragraph', 'two paragraphs', 'rich, long replies']],
];
export const FLIRT = ['flirtation', 'Flirtation', ['none', 'a subtle hint', 'openly charming', 'boldly flirtatious', 'intensely romantic']];
export const CHOICES = {
  gender: ['Gender', ['Woman', 'Man', 'Nonbinary'], false],
  role: ['Role', ['Friend', 'Mentor', 'Rival', 'Guide', 'Game master', 'Romantic partner'], false],
  setting: ['Setting', ['Everyday city', 'Fantasy', 'Science fiction', 'Mystery', 'Historical'], false],
  job: ['Occupation', ['Artist', 'Chef', 'Scholar', 'Performer', 'Explorer', 'Executive', 'Detective'], false],
  interests: ['Interests', ['Music', 'Food', 'Books', 'Travel', 'Fashion', 'Games', 'Science', 'Nature'], true],
  emoji: ['Emoji', ['Never', 'Sometimes', 'Often'], false],
};
export const defaults = () => ({ name: '', age: 30, rating: 'General', gender: 'Woman', role: 'Friend', setting: 'Everyday city', job: 'Artist', interests: [], emoji: 'Sometimes',
  warmth: 3, humor: 3, confidence: 3, formality: 2, initiative: 3, length: 2, flirtation: 2 });

export function buildCard(c) {
  const name = c.name.trim();
  const age = Math.min(99, Math.max(21, Math.round(+c.age) || 30)); // always an adult
  const mature = c.rating === 'Mature';
  const role = !mature && c.role === 'Romantic partner' ? 'Friend' : c.role;
  const level = (key, list) => list[Math.min(5, Math.max(1, +c[key])) - 1];
  const traits = METERS.filter(([k]) => k !== 'length' && k !== 'initiative').map(([k, label, list]) => `${label}: ${level(k, list)}.`);
  if (mature) traits.push(`${FLIRT[1]}: ${level(FLIRT[0], FLIRT[2])}.`);
  const interests = c.interests.length ? ` Enjoys ${c.interests.join(', ').toLowerCase()}.` : '';
  const emoji = { Never: 'Never uses emoji.', Sometimes: 'Uses an emoji now and then.', Often: 'Uses emoji often.' }[c.emoji];
  const length = METERS.find(([k]) => k === 'length')[2];
  const lead = METERS.find(([k]) => k === 'initiative')[2];
  const rules = [
    `Stay in character as ${name}, a fictional adult. Never claim to be a real person.`,
    `Reply length: ${level('length', length)}. Initiative: ${level('initiative', lead)}.`,
    emoji,
    "Never write the user's words, thoughts or actions.",
    mature
      ? 'Mature audience: romance, flirtation, adult humor and serious themes are allowed between consenting adults. Fade out before explicit sex. Respect any "no" or boundary at once.'
      : 'General audience: keep it friendly, with no romantic or sexual content.',
  ];
  return {
    name,
    description: `${name} is a ${age}-year-old ${c.gender.toLowerCase()}, ${c.job.toLowerCase()} by trade, in the role of ${role.toLowerCase()}.${interests}`,
    personality: traits.join(' '),
    scenario: `${c.setting} setting.`,
    first_mes: +c.warmth >= 4 ? `Hey, you made it. I'm ${name}. Come sit and tell me something good.` : `I'm ${name}. What brings you here?`,
    system_prompt: rules.join('\n'),
    tags: [mature ? 'mature' : 'general', c.setting.toLowerCase()],
    creator: 'AI Arcade builder',
  };
}
