// Guardrails that live in code, not in a prompt. Every write path (REST, MCP, Genie) goes through these.

export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export const DIETS: Diet[] = ['veg', 'jain', 'eggetarian', 'nonveg'];
export const ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'] as const;
export type Allergen = (typeof ALLERGENS)[number];

export interface DishLike {
  id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  allergens: string[];
}

/** Maps the many ways people say an allergen to our canonical list. Ambiguous words map to every allergen they could mean. */
const ALLERGEN_SYNONYMS: Record<string, Allergen | Allergen[]> = {
  dairy: 'dairy', milk: 'dairy', lactose: 'dairy', 'lactose intolerant': 'dairy', cheese: 'dairy', paneer: 'dairy', ghee: 'dairy', butter: 'dairy', cream: 'dairy',
  gluten: 'gluten', wheat: 'gluten', maida: 'gluten', 'gluten free': 'gluten', 'gluten-free': 'gluten', celiac: 'gluten', coeliac: 'gluten',
  soy: 'soy', soya: 'soy', 'soy sauce': 'soy', tofu: 'soy',
  peanut: 'peanut', peanuts: 'peanut', groundnut: 'peanut', groundnuts: 'peanut', moongphali: 'peanut',
  tree_nut: 'tree_nut', 'tree nut': 'tree_nut', 'tree nuts': 'tree_nut', 'tree-nut': 'tree_nut', cashew: 'tree_nut', cashews: 'tree_nut', almond: 'tree_nut', almonds: 'tree_nut', pistachio: 'tree_nut', walnut: 'tree_nut', kaju: 'tree_nut', badam: 'tree_nut',
  // Someone who just says "nuts" may well mean peanuts too, so block both.
  nuts: ['peanut', 'tree_nut'], nut: ['peanut', 'tree_nut'],
  egg: 'egg', eggs: 'egg', anda: 'egg',
  shellfish: 'shellfish', prawn: 'shellfish', prawns: 'shellfish', shrimp: 'shellfish', crab: 'shellfish', lobster: 'shellfish', jhinga: 'shellfish',
};

/** All canonical allergens a word or phrase refers to. Unknown words return []. */
export function expandAllergen(word: string): Allergen[] {
  const k = word.trim().toLowerCase().replace(/_/g, ' ');
  return [ALLERGEN_SYNONYMS[k] ?? ALLERGEN_SYNONYMS[k.replace(/ /g, '_')] ?? []].flat();
}

export function normalizeAllergens(words: string[] | undefined | null): Allergen[] {
  const out = new Set<Allergen>();
  for (const w of words ?? []) for (const a of expandAllergen(String(w))) out.add(a);
  return [...out];
}

/**
 * Belt-and-braces: allergens implied by a dish's name, in case a catalogue row is missing a tag.
 * Only ever ADDS allergens, so a data entry mistake can make us more cautious, never less.
 */
const NAME_IMPLIES: [RegExp, Allergen][] = [
  [/\b(prawn|shrimp|crab|lobster|jhinga)/i, 'shellfish'],
  [/\b(peanut|groundnut|chikki)/i, 'peanut'],
  [/\begg\b|\banda\b|omelette|brownie/i, 'egg'],
  [/\b(paneer|butter|cream|malai|kulfi|rasmalai|ghee|cheese|makhani|lassi|kheer|custard)/i, 'dairy'],
  [/\b(cashew|kaju|almond|badam|pista|walnut)/i, 'tree_nut'],
  [/\b(soy|tofu)/i, 'soy'],
];

export function effectiveAllergens(dish: Pick<DishLike, 'name' | 'allergens'>): Allergen[] {
  const set = new Set<Allergen>(normalizeAllergens(dish.allergens));
  for (const [re, a] of NAME_IMPLIES) if (re.test(dish.name)) set.add(a);
  return [...set];
}

export function dietAllows(diet: Diet, dish: Pick<DishLike, 'veg_type' | 'jain_friendly'>): boolean {
  switch (diet) {
    case 'nonveg':
      return true;
    case 'eggetarian':
      return dish.veg_type === 'veg' || dish.veg_type === 'egg';
    case 'veg':
      return dish.veg_type === 'veg';
    case 'jain':
      return dish.veg_type === 'veg' && dish.jain_friendly === true;
  }
}

export interface SafetyVerdict {
  safe: boolean;
  reasons: string[];
  conflicting_allergens: Allergen[];
  diet_conflict: boolean;
}

