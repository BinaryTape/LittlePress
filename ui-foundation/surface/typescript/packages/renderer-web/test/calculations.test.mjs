import test from "node:test";
import assert from "node:assert/strict";
import { createCalculationSession, isCalculationFailure } from "../src/controls/calculations.ts";
import { resolveValue, resolveNumber } from "../src/core/binding.ts";
import { validateFieldValue } from "../src/controls/fieldValidation.ts";
import { readPointer } from "../src/core/pointer.ts";
import { applyMessages, createEmptyA2uiState } from "../src/core/state.ts";
import { calculationInputErrors } from "../src/controls/inputDrafts.ts";

const call = (name, args) => ({ call: name, args });
const binary = (name, left, right) => call(name, { left, right });
const integer = value => call("parseInteger", { value });
const rounded = value => call("roundMinor", { value });
const ref = name => ({ path: `/${name}` });
const money = minor => call("formatMoney", { minor, currency: ref("currency") });
const host = { currency: "CNY", one: 1, two: 2, three: 3, zero: 0, ten: 10, hundred: 100,
  amount: 101, explicit: 150, duration: 600000, period: 7, maximum: Number.MAX_SAFE_INTEGER,
  negativeMaximum: -Number.MAX_SAFE_INTEGER, oversizedText: "9007199254740992", unsupportedCurrency: "USD" };
const session = (data = {}, invalid = new Set()) => createCalculationSession(path => invalid.has(path)
  ? { error: { kind: "calculation-error", code: "invalid_input", path } }
  : { value: readPointer({ ...host, ...data }, path) });
const total = money(rounded(binary("divide", binary("multiply",
  binary("multiply", { path: "/price" }, integer({ path: "/quantity" })),
  integer({ path: "/discount" })), 10000)));

test("non-monetary rational display keeps every exact digit", () => {
  assert.equal(String(session().resolve(binary("divide", ref("maximum"), 100))), "90071992547409.91");
  assert.equal(String(session().resolve(binary("divide", ref("negativeMaximum"), 100))), "-90071992547409.91");
  assert.equal(String(session().resolve(binary("add", binary("divide", ref("one"), ref("ten")), binary("divide", ref("two"), ref("ten"))))), "0.3");
  assert.equal(String(session().resolve(binary("divide", ref("one"), ref("three")))), "1/3");
});

test("installed surface catalogs can explicitly identify a fixed pure function", () => {
  for (const catalogId of ["https://littlepress.ai/catalogs/base", "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json"]) {
    assert.equal(session().resolve({ ...rounded(ref("explicit")), catalogId }), 150);
    assert.equal(session().resolve({ ...binary("add", { ...rounded(ref("explicit")), catalogId }, ref("one")), catalogId }), 151);
  }
});

test("numeric consumers receive rational values while terminal text remains exact", () => {
  const expression = binary("divide", ref("duration"), ref("period"));
  const context = { dataModel: {}, itemPointer: null, calculations: session() };
  assert.equal(resolveValue(expression, context), "600000/7");
  assert.equal(resolveNumber(expression, context), 600000 / 7);
  assert.equal(resolveValue(call("formatDuration", { ms: expression }), context), "1 min");
  assert.equal(resolveValue(expression, context), "600000/7", "numeric consumers do not alter the cached exact result");
});

test("calculation input errors read the compiled language hint", () => {
  const state = applyMessages(createEmptyA2uiState(), [{ version: "v1.0", createSurface: {
    surfaceId: "language", dataModel: { data: { quantity: "0" } },
    metadata: { extensions: { littlepress: { language: "zh-CN" } } },
    components: [{ id: "root", component: "lp.input-field", fieldId: "quantity", label: "数量",
      value: { path: "/data/quantity" }, valuePath: "/data/quantity", inputType: "text",
      validation: "integer", min: "1", required: true }],
  } }]);
  const error = calculationInputErrors(state, state.dataModel, new Set()).get("/data/quantity");
  assert.equal(error.message, "数量：请输入不小于 1 的整数。");
});

