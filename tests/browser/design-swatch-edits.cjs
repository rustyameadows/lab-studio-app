const test = require("node:test");
const assert = require("node:assert/strict");
const source = import("../../labstudio/static/design-swatch-edits.js");

function fixture() {
  const pla = [[1,"Pink","#e78daa"],[2,"Blue","#578ce2"],[3,"White","#ffffff"],[4,"Orange","#ff8912"]];
  const fan = {name:"Scallop fan",palette:[1,2,3],rows:[[0,1,2],[2,1,0]],repeats:3,stretch:2};
  const catalog = {
    library:new Map(pla.map(([id,name,color]) => [id,{id,name,color,material:"PLA"}])),
    profiles:new Map([
      ["1@1",{name:"Ribbed",kind:"ribs",bindings:{ground:4,relief:1,crest:1}}],
      ["2@1",{name:"Woven",kind:"weave",bindings:{ground:2,warp:1}}],
    ]),
    patterns:new Map([["3@2",fan],["study-stripe",{...fan,name:"Stripe",palette:[2,3],rows:[[0],[1]]}]]),
  };
  const region = {filament:3,surface:"",pattern:"",surface_inks:false};
  const doc = {
    height:24, layer:.2, cuts:[10], sectors:3, band_sectors:[3,1],
    regions:[
      {...region,filament:1}, {...region,filament:2},
      {...region,pattern:"3@2"},
      {...region,filament:3,surface:"1@1",surface_inks:true,surface_settings:{pitch:1.3,bindings:{crest:0}}},
    ],
    band_repeats:[[1,2,3],[]],
    face_inlays:{front:{filament:1},back:{filament:2}},
    stamps:[{name:"Heart",filament:1,mode:"raised"},{name:"Cut",filament:0,mode:"recessed"}],
    surface_strokes:[{filament:1},{filament:0}],
    slice_paint:[{filament:2,z:.2},{filament:1,z:.4},{filament:1,z:1}],
  };
  return {catalog,doc,region};
}

test("swatches identify the editable use of each filament", async () => {
  const {swatchesInDesign} = await source;
  const {doc,catalog} = fixture();
  const rail = new Map(swatchesInDesign(doc,catalog));
  const {targets:pink} = rail.get("filament").find(i=>i.key===1);
  assert.deepEqual(pink.map(t=>[t.type,t.id]),[
    ["region",0],["region",2],["region",3],["face","front"],["stamp",0],["stroke",0],["line",1],["line",2],
  ]);
  assert.equal(pink[0].repeat,true);
  assert.equal(pink[1].inkIndex,0);
  assert.equal(pink[2].role,"relief");
  assert.equal(rail.get("filament").find(i=>i.key===3).targets.at(-1).role,"ground");
  // Saved profile ground is replaced by the base region's filament at print time.
  assert.ok(!rail.get("filament").some(i=>i.key===4));
  assert.equal(rail.get("surface").find(i=>i.key==="1@1").texture,"ribs");
  assert.equal(rail.get("pattern")[0].pattern.name,"Scallop fan");
});

test("global filament replacement updates repeats, painted details and local print inks", async () => {
  const {replaceSwatch,swatchesInDesign} = await source;
  const {doc,catalog} = fixture();
  const libraryBefore = structuredClone(catalog);
  assert.equal(replaceSwatch(doc,catalog,"filament",1,2),true);
  assert.deepEqual(doc.band_repeats,[[2,2,3],[]]);
  assert.equal(doc.regions[0].filament,2);
  assert.deepEqual(doc.pattern_specs["3@2"].palette,[2,3]);
  assert.deepEqual(doc.pattern_specs["3@2"].rows,[[0,0,1],[1,0,0]]);
  assert.deepEqual(doc.regions[3].surface_settings,{pitch:1.3,bindings:{crest:0,relief:2}});
  assert.equal(doc.regions[3].filament,3);
  assert.deepEqual(Object.values(doc.face_inlays).map(f=>f.filament),[2,2]);
  assert.deepEqual(doc.stamps.map(s=>s.filament),[2,0]);
  assert.deepEqual(doc.surface_strokes.map(s=>s.filament),[2,0]);
  assert.deepEqual(doc.slice_paint.map(s=>s.filament),[2,2,2]);
  assert.ok(!new Map(swatchesInDesign(doc,catalog)).get("filament").some(i=>i.key===1));
  assert.deepEqual(catalog,libraryBefore);
  assert.equal(replaceSwatch(doc,catalog,"filament",1,2),false);
  assert.equal(replaceSwatch(doc,catalog,"filament",2,2),false);
});

