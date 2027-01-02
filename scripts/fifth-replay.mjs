// Fifth Fresh Start run. Preserve all proposed scores, S/V addresses, missing
// fields and relationships. Keep private wording and provider prose out of git.
import assert from "node:assert/strict";
import review from "../api/review.js";

const references = {
  A1:3,A2:41,A3:184,A4:228,A5:249,A6:194,
  B1:304,B2:327,B3:377,B4:228,B5:372,
  C1:365,C2:185,C3:359,C4:355,C5:220,C6:89,C7:377,
  D1:null,D2:25,D3:291,D4:4,D5:230,D6:67,D7:25,D8:377
};
const verses={A1:12,A2:16,A3:10,A5:12,B2:11,C1:12};
const withheld=["A4","A5","A6","B3","C1","C5","C7","D2","D3","D8"];
const paired=["A4","A6","B3","C5","D2","D3","D8"];

export function fifthInput(criteria) {
  const lines=Array.from({length:384},(_,i)=>"A separate observation in movement "+(i+1)+".");
  lines[159]="How does the danger outside reach our own hearts?";
  lines[229]="That question leads us back to the closing warning.";
  lines[248]="There is a word that ties the argument together.";
  lines[249]="Compare the repeated commands to listen in the two paragraphs.";
  lines[290]="Patience gives the overlooked person time to speak.";
  lines[354]="Call the neighbor you avoided and listen without interrupting.";
  lines[376]="Ask a friend to pray with you today.";
  return {mode:"preaching-dna-1",title:"Who gets heard?",complete:true,criteria,
    sermon:lines.join("\n"),passage:"Sample passage",
    passageText:Array.from({length:17},(_,i)=>"Mapped passage line "+(i+1)+".").join("\n")};
}

export function fifthReply(title) {
  const ratings={};
  for (const [id,n] of Object.entries(references)) {
    const second=id==="D1" ? "S291" : id==="D5" ? "S160" : "";
    ratings[id]={quote:n?"S"+n:title,second,verse:verses[id]?"V"+verses[id]:"",
      level:second || withheld.includes(id)?4:3,
      evidenceFit:id==="D1"?"complement":id==="D5"?"independent":"",
      reason:"Primary judgment for "+id+".",drill:"Trace the progression.",test:"Where does the argument turn?"};
  }
  return {ratings,growthPriority:""};
}

export async function replayFifth(qa,source) {
  const savedEnv=process.env, savedFetch=globalThis.fetch;
  async function submit(reply) {
    let response, calls=0;
    try {
      process.env={AI_PROVIDER:"openai",AI_API_KEY:"fixture"};
      globalThis.fetch=async (_,init)=>{
        calls++;
        const request=JSON.parse(init.body);
        const payload=JSON.parse(request.input.at(-1).content);
        assert.equal(Object.values(payload.sermon).join(""),source.sermon);
        assert.equal(Object.keys(payload.passageText).length,17);
        assert.equal(request.text.format.strict,true);
        return {ok:true,status:200,json:async()=>({output_text:JSON.stringify(reply)})};
      };
      await review({method:"POST",headers:{},body:source},{
        status(code){assert.equal(code,200);return this;},json(data){response=data;}
      });
      assert.equal(calls,1);
      return qa.parseAssessment(response.text,source,"C4",3,"revised");
    } finally {
      globalThis.fetch=savedFetch;
      process.env=savedEnv;
    }
  }
  const original=fifthReply(source.title);
  const historical=await submit(original);
  const score=qa.dnaSummary(historical);
  assert.deepEqual([score.earned,score.covered],[41.5,54]);
  assert.deepEqual(Array.from(historical.rows.filter(r=>!r.level),r=>r.id),withheld);
  assert.deepEqual(Array.from(historical.rows.filter(r=>r.level===4),r=>r.id),["D1","D5"]);
  assert.equal(historical.rows.filter(r=>r.verse).length,4);
  assert.equal(historical.rows.length,26);

  // Deliberately invalid pairs exercise the independent third-anchor path.
  // This counterfactual is a validator test, never a rescore of the sermon.
  const corrected=structuredClone(original);
  for (const [id,r] of Object.entries(corrected.ratings)) {
    if (r.level!==4) continue;
    r.fallback=null;
    if (paired.includes(id)) {
      r.second=r.quote;
      r.evidenceFit=id==="D3"?"development":"complement";
      r.fallback={level:3,quote:r.quote,second:"",verse:r.verse,reason:"One supported observation for "+id+".",
        drill:"Practice the example.",test:"How would you explain it elsewhere?"};
    } else if (withheld.includes(id)) {
      r.evidenceFit="complete";
      if (id==="A5") r.quote="S250";
      if (id==="C1") r.quote="S355";
    }
  }
  const recovered=await submit(corrected);
  for (const row of recovered.rows) {
    assert.equal(row.level,paired.includes(row.id)?3:original.ratings[row.id].level,row.id);
    assert.equal(Boolean(row.verse),Boolean(verses[row.id]),row.id);
    assert.equal(row.reason.startsWith("One supported"),paired.includes(row.id));
    assert.ok(!("fallback" in row));
  }
  assert.equal(qa.dnaSummary(recovered).covered,85);
  assert.equal(recovered.rows.filter(r=>r.level===4).length,5);
  corrected.ratings.B3.fallback=null;
  assert.equal((await submit(corrected)).rows.find(r=>r.id==="B3").level,null);
  console.log("PASS fifth replay: historical 16/26, 41.5/54, 4/6 mapped; simulated 26/26, 6/6 mapped, 5 fours, 7 explicit alternatives; missing alternative withheld");
}
