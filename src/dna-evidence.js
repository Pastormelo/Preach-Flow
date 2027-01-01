// One source for the editor and the review handler. No provider calls or scores.
const dnaRules = (() => {
  "use strict";
  const dnaEvidence = {
    A1:["whole","Trace the passage’s burden through a challenging detail and the main claim."],
    A2:["pair","Connect the original audience’s situation to what carries over today."],
    A3:["developed","Weigh a difficult reading and show the limits of the inference."],
    A4:["pair","Make a doctrinal distinction and address a likely misunderstanding."],
    A5:["developed","Model a repeatable reading practice and show what it reveals."],
    A6:["pair","Explain a difficult idea and turn it into proclamation or response."],
    B1:["pair","Show what God does and how that changes fear, trust or worship."],
    B2:["pair","Trace the biblical bridge to Christ and show why it matters here."],
    B3:["pair","Explain the gospel plainly and address an obstacle in the invitation."],
    B4:["whole","Show grace shaping the diagnosis and grounding later obedience."],
    B5:["pair","Make Christ’s worth vivid and invite a fitting response."],
    C1:["developed","Connect the passage’s command directly to a concrete response."],
    C2:["pair","Name a possible motive humbly and make room for a different struggle."],
    C3:["pair","Show how Christ meets the fear and enables a different response."],
    C4:["pair","Address an obstacle and adapt the action to a different circumstance."],
    C5:["pair","Comfort the wounded and challenge the complacent distinctly."],
    C6:["pair","State a pressure fairly and show how the gospel answers it."],
    C7:["developed","Give one attainable next step that fits the listeners’ situation."],
    D1:["title","Connect the exact title to the body’s resolution of its tension."],
    D2:["pair","Show the opening stakes and the transition into the text."],
    D3:["whole","Trace the central claim to a deeper implication in the close."],
    D4:["whole","Show how distinct points make the whole argument memorable."],
    D5:["independent","Show two distinct turns that each explain why the next thought follows."],
    D6:["whole","Compare an earlier claim with a return that adds a new implication."],
    D7:["pair","Show how one image clarifies a difficult truth, respects its limits and returns listeners to the passage."],
    D8:["pair","Resolve the opening tension and bring the main idea to a gospel invitation."]
  };

  function evidenceReason(id) {
    const [kind,goal] = dnaEvidence[id];
    if (kind==="developed") return "A 4 needs a developed example in one excerpt or two verified excerpts. "+goal;
    if (kind==="pair") return "A 4 needs two verified excerpts that work together. "+goal;
    return "A 4 requires two verified excerpts from separate parts of the sermon. "+goal;
  }

  const stageCue = /\([^()\n]*\)|\[[^\[\]\n]*\]/g;
  function spokenText(text) {
    return text.replace(stageCue, cue=>/^\s*(?:pause|pray|read|stand|transition|silence|wait|slow down|show slide|take a breath|beat)\b/i.test(cue.slice(1)) ? " " : cue);
  }

  // The model classifies meaning. A contradictory or missing classification
  // cannot support a new 4. Saved reports do not pass through this validator.
  function fitError({id,evidenceFit,second}) {
    const [kind,goal]=dnaEvidence[id];
    if (evidenceFit==="repetition") return "The excerpts repeat one idea or action. "+goal;
    if (evidenceFit==="insufficient") return "The evidence did not establish the fourth anchor. "+goal;
    const required=kind==="whole" ? "development" : kind==="independent" ? "independent" :
      kind==="developed" && second==="" ? "complete" : "complement";
    return evidenceFit===required ? "" : "The evidence assessment did not match the standard. "+goal;
  }

  function developedExample(id,quote,second) {
    // Apply only the ordinary manuscript minimum. Brevity is not a quality test.
    const text=spokenText(quote).trim().replace(/\s+/g," ");
    return dnaEvidence[id]?.[0]==="developed" && second==="" &&
      text.length>=10 && /\p{L}/u.test(text) && !/[:：]$/.test(text);
  }

  // Compare the entire ordered text after light normalization. Never infer an
  // application's purpose from its opening words, or drop a trailing implication.
  function claimWords(text) {
    return spokenText(text).toLowerCase()
      .replace(/^\s*(?:main idea|big idea|transition|illustration|point \d+|(?:first )?remember(?: this)?|never forget)\s*[:.!,-]\s*/,"")
      .replace(/\b(?:look at |see )?(?:verse|v\.)\s*\d+\b/g,"")
      .replace(/\bcan['’]t\b|\bcannot\b/g,"can not")
      .replace(/\bwon['’]t\b/g,"will not")
      .replace(/n['’]t\b/g," not")
      .match(/[\p{L}\p{N}]+/gu) || [];
  }

  function repeatedEvidence(kind,a,b) {
    const [left,right]=[claimWords(a),claimWords(b)];
    if (!left.length || !right.length) return true;
    const generic=[left,right].some(words=>words.slice(0,3).join(" ")==="the one who");
    function wording(words) {
      const text=words.join(" ");
      const claim=generic ? text.replace(/^(?:the one who|he|she|they) /,"") : text;
      return claim.replace(/\b(?:a|an|the|of mine)\b/g,"").trim().replace(/\s+/g," ");
    }
    const x=wording(left), y=wording(right);
    if (x===y) return true;
    // A different date by itself cannot turn one instruction into two.
    // Preserve the full wording on both sides of any date.
    const withoutDate=text=>text.replace(/\b(?:(?:on|before|by|this|next) )?(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|today|tomorrow|tonight)\b/g,"")
      .trim().replace(/\s+/g," ");
    if (kind==="pair" && withoutDate(x)===withoutDate(y)) return true;
    // In a refrain, changing a word inside the same sentence frame is weak
    // evidence of development. Never use this shortcut to judge two applications.
    const refrain=text=>text.replace(/\bupon\b/g,"on").replace(/\b(?:always|really|truly)\b/g,"")
      .trim().split(/\s+/);
    const p=refrain(x), q=refrain(y);
    if (p.length!==q.length || p.length<4) return false;
    const edits=p.filter((word,i)=>word!==q[i]);
    if (!edits.length) return true;
    if (!["whole","independent"].includes(kind) || p.length<6 || edits.length!==1) return false;
    const changed=p.findIndex((word,i)=>word!==q[i]);
    // Keep changed polarity, swapped roles, and a changed opening or landing.
    const contrast=/^(?:no|not|never|neither|nor|without|rarely|hardly|unless|only)$/;
    return changed>0 && changed<p.length-1 && !contrast.test(p[changed]) && !contrast.test(q[changed]);
  }

  // A soft wrap, an abbreviation or an inline quotation is not a new sentence.
  function sentenceBreak(source,at,ending) {
    const prefix=source.slice(Math.max(0,at-12),at);
    if (ending[0]==="." && /(?:\b(?:dr|mr|mrs|ms|prof|rev|st|vs|v|vv|ch|cf|e\.g|i\.e)|\b[a-z])$/i.test(prefix)) return false;
    const next=source[at+ending.length] || "";
    return !/["'’”)]/.test(ending) || !/\p{Ll}/u.test(next);
  }

  function supportsLevelFour(id,source,start,end,a,b) {
    const kind=dnaEvidence[id]?.[0];
    if (start>end || sameEvidenceList(source,start,end) || repeatedEvidence(kind,a,b)) return false;
    const between=source.slice(start,end);
    if (kind==="pair" || kind==="developed") {
      if (/\n\s*\n/.test(between)) return true;
      // Inspect the actual boundary, including punctuation attached to the
      // earlier excerpt. Ignore punctuation inside stage directions.
      const from=Math.max(0,start-6);
      const context=source.slice(from,end).replace(stageCue,cue=>spokenText(cue).padEnd(cue.length));
      for (const match of context.matchAll(/[.!?]["'’”)]*\s+/g)) {
        const at=from+match.index;
        if (at+match[0].length>=start && sentenceBreak(source,at,match[0])) return true;
      }
      return false;
    }
    const gap=spokenText(between);
    const size=gap.trim().replace(/\s+/g," ").length;
    return size>=150 || (size>=10 && /\n[^\n]*\S[^\n]*\n/.test(gap));
  }

  // A list is one example even when long items span multiple citation IDs.
  // Compare the original lines, including the lead-in and indented continuations.
  const listMarker = /^\s*(?:[-*•–—▪◦+]|[a-z][.)]|[A-Z]\)|[A-Z]\.(?!\s+[A-Z]\.)|\d+[.)]|\(\d+\))\s+/;
  // A single initial before a surname is ambiguous. Require a sequence
  // for capital-letter lists such as "A. Listen" followed by "B. Respond".
  function listSequence(lines) {
    const initials=lines.filter(line=>line.trim()).map(line=>line.match(/^\s*([A-Z])\.\s+[A-Z][a-z]/)?.[1]);
    return !initials.every(Boolean) || initials.every((letter,i)=>letter.charCodeAt(0)===initials[0].charCodeAt(0)+i);
  }
  function sameEvidenceList(source, earlierEnd, laterStart) {
    while (earlierEnd>0 && /\s/.test(source[earlierEnd-1])) earlierEnd--;
    while (laterStart<source.length && /\s/.test(source[laterStart])) laterStart++;
    const start = source.lastIndexOf("\n",earlierEnd-1)+1;
    const stop = source.indexOf("\n",laterStart);
    const lines = source.slice(start,stop<0 ? source.length : stop).split("\n");
    // Walk back from a wrapped continuation to its parent item.
    let first = lines[0], cursor = start;
    while (cursor && /^[ \t\u00a0]+\S/.test(first) && !listMarker.test(first)) {
      const prev = source.lastIndexOf("\n",cursor-2)+1;
      first = source.slice(prev,cursor-1);
      cursor = prev;
    }
    if (!listSequence(lines)) return false;
    const item = listMarker.test(first);
    if (!item && !/:\s*$/.test(first)) return false;
    let seen = item;
    for (const line of lines.slice(1)) {
      if (!line.trim()) continue;
      if (listMarker.test(line)) seen = true;
      else if (!seen || !/^[ \t\u00a0]/.test(line)) return false;
    }
    return seen;
  }

  return {dnaEvidence,evidenceReason,fitError,developedExample,spokenText,supportsLevelFour,
    listMarker,listSequence,sameEvidenceList,sentenceBreak};
})();
if (typeof module !== "undefined" && module.exports) module.exports = dnaRules;
