const test = require("node:test");
const assert = require("node:assert/strict");

test("slice explanation uses the actual directional changes and reports missing estimates faithfully", async () => {
  const {explainSlice} = await import("../../labstudio/static/slice-insights.js");
  const meta = {
    channels: [{id:1,name:"White",grams:3}, {id:2,name:"Navy",grams:5}],
    seconds:180, layers:[{changes:[{from:2,to:1,flush_mm:120},{from:1,to:2,flush_mm:75}]},
                         {changes:[{from:2,to:1,flush_mm:70}]}],
    breakdown:{use:{purge:{grams:2}}, feature_seconds:{Flush:110,Travel:10}},
    slicer_warning:"This design may require supports.",
    unprinted_filaments:["Coral","Jade"]
  };
  const text = explainSlice(meta, s => s+"s").join(" ");
  assert.match(text,/Navy → White.*190 mm.*2 changes/);
  assert.match(text,/2 g \(25%/);
  assert.match(text,/Color-change flushing.*110s/);
  assert.match(text,/may require supports/);
  assert.match(text,/No model toolpath uses Coral, Jade/);
  assert.deepEqual(explainSlice({channels:[],layers:[]}, String),[]);
});

test("strategy ranking distinguishes chute recovery, total plastic, and elapsed time", async () => {
  const {preferredPlans} = await import("../../labstudio/static/slice-insights.js");
  const plan = {seconds:360,available:250};
  const partial = {count:1,finish:false,seconds:390,netGrams:0,remaining:0};
  const full = {count:1,finish:true,seconds:500,netGrams:2,remaining:0};
  const result = preferredPlans(plan,[full,partial]);
  assert.equal(result.fastest.label,"Stock plate");
  assert.equal(result.leastFlush.label,"1 receiver using transitions");
  assert.equal(preferredPlans(plan,[{...partial,seconds:330}]).fastest.seconds,330);
});
