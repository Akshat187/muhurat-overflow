import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs";
const css=fs.readFileSync(new URL("../public/redesign.css",import.meta.url),"utf8");
test("photo fit overrides hero finder auth",()=>{
 assert.match(css,/\.hero>\.hero-img\{position:relative!important/);
 assert.match(css,/object-position:center 35%/);
 assert.match(css,/\.find-results \.salon-photo\{width:190px;height:150px!important;[^}]*object-position:100% 35%\}/);
 assert.match(css,/\.find-results \.salon-card:hover \.salon-photo\{transform:none\}/);
 assert.match(css,/\.auth-visual-img\{object-fit:cover;object-position:center 25%\}/);
});
test("premium palette",()=>{for(const c of ["#5B0F1D","#FFF8EE","#C99A3C"])assert.ok(css.includes(c),c)});
test("workspace shows sidebar only, no duplicate pooling tabs",()=>{assert.match(css,/body\[data-view="salon"\] \.subnav,body\[data-view="artist"\] \.subnav,body\[data-view="admin"\] \.subnav\{display:none!important\}/)});