test("malformed imported integer steps never appear as NaN or zero in field guidance", () => {
  for (const step of ["invalid", "0", "-1", "1.5", "Infinity"]) {
    const props = { validation: "integer", inputType: "text", step };
    assert.equal(validateFieldValue("lp.input-field", props, "2"), null);
    assert.equal(validateFieldValue("lp.input-field", props, "1.5").errorCode, "invalid_integer");
  }
});

test("one expression follows edits and new authoritative prices without storing derived values", () => {
  for (const [price, quantity, discount, expected] of [
    [2900,"10","10000","CNY 290.00"], [2900,"20","10000","CNY 580.00"],
    [2900,"20","9000","CNY 522.00"], [3000,"20","9000","CNY 540.00"],
  ]) {
    const data = { price, quantity, discount };
    assert.equal(session(data).resolve(total), expected);
    assert.deepEqual(Object.keys(data), ["price", "quantity", "discount"]);
  }
});

test("half a minor unit rounds away from zero and saving uses the rounded total", () => {
  for (const [numerator, expected] of [[201,"CNY 1.01"],[-201,"CNY -1.01"],[0,"CNY 0.00"]]) {
    assert.equal(session({numerator}).resolve(money(binary("divide",ref("numerator"),ref("two")))), expected);
  }
  const discounted = rounded(binary("divide",ref("amount"),ref("two")));
  assert.equal(session().resolve(money(discounted)),"CNY 0.51");
  assert.equal(session().resolve(money(binary("subtract",ref("amount"),discounted))),"CNY 0.50");
  assert.equal(session().resolve(binary("divide",ref("one"),ref("three"))),"1/3");
  assert.equal(session().resolve(money(binary("add",binary("divide",ref("one"),ref("three")),binary("divide",ref("two"),ref("three"))))),"CNY 0.01");
});

test("bad edits and withdrawn selections invalidate only dependent values", () => {
  for (const quantity of ["", " ", " 20", "20 ", "2.5", "2e1", "20widgets", "1".repeat(513), true]) {
    assert.equal(session({price:2900,quantity,discount:"9000"}).resolve(total).code,"invalid_integer");
  }
  const current = session({price:2900,quantity:"20",discount:"9000"},new Set(["/discount"]));
  assert.equal(current.resolve(total).code,"invalid_input");
  assert.equal(current.resolve(money({path:"/price"})),"CNY 29.00");
  assert.equal(current.resolve(total).code,"invalid_input","cached errors never become zero");
});

test("malformed, oversized and out-of-range calculations fail explicitly", () => {
  const cases = [
    [money(binary("divide",ref("ten"),ref("zero"))),"division_by_zero"],
    [money(binary("multiply",ref("maximum"),ref("two"))),"calculation_overflow"],
    [call("formatMoney",{minor:ref("hundred"),currency:ref("unsupportedCurrency")}),"unsupported_currency"],
    [call("multiply",{left:ref("one"),right:ref("two"),execute:"bad"}),"invalid_calculation"],
    [call("multiply",{left:ref("one"),right:call("unregistered",{})}),"invalid_calculation"],
    [{...integer(ref("one")),catalogId:"https://uninstalled.example/catalog"},"invalid_calculation"],
    [integer(ref("oversizedText")),"calculation_overflow"],
  ];
  for (const [expression,code] of cases) assert.equal(session().resolve(expression).code,code);
  let deep = ref("one");
  for (let i=0;i<10;i++) deep = binary("add",deep,ref("one"));
  assert.equal(session().resolve(deep).code,"calculation_budget");
  let expanded = ref("one");
  for (let i=0;i<7;i++) expanded = binary("add",expanded,expanded);
  assert.equal(session().resolve(expanded),128,"expanded references use the call budget, not the declaration count");
  const cyclic = call("parseInteger",{});
  cyclic.args.value = cyclic;
  assert.equal(session().resolve(cyclic).code,"calculation_budget");
});

