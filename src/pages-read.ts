// Whether the PC reads something written in this move. The rule that its words are given stood among the others and was kept to in
// 11 of 30 replies with no line for them, so it is said last, on that Turn alone (ticket 290). About one move in eleven.
// shortcut: by English words; other languages keep the rule among the others.
const PAGE =
  "letters?|notes?|packets?|sheets?|pages?|leaf|leaves|envelopes?|papers?|notices?|messages?|slips?|cards?|inscriptions?|telegrams?|reports?|scrolls?|registers?|ledgers?|journals?|diary|diaries|decrees?|contracts?|lists?|rolls?|entry|entries|daybooks?|notebooks?|parchments?|lines?";
const READ = "(?<!(?:['’]ve|\\bhave|\\bhas|\\bhad|\\bhaving|\\balready|\\bnever|\\bnot|n['’]t|\\bbe|\\bbeen|\\bis|\\bwas) )\\bread(?:s|ing)?";
const READS_PAGE = new RegExp(`${READ}\\b[^.?!]{0,60}?\\b(?:${PAGE}|books?|boards?|labels?|clauses?|names?|words?|address(?:es)?)\\b`, "iu");
const OPENS_PAGE =
  /\b(?:open|unfold|unroll|unseal|break|slit|cut) (?:[\p{L}'’-]+ ){0,3}(?:letters?|notes?|packets?|envelopes?|scrolls?|telegrams?|seals?|sheets?)\b/iu;
// "I read it" names nothing, so it is whatever this move or the reply before tells of.
const READS_IT = new RegExp(`${READ} (?:it|them|this|that|out|aloud|on)\\b|^\\W*read it\\b`, "iu");
const A_PAGE = new RegExp(`\\b(?:${PAGE})\\b`, "iu");

export const readsPage = (move: string, lastReply: string) =>
  READS_PAGE.test(move) || OPENS_PAGE.test(move) || (READS_IT.test(move) && A_PAGE.test(`${move}\n${lastReply}`));
