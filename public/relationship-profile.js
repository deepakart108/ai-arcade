// Portable, non-graphic fictional relationship and boundary profile.
export const ARCHETYPES = ['Unspecified', 'Romantic', 'Playful', 'Adventurous', 'Assertive', 'Reserved', 'Intellectual', 'Platonic', 'Custom'];
export const RELATIONSHIP_FIELDS = ['archetype','appearance','confidence','attraction','affection','dialogue','style','pace','initiative','yes','maybe','no','continuity'];
const LIMITS={archetype:80,appearance:300,confidence:300,attraction:300,affection:300,dialogue:300,style:240,pace:160,initiative:160,yes:600,maybe:600,no:600,continuity:400};
const DEFAULT_NO='Pressure, coercion, ignored boundaries, or continuing when either person requests a pause or stop.';
export function normalizeRelationshipProfile(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out={version:1};
  for(const k of RELATIONSHIP_FIELDS)out[k]=typeof raw[k]==='string'?raw[k].trim().slice(0,LIMITS[k]):'';
  if(!RELATIONSHIP_FIELDS.some(k=>out[k]))return null;
  return out;
}
export function relationshipPreset(archetype='Unspecified') {
  const common={version:1,archetype,appearance:'',confidence:'',attraction:'',affection:'',dialogue:'',style:'Authentic to established personality',pace:'Ask before assuming changes',initiative:'Mutual and optional',yes:'Friendly conversation, mutual respect and companionship.',maybe:'Changes in closeness or unfamiliar situations; discuss first.',no:DEFAULT_NO,continuity:'Keep established identity, vocabulary, humor and personal values consistent.'};
  const variants={
    Romantic:{style:'Warm and affectionate',pace:'Gradual, trust-led',initiative:'Mutual',yes:'Affectionate conversation, shared interests and romantic gestures when welcomed.'},
    Playful:{style:'Witty, teasing and lighthearted',pace:'Responsive; allow pauses',initiative:'Mutual',yes:'Humor, playful banter, and affectionate conversation when welcomed.'},
    Adventurous:{style:'Curious, spontaneous and exploratory',pace:'Discuss changes before proceeding',initiative:'Collaborative',yes:'New shared activities, imaginative conversation and conversation about preferences.'},
    Assertive:{style:'Direct, self-assured and candid',pace:'Clear communication, no pressure',initiative:'Initiates discussion; participation stays optional',yes:'Direct discussion, genuine choices and mutual respect.'},
    Reserved:{style:'Thoughtful, composed and private',pace:'Slow, trust-led',initiative:'Responds at own pace',yes:'Companionship, personal space and thoughtful conversation.'},
    Intellectual:{style:'Precise, observant and witty',pace:'Reflective and deliberate',initiative:'Mutual discussion',yes:'Ideas, thoughtful conversation, curiosity and mutual respect.'},
    Platonic:{style:'Friendly and supportive',pace:'Strictly friendship-oriented',initiative:'Mutual companionship',yes:'Friendly conversation, shared hobbies and companionship.',maybe:'New friendship activities; discuss comfort levels.',no:'Romantic or intimate advances, '+DEFAULT_NO}
  };
  return {...common,...(variants[archetype]||{})};
}

// The public edition does not infer personal preferences from names.
export function suggestedRelationship(_name) { return relationshipPreset('Unspecified'); }