test("a snapshot shares the call budget and cache, including row context", () => {
  const shared = session({rows:[{n:"1"},{n:"2"}],budget:Array.from({length:1024},(_,i)=>i)});
  const expression = integer({path:"/rows/0/n"});
  for (let i=0;i<1100;i++) assert.equal(shared.resolve(expression),1);
  for (let i=0;i<1023;i++) shared.resolve(binary("add",{path:`/budget/${i}`},ref("one")));
  assert.equal(shared.resolve(binary("add",{path:"/budget/1023"},ref("one"))).code,"calculation_budget");
  const context = {dataModel:{data:{rows:[{n:"10"},{n:"20"}]}},itemPointer:"/data/rows/1"};
  assert.equal(resolveValue(integer({path:"n"}),context),20);
  assert.ok(isCalculationFailure(resolveValue(integer({path:"missing"}),context)));
  assert.equal(resolveValue(integer({path:"/runtimeState/private"}),{...context,dataModel:{runtimeState:{private:10}}}).code,"invalid_calculation");
});

test("field bounds and option membership invalidate reads even when the text parses as an integer", () => {
  const state = applyMessages(createEmptyA2uiState(), [{createSurface:{surfaceId:"quote",components:[
    {id:"root",component:"lp.stack",children:["quantity","discount"]},
    {id:"quantity",component:"lp.input-field",fieldId:"quantity",valuePath:"/data/quantity",value:{path:"/data/quantity"},validation:"integer",required:true,min:"1",max:"9999",step:"1",label:"Quantity"},
    {id:"discount",component:"lp.select",fieldId:"discount",valuePath:"/data/discount",value:{path:"/data/discount"},options:{path:"/data/options"},required:true,label:"Discount"},
  ],dataModel:{data:{currency:"CNY",price:2900,quantity:"0",discount:"9000",options:[{value:"10000",label:"Full price"}]}}}}]);
  const errors = calculationInputErrors(state,state.dataModel,new Set());
  const shared = createCalculationSession(path => errors.has(path) ? {error:errors.get(path)} : {value:readPointer(state.dataModel,path)});
  assert.equal(shared.resolve(integer({path:"/data/quantity"})).code,"invalid_input");
  assert.equal(shared.resolve(integer({path:"/data/discount"})).code,"invalid_input");
  assert.equal(shared.resolve(call("formatMoney",{minor:{path:"/data/price"},currency:{path:"/data/currency"}})),"CNY 29.00");
});

test("calculation reads preserve root and long JSON Pointers", () => {
  const expression = binary("add", {path:"/data"}, {path:"/data"});
  assert.equal(resolveValue(expression,{dataModel:{data:3},itemPointer:null}),6);
  const key = "x".repeat(600);
  assert.equal(resolveValue(integer({path:`/data/${key}`}),{dataModel:{data:{[key]:"2"}},itemPointer:null}),2);
});

test("integer entry validates the same original string and constraints used by calculation", () => {
  const props = {validation:"integer",inputType:"text",required:true,min:"1",max:"9999",step:"1"};
  for (const value of ["1","20","9999"]) assert.equal(validateFieldValue("lp.input-field",props,value),null);
  for (const [value,code] of [["","required"],["20 ","invalid_integer"],["1.2","invalid_integer"],["0","integer_range"],["10000","integer_range"]]) {
    assert.equal(validateFieldValue("lp.input-field",props,value).errorCode,code);
  }
  assert.equal(validateFieldValue("lp.input-field",{...props,min:"1",step:"2"},"2").errorCode,"integer_step");
  assert.equal(validateFieldValue("lp.input-field",{...props,min:"1",step:"2"},"3"),null);
});

test("untrusted calculations reject invented operands, even behind an unfinished draft", () => {
  const cases = [
    binary("multiply", 2900, integer(ref("quantity"))),
    binary("divide", ref("one"), 10),
    binary("divide", 100, 10000),
    binary("divide", ref("one"), "100"),
    rounded(150), integer("20"),
    call("formatMoney", {minor:ref("hundred"),currency:"CNY"}),
    call("formatMoney", {minor:4200,currency:"CNY"}),
    binary("add", integer(ref("quantity")), rounded(150)),
  ];
  for (const expression of cases) {
    assert.equal(session({quantity:""}).resolve(expression).code, "invalid_calculation");
  }
  for (const divisor of [100,10000]) {
    assert.equal(session({amount:10000}).resolve(binary("divide", ref("amount"), divisor)),10000/divisor);
  }
});
