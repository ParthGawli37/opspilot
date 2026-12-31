import type { ExtractedItem, ItemType, Message, Priority } from './types.ts';
import { clip, tokens } from './text.ts';

/** The built-in reader, used when no AI key is set. It recognises common phrasing in English and in Hindi written with English letters. */
const NEG = /\b(not|n't|cannot|can't|yet|pending|until|once|when|if|after|will be|still|waiting|unless|before|should be|nahi|nahin|abhi|baaki)\b/i;
const HARD_BLOCK = /\b(blocked|stuck|can'?t (proceed|continue|test|start|move)|cannot (proceed|continue|test|start|move)|unable to (proceed|continue|test|start))\b/i;
const SOFT_BLOCK = /\b((nahi|nahin|nai) (aa|ho|chal|mil|kar|khul) (raha|rahe|rahi|paa)|(abhi tak )?(nahi|nahin) (mila|mili|aaya|aayi|hua|hui)|kaam (nahi|nahin)|(issue|error|problem|dikkat|dikat) (aa|ho|hai)|(expire|expired|fail|band|down|kharab|crash) ho (gaya|gayi|gaye|raha)|atka|atki|(not|n't) (been )?(sent|received|shared|working) yet|(build|deploy(ment)?|payment|test|api|login|job|webhook)s? (has )?failed|(throwing|returning|giving) (a |an )?(\d{3}|errors?)|not working|keeps failing|is failing|are failing|is down|throwing (an )?error|getting (an? )?\w* ?error|waiting (on|for))\b/i;
const APPROVAL = /\b(approval|approve|approved|sign[- ]?off)\b/i;
const APPROVAL_OPEN = /\b(pending|await|awaiting|waiting|need|needs|please|pls|kindly|require|required|still|yet)\b/i;
const DECISION = /\b(we('ve| have)? decided|let'?s go with|(we|i)('ll| will) go (ahead )?with|has been finali[sz]ed|finali[sz]ed on|agreed to|(we|i)('re| are|'m| am) going with|final (hai|kar diya|ho gaya))\b/i;
const DONE = /\b((is|are|has been|have been|was|were)( now| already)? (done|complete|completed|live|active|activated|approved|resolved|fixed|submitted|credited|verified|registered)|(have|has|'ve|i|we) (already |just )?(shared|sent|submitted|uploaded|credited|fixed|resolved|completed|deployed|activated)|(completed|done) (the|with)|(ho|kar|bhej|de|mil) (gaya|gayi|gaye|diya|diye|di|chuka|chuki)|ready hai)\b|\b((pushed|deployed|merged|fixed|uploaded|shipped) (the|it|to|a))\b|\w+ (done|sent|shared|submitted|deployed|merged|fixed|completed)[.!]*$/i;
const PROGRESS = /\b(started (working|on)|working on|in progress|under review|being (reviewed|processed))\b/i;
const COMMIT = /\b(will do (it|this|that)|(karke|karkey) (batata|batati|bhejta|bhejti)|ho (jayega|jaega|jayegi|jaegi)|(i|we)('ll| will| shall|'m going to|'re going to| am going to| are going to)|will (share|send|update|get back|confirm|activate|fix|check|complete|submit)|let me (check|get back|share)|(kar|bhej|de|bata) (dunga|dungi|doonga|doongi|denge|dege|dega|degi))\b/i;
const REQUEST = /\b(please|pls|plz|kindly|can you|(can|could) (someone|anyone|somebody)|could you|would you|need you to|we need|i need(?! to (go|leave|run)\b)|need the|send me|share the|(bhej|kar|de|bata|karwa|dekh|check kar) (do|dena|dijiye|dijiyega|lo|lena)|bhejo|bhejiye|batao|bataiye|remind me|can we (get|have)|ready for (your )?review)\b|^(need|send|share|check|review|update|fix) (?!to\b|this out)\w+/i;
const REQUIREMENT = /\b(requires?|must (have|be|include)|mandatory|is required|are required)\b/i;
const URGENT = /\b(urgent|urgently|asap|immediately|critical|top priority|jaldi|turant)\b/i;
const DAYS = 'aaj|kal|parso|parson|monday|tuesday|wednesday|thursday|friday|saturday|sunday|somwar|mangalwar|budhwar|guruwar|shukrawar|shaniwar|raviwar';
/** "Friday tak" means by Friday. On its own, "kal" can also mean yesterday, so it only counts with a request or a promise. */
const HINDI_DEADLINE = new RegExp(`\\b((?:${DAYS}|\\d{1,2} (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*) tak)\\b`, 'i'); const HINDI_DAY = /\b(aaj|kal|parso|parson)\b/i;
const DEADLINE = /\b(?:by|before|on|until|till|due|within|in|latest by)\s+((?:the )?(?:eod|cob|end of (?:the |this )?(?:day|week|month)|eow|eom|today|tonight|tomorrow|(?:next |this |coming )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|week)|\d+ (?:hours?|days?|weeks?)|\d{1,2}(?:st|nd|rd|th)?(?: of)? (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(?: \d{4})?|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d{1,2}(?:st|nd|rd|th)?(?:,? \d{4})?|\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?))\b|\b(eod|end of day|today|tomorrow)\b/i;

const LEAD = /^(hi|hello|hey|dear|ok|okay|sure|yes|also|and|so|but|just|quick (one|note)|update|fyi|thanks|thank you|good (morning|afternoon|evening))\b[\s,:!.-]*/i;
const FILLER = /^(bhai|yaar|sir|hum|main|mai|jaldi se|need|remind me to|can we (?=get|have)|please|pls|plz|kindly|can you|could you|would you|i need you to|need you to|we need you to|i will|i'll|we will|we'll|let me|i'm going to|we're going to|will|also|i'm(?= blocked| stuck| unable)|i am(?= blocked| stuck| unable))\s+/i;

function titleFrom(sentence: string, type: ItemType, deadline: string | null): string {
  let t = sentence.replace(/@/g, '').replace(/^\s*(?:[-*•▪●]+|\d+[.)])\s*/, '').trim();
  for (let i = 0; i < 4; i++) t = t.replace(LEAD, '').trim();
  if (type !== 'question') {
    if (deadline) t = t.replace(new RegExp(`\\s*\\b(by|before|on|until|till|due|within|in|latest by)?\\s*${deadline.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'), '');
    t = t.replace(/^[A-Z][a-z]+,\s+(?=(please|pls|kindly|can|could)\b)/, '');
    for (let i = 0; i < 3; i++) t = t.replace(FILLER, '').trim();
    t = t.replace(/^(we|i) need (?!to\b)/i, 'Provide ').replace(/\s+from your (side|end)\b/i, '').replace(/[.?!,;:\s]+$/, '');
  }
  t = clip(t, 110);
  return t ? t[0].toUpperCase() + t.slice(1) : clip(sentence, 110);
}

function classify(s: string): [ItemType, number] | null {
  const asks = s.trim().endsWith('?');
  if (HARD_BLOCK.test(s) && !/\b(not|no longer) blocked\b/i.test(s)) return ['blocker', 0.8];
  if (DECISION.test(s)) return ['decision', 0.7];
  if (DONE.test(s) && !NEG.test(s) && !SOFT_BLOCK.test(s) && !/^(well|nicely) done/i.test(s) && !asks) return [APPROVAL.test(s) ? 'approval_granted' : 'completion', 0.75];
  if (APPROVAL.test(s) && APPROVAL_OPEN.test(s)) return ['approval_needed', 0.7];
  if (REQUEST.test(s)) return ['request', 0.7];
  if (SOFT_BLOCK.test(s) && !asks) return ['blocker', 0.62];
  if (COMMIT.test(s) && !asks) return ['commitment', 0.7];
  if (PROGRESS.test(s) && !asks) return ['status_update', 0.6];
  if (REQUIREMENT.test(s) && !asks) return ['requirement', 0.6];
  if (asks) return ['question', 0.7];
  return null;
}

const MARKED = /^\s*(?:[-*•▪●✅✔➡️]|\d+[.)|]|\|)\s*\S/u;
export function extractWithRules(m: Pick<Message, 'id' | 'body' | 'sender' | 'is_me' | 'partial'>, opts: { isDocument?: boolean } = {}): ExtractedItem[] {
  const out: ExtractedItem[] = [];
  const text = m.body.replace(/<?This message was edited>?/gi, '').trim(); const rows = text.split(/\n+/);
  // A long list of points or a pasted table is an announcement or notes. Only plain requests in it count.
  const listed = !opts.isDocument && rows.filter((r) => MARKED.test(r)).length >= 5;
  const sentences = text.split(/\n+|(?<=[.!?])\s+(?=\S)/).map((s) => s.trim()).filter((s) => s.length > 5 && s.length < 600);
  for (const s of sentences) {
    const hit = classify(s);
    if (!hit) continue;
    const [type, base] = hit;
    if (!opts.isDocument && /\|.*\|/.test(s)) continue; // A row of a table.
    if (listed && !(type === 'request' && /^\W*(\d+[.)]\s*)?(please|pls|plz|kindly|can you|could you|need you)\b/i.test(s))) continue;
    if (opts.isDocument && !['requirement', 'request', 'approval_needed'].includes(type)) continue;
    const dl = HINDI_DEADLINE.exec(s) ?? DEADLINE.exec(s) ?? (type === 'request' || type === 'commitment' ? HINDI_DAY.exec(s) : null);
    const deadlinePhrase = dl ? (dl[1] ?? dl[2]) : null;
    const title = titleFrom(s, type, deadlinePhrase);
    let confidence = base;
    if (tokens(title).size < 2) confidence -= 0.25; // "I'll do it" says nothing about what
    if (m.partial) confidence -= 0.15;
    if (opts.isDocument) confidence -= 0.2;
    const priority: Priority = URGENT.test(s) ? 'urgent' : type === 'blocker' ? 'high' : 'normal';
    out.push({
      messageId: m.id, type, title, detail: '', quote: s, owner: null,
      blockedPerson: null, vendor: null, project: null, deadlinePhrase, priority,
      confidence: Math.max(0.1, Math.round(confidence * 100) / 100), relatedTaskId: null,
    });
  }
  return out;
}