test("pattern inks and placement share one local recipe across mask and part assignments", async () => {
  const {editSwatchPattern,replaceSwatch,swatchesInDesign} = await source;
  const {catalog,region} = fixture();
  const mask = {...region,id:"decoration",name:"Trim",ranges:[[0,8]],pattern:"3@2"};
  const doc = {
    cuts:[],height:10,sectors:1,layout:"parts",part_names:["Head","Shirt"],
    regions:[{...region,pattern:"3@2"},{...region}],
    part_masks:{"1":{regions:[mask,{...mask,id:"empty",ranges:[]}]}},
  };
  const targets = new Map(swatchesInDesign(doc,catalog)).get("pattern")[0].targets;
  assert.deepEqual(targets.map(t=>t.label),["Head","Shirt · Trim"]);
  assert.equal(targets[1].part,1);
  const before = structuredClone(catalog.patterns.get("3@2"));
  assert.equal(editSwatchPattern(doc,catalog,"3@2",{repeats:7,stretch:4,palette:[4,2,1]}),true);
  assert.equal(doc.pattern_specs["3@2"].repeats,7);
  assert.equal(doc.pattern_specs["3@2"].stretch,4);
  assert.deepEqual(doc.pattern_specs["3@2"].palette,[4,2,1]);
  assert.deepEqual(catalog.patterns.get("3@2"),before);
  const designBeforeInvalid = structuredClone(doc);
  assert.throws(()=>editSwatchPattern(doc,catalog,"3@2",{stretch:9}));
  assert.deepEqual(doc,designBeforeInvalid);
  assert.equal(editSwatchPattern(doc,catalog,"3@2",{repeats:7}),false);
  assert.equal(editSwatchPattern(doc,catalog,"3@2",{palette:[2,2,2]}),true);
  assert.deepEqual(doc.pattern_specs["3@2"].rows,[[0,0,0],[0,0,0]]);
  assert.deepEqual(doc.pattern_specs["3@2"].palette,[2]);
  assert.equal(replaceSwatch(doc,catalog,"pattern","3@2","study-stripe"),true);
  assert.equal(mask.pattern,"study-stripe");
  assert.equal(doc.regions[0].pattern,"study-stripe");
  assert.notEqual(doc.pattern_specs["study-stripe"],catalog.patterns.get("study-stripe"));
  assert.equal(replaceSwatch(doc,catalog,"pattern","study-stripe",""),true);
  assert.equal(mask.pattern,"");
  assert.equal(doc.regions[0].pattern,"");
});

test("finish replacement clears old placement settings and validates masked relief atomically", async () => {
  const {replaceSwatch} = await source;
  const {catalog,region} = fixture();
  const doc = {cuts:[],sectors:2,height:10,regions:[
    {...region,filament:1,surface:"1@1",surface_settings:{height:.2},surface_inks:true},
    {...region,surface:"1@1",pattern:"3@2"},
  ]};
  assert.equal(replaceSwatch(doc,catalog,"surface","1@1","2@1"),true);
  assert.equal(doc.regions[0].surface,"2@1");
  assert.equal(doc.regions[0].surface_settings,undefined);
  assert.equal(doc.regions[0].filament,2);
  assert.equal(doc.regions[1].surface_inks,false);
  assert.equal(doc.regions[1].pattern,"3@2");
  const mask = {...region,name:"Collar",id:"collar",ranges:[[1,2]]};
  const parts = {layout:"parts",cuts:[],sectors:1,height:6,regions:[{...region}],part_names:["Body"],
    part_masks:{"0":{regions:[mask]}}};
  const before = structuredClone(parts);
  assert.throws(()=>replaceSwatch(parts,catalog,"surface","","1@1"),/painted masks/);
  assert.deepEqual(parts,before);
  const body={cuts:[],sectors:1,height:6,regions:[{...region}],surface_masks:{regions:[mask]}};
  assert.throws(()=>replaceSwatch(body,catalog,"surface","","1@1"),/painted masks/);
  assert.equal(body.regions[0].surface,"");
});

test("inherited, overridden and shaded surface inks replace only their effective defaults", async () => {
  const {replaceSwatch,swatchesInDesign} = await source;
  const {catalog,region} = fixture();
  const doc = {cuts:[],sectors:3,height:8,regions:[
    {...region,filament:3,surface:"1@1",surface_inks:true},
    {...region,filament:3,surface:"1@1",surface_inks:true,surface_settings:{bindings:{ground:1,relief:0,crest:3}}},
    {...region,filament:1,surface:"2@1",surface_inks:true,surface_settings:{bindings:{weft:0}}},
  ]};
  const pink = new Map(swatchesInDesign(doc,catalog)).get("filament").find(s=>s.key===1);
  assert.deepEqual(pink.targets.filter(t=>t.id===0).map(t=>t.role),["relief","crest"]);
  replaceSwatch(doc,catalog,"filament",1,4);
  assert.deepEqual(doc.regions[0].surface_settings.bindings,{relief:4,crest:4});
  assert.deepEqual(doc.regions[1].surface_settings.bindings,{ground:4,relief:0,crest:3});
  assert.equal(doc.regions[2].filament,4);
  assert.deepEqual(doc.regions[2].surface_settings.bindings,{weft:0,warp:4});
  assert.deepEqual(catalog.profiles.get("1@1").bindings,{ground:4,relief:1,crest:1});
  const before=structuredClone(doc);
  assert.throws(()=>replaceSwatch(doc,catalog,"filament",4,99),/owned filament/);
  assert.deepEqual(doc,before);
});

test("unused pattern palette slots stay editable without appearing as printed filaments", async () => {
  const {swatchesInDesign} = await source;
  const {doc,catalog} = fixture();
  const spec = structuredClone(catalog.patterns.get("3@2"));
  spec.palette.push(4);
  doc.pattern_specs = {"3@2":spec};
  const rail = new Map(swatchesInDesign(doc,catalog));
  assert.ok(!rail.get("filament").some(s=>s.key===4));
  assert.equal(rail.get("pattern")[0].pattern.palette[3],4);
});