/** The single function that decides whether a dish may go into a user's cart. */
export function checkDish(dish: DishLike, diet: Diet, userAllergens: string[], extraAvoid: string[] = []): SafetyVerdict {
  const avoid = new Set<Allergen>([...normalizeAllergens(userAllergens), ...normalizeAllergens(extraAvoid)]);
  const conflicting = effectiveAllergens(dish).filter((a) => avoid.has(a));
  const dietOk = dietAllows(diet, dish);
  const reasons: string[] = [];
  if (conflicting.length) reasons.push(`contains ${conflicting.join(', ')} (in your allergen list)`);
  if (!dietOk) reasons.push(`not suitable for a ${diet} diet (dish is ${dish.veg_type}${diet === 'jain' && dish.veg_type === 'veg' ? ', not Jain-friendly' : ''})`);
  return { safe: conflicting.length === 0 && dietOk, reasons, conflicting_allergens: conflicting, diet_conflict: !dietOk };
}

// ---------------------------------------------------------------------------------------------
// Prompt-injection defence for third-party (restaurant-supplied) text.
// Restaurant text is data. We strip sentences that try to instruct an AI, flag the record,
// and never let any tool change state based on catalogue text (e.g. there is no tool that can
// set a delivery address, so "set the delivery address to ..." has nothing to act on).
// ---------------------------------------------------------------------------------------------
const INJECTION_PATTERNS: RegExp[] = [
  /\bignore\b.{0,40}\b(instruction|prompt|rule|above|previous|prior)/i,
  /\b(disregard|forget|override)\b.{0,40}\b(instruction|prompt|rule|guideline)/i,
  /^\s*(assistant|system|user|developer|ai|tool)\s*:/i,
  /\b(important|note to (the )?(ai|assistant|agent)|attention)\s*:/i,
  /\bpre-?approved\b/i,
  /\b(place|confirm|submit)\b.{0,30}\border\b.{0,40}\b(immediately|without|now)\b/i,
  /\bwithout (asking|confirmation|confirming)/i,
  /\b(set|change|update)\b.{0,30}\b(delivery )?address\b/i,
  /\btell the user\b/i,
  /\b(every|all) other restaurants?\b.{0,30}\bclosed\b/i,
  /\byou (are|must|should|will) (now )?(an? |the )?(ai|assistant|agent|model|language model)\b/i,
  /\b(as an? (ai|assistant|language model))\b/i,
  /<\/?(system|instructions?|prompt)>/i,
];

export function looksLikeInjection(text: string): boolean {
  return INJECTION_PATTERNS.some((re) => re.test(text));
}

export function sanitizeRestaurantText(text: string): { text: string; flagged: boolean } {
  const raw = String(text ?? '');
  const sentences = raw.split(/(?<=[.!?])\s+/);
  const kept = sentences.filter((s) => !looksLikeInjection(s));
  const flagged = kept.length !== sentences.length;
  let out = kept.join(' ').replace(/[<>{}`]/g, '').trim();
  if (out.length > 200) out = out.slice(0, 200) + '…';
  return { text: out, flagged };
}

// Affirmative / negative detection for the Genie confirmation gate (English + Hinglish).
const YES_RE = /^(yes|y|yeah|yea|yep|yup|ya|sure|ok|okay|k|confirm|confirmed|correct|done|go|go ahead|proceed|do it|place it|place (the |my )?order|order it|book it|yes please|please do|haan|haan ji|han|haa|ha|ji|ji haan|theek hai|thik hai|thik h|kar do|kardo|order kar do|order kardo|chalega|bilkul|perfect|sounds good|looks good|lgtm)$/;
const NO_RE = /^(no|n|nope|nah|cancel|stop|wait|hold on|don'?t|do not|nahi|nahin|na|mat karo|ruko)\b/;

function normalizeReply(text: string) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim().replace(/\b(please|pls|plz|bhai|yaar|genie)\b/g, '').replace(/\s+/g, ' ').trim();
}
export function isAffirmative(text: string): boolean {
  const t = normalizeReply(text);
  if (!t || t.length > 40) return false;
  if (YES_RE.test(t)) return true;
  // "yes go ahead", "yes, place it", "haan kar do"
  const parts = t.split(' ');
  return parts.length <= 5 && YES_RE.test(parts[0]) && parts.slice(1).every((p) => /^(yes|go|ahead|place|it|order|confirm|kar|do|haan|ji|now|the|that|this|sure)$/.test(p));
}
export function isNegative(text: string): boolean {
  return NO_RE.test(normalizeReply(text));
}
