// Whether the PC reads something written in this move. The rule that its words are given stood among the others and was kept to in
// 11 of 30 replies with no line for them, so it is said last, on that Turn alone (ticket 290). About one move in eleven.
// shortcut: by English words; other languages keep the rule among the others.
const PAGE =
  "letters?|notes?|packets?|sheets?|pages?|leaf|leaves|envelopes?|papers?|notices?|messages?|slips?|cards?|inscriptions?|telegrams?|reports?|scrolls?|registers?|ledgers?|journals?|diary|diaries|decrees?|contracts?|lists?|rolls?|entry|entries|daybooks?|notebooks?|parchments?|posters?|plaques?";
// Not a move that says it won't, nor a question, as the line sent would have the PC read what the player had them leave shut.
const NOT = "(?<!(?:\\b(?:not|never|without|instead of|refus(?:e|es|ing) to)|n['’]t|\\b(?:did|do|does) (?:you|he|she|they|anyone))(?: [\\p{L}'’]+){0,3} )";
const READ = `${NOT}(?<!(?:['’]ve|\\bhave|\\bhas|\\bhad|\\bhaving|\\balready|\\bnever|\\bnot|n['’]t|\\bbe|\\bbeen|\\bis|\\bwas) )\\bread(?:s|ing)?(?![^.?!,]{0,30}\\b(?:face|eyes|expression|mood|room|mind)\\b)`;
const READS_PAGE = new RegExp(
  `${READ}\\b[^.?!]{0,60}?\\b(?:${PAGE}|books?|boards?|lines?|drafts?|deeds?|signs?|maps?|labels?|clauses?|names?|words?|address(?:es)?)\\b`,
  "iu",
);
const OPENS_PAGE = new RegExp(
  `${NOT}\\b(?:open|unfold|unroll|unseal|break|slit|cut) (?:[\\p{L}'’-]+ ){0,3}(?:letters?|notes?|packets?|envelopes?|scrolls?|telegrams?|seals?|sheets?)\\b`,
  "iu",
);
// "I read it" names nothing, so it is whatever this move or the reply before tells of.
const READS_IT = new RegExp(`${READ} (?:it|them|this|that|out|aloud|on)\\b|^\\W*read it\\b`, "iu");
const A_PAGE = new RegExp(`\\b(?:${PAGE})\\b`, "iu");

export const readsPage = (move: string, lastReply: string) =>
  READS_PAGE.test(move) || OPENS_PAGE.test(move) || (READS_IT.test(move) && A_PAGE.test(`${move}\n${lastReply}`));
