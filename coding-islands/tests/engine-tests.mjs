import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const server = readFileSync(new URL("../local-app/server.py", import.meta.url), "utf8");
const script = html.slice(html.indexOf("<script>") + 8, html.indexOf("</script>"));

function section(start, end) {
  const from = script.indexOf(start);
  const to = script.indexOf(end, from);
  assert(from >= 0 && to > from, `Missing source section: ${start}`);
  return script.slice(from, to);
}

const engine = new Function(
  section("function titleWords(value){", "const AI_MODEL") +
  section("function parse(source){", "function icon(item)") +
  section("function normaliseForInstantRun(source){", "\nconst AI_MODEL") +
  section("function itemPositionStyle(item){", "function abilityList(item)") +
  section("function looksLikeNativeCode(source){", "function cacheKey(source)") +
  section("function removeUnrequestedWorld(code,source){", "async function compileWithAI(source)") +
  "return { parse, normaliseForInstantRun, itemPositionStyle, looksLikeNativeCode, removeUnrequestedWorld };"
)();

const parserCases = [
  ["implicit animal", "animal Tiger", true],
  ["implicit character", "character Liyana\n can dance", true],
  ["3D shape", "3d cube\n color blue", true],
  ["explicit island", "island Sunny Island\n color green\nanimal Tiger", true],
  ["explicit world", "world Dinosaur World\nanimal Rex", true],
  ["explicit scene", "scene My Scene\nobject Ball", true],
  ["3D island", "3d island Space Base\n color purple", true],
  ["3D world", "3d world Lava World\n3d cube", true],
  ["3D scene", "3d scene Crystal Scene\n3d sphere", true],
  ["duplicate scenes", "world One\nscene Two", false],
  ["invalid color", "animal Tiger\n color ultraviolet", false],
  ["invalid size", "object Ball\n size gigantic", false],
  ["bad indentation", "animal Tiger\n  color red", false],
  ["empty", "", false],
  ["no words", "no words on island\nanimal Dragon", true],
  ["click action", "animal Tiger\n when clicked color red", true],
  ["click change color to", "animal Dragon\n when clicked change color to blue", true],
  ["click turn color", "animal Dragon\n when clicked turn red", true],
  ["invalid click color", "animal Dragon\n when clicked change color to ultraviolet", false],
  ["multiple abilities", "animal Dragon\n can fly\n can jump", true],
  ["capitalized ability", "animal Tiger\n can Fly", true],
  ["position", "animal Dragon\n position 25,60", true],
  ["scene theme", " theme forest\nanimal Dragon", true],
  ["icon detail", "animal Rex\n icon dragon", true],
  ["orphan icon", " icon dragon\nanimal Rex", false],
  ["invalid icon", "animal Rex\n icon dragon face", false],
  ["theme-only scene", " theme space", true],
  ["invalid theme", " theme underwater-cave\nanimal Dragon", false],
  ["bad position", "animal Dragon\n position 120,50", false],
  ["position without coordinates", "animal Dragon\n position 50", false],
  ["more than 120 things", Array.from({ length: 121 }, (_, index) => "animal Dog" + index).join("\n"), false]
];

for (const [name, source, expected] of parserCases) {
  assert.equal(engine.parse(source).problems.length === 0, expected, name);
}

const instantCases = [
  "make a red dragon that can fly and jump",
  "make a tiny blue tiger that can swim and run",
  "make a blue jiujitsu mat",
  "make a jiujitsu dojo",
  "make a jiujitsu gym",
  "make a jiujitsu academy",
  "make a jiujitsu club",
  "make a bedroom",
  "make a kitchen",
  "make a living room",
  "make a road",
  "make a pool",
  "make a playground",
  "make a basketball court",
  "make a hoop",
  "make a soccer ball",
  "make a skateboard",
  "make 3 balls",
  "make 2 blocks",
  "make 4 chairs",
  "make 2 bikes",
  "make a ball named Bob",
  "make a bedroom called Liyana\x27s Room",
  "make 2 people",
  "make 3 geese",
  "make 2 kids",
  "make a blue dragon named Rex",
  "make a red ball named Bob",
  "make a red cube named Ruby",
  "make a huge blue sphere called Bluey",
  "make a 3d cube named Cubelet",
  "make a huge purple bedroom called Liyana\x27s Room",
  "make 8 trees",
  "make 8 trees and 4 flowers",
  "make a red dragon and a blue tiger",
  "make a character named Liyana",
  "make a dog named Buddy",
  "make a giant blue dragon named Rex",
  "make a car named Lightning",
  "make a castle called Home",
  "make a tree called Oak",
  "make a dinosaur world",
  "make a blue mat that turns red when clicked",
  "make a blue ball that changes color to red when I click it",
  "make a blue ball that turns red when clicked",
  "make a blue ball when I click it to change the color to red",
  "make a blue ball that changes to green when I click it",
  "make a ball that changes to blue when I click it",
  "make a 3d island",
  "make a 3d world called Lava Land",
  "make an island called Lava Land",
  "make a world named Dinosaur World",
  "create a scene called My Scene",
  "make a blue island called Ocean Land",
  "make a giant purple island named Dragon Land",
  "make a dragon that can fly and jump",
  "make a dragon and a tiger",
  "make a car and a tree"
];

for (const source of instantCases) {
  const code = engine.normaliseForInstantRun(source);
  assert.ok(code, `Expected instant translation: ${source}`);
  assert.equal(engine.parse(code).problems.length, 0, `Invalid instant translation: ${source}`);
}

for (const source of [
  "Create a rainbow island with six trees and twelve flowers.",
  "Create a green dinosaur world with a big green dinosaur named Rex that can roar, a yellow baby dinosaur that can run, and twelve trees.",
  "Create an underwater world with a pink mermaid named Pearl that can swim, a blue dolphin that can jump, a green turtle, and fourteen flowers.",
  "Create a purple space world at night with a blue astronaut named Nova that can fly, a white space cat that can jump, and a red rocket.",
  "Create a pink candy island with rainbow skies, four trees, eighteen flowers, a purple character named Sugar that can dance, and a pink bunny that can hop.",
  "make a dragon with wings",
  "make a dragon in a castle",
  "make a dragon in a forest",
  "make a rainbow island",
  "make a dog and 13 cats",
  "make a dog and 0 cats",
  "make 13 dogs and a cat",
  "make 100 trees",
  "make 61 flowers",
  "make a dragon at the top left",
  "put the tree left of the castle"
]) {
  assert.equal(engine.normaliseForInstantRun(source), null, `Expected AI interpretation: ${source}`);
}

assert.equal(engine.normaliseForInstantRun("make 0 dogs"), null);
assert.equal(engine.normaliseForInstantRun("make 13 dogs"), null);
assert.equal(engine.parse("animal Dragon\n position 25,60").items.at(-1).props.position, "25,60");
assert.equal(engine.parse("animal Tiger\n can Fly").items.at(-1).props.can[0], "fly");
assert.equal(engine.parse("animal Rex\n icon dragon").items.at(-1).props.icon, "dragon");
assert.equal(engine.looksLikeNativeCode("animal Rex\n icon dragon"), true);
assert.ok(engine.normaliseForInstantRun("make a blue dragon named Rex").includes(" icon dragon"), "named objects preserve their visual kind");
assert.ok(engine.normaliseForInstantRun("make a red cube named Ruby").includes(" icon cube"), "named 3D shapes preserve their geometry");
assert.ok(script.includes("shapeKind(item.props.icon||item.name)"), "3D renderer uses the preserved geometry");
assert.ok(script.includes("item.props.icon||item.name"), "renderer uses the preserved visual kind");
const emojiStart = script.indexOf("const emojis=");
const emojiEnd = script.indexOf("};", emojiStart) + 2;
const iconStart = script.indexOf("function icon(item){");
const iconEnd = script.indexOf("function shapeKind(name){", iconStart);
const renderIcon = new Function(script.slice(emojiStart, emojiEnd) + script.slice(iconStart, iconEnd) + "return icon;")();
assert.equal(renderIcon({ type: "animal", name: "Rex", props: { icon: "dragon" } }), "🐉");
assert.equal(renderIcon({ type: "object", name: "Bob", props: { icon: "ball" } }), "⚽");
const shapeStart = script.indexOf("function shapeKind(name){");
const shapeEnd = script.indexOf("function shapeMarkup", shapeStart);
const shapeKind = new Function(script.slice(shapeStart, shapeEnd) + "return shapeKind;")();
assert.equal(shapeKind("cube"), "cube");
assert.equal(engine.itemPositionStyle({ props: { position: "25,60" } }), "position:absolute;left:25%;top:60%;");
assert.equal(engine.itemPositionStyle({ props: { position: "120,60" } }), "");
assert.equal(engine.looksLikeNativeCode("animal Dragon\n when clicked change color to blue"), true);
assert.equal(engine.removeUnrequestedWorld("island My Island\nanimal Dragon", "make a red dragon"), "animal Dragon");
const themedCode = engine.removeUnrequestedWorld("world Forest\n theme forest\nanimal Dragon", "make a dragon in a forest");
assert.equal(themedCode, " theme forest\nanimal Dragon");
assert.equal(engine.parse(themedCode).island.props.theme, "forest");
const namedIconCode = engine.removeUnrequestedWorld("world My World\nanimal Rex\n icon dragon", "make a dragon named Rex");
assert.equal(namedIconCode, "animal Rex\n icon dragon");
assert.equal(engine.parse(namedIconCode).items.at(-1).props.icon, "dragon");
assert.equal(engine.removeUnrequestedWorld("world Dragon World\nanimal Rex", "make a dragon world"), "world Dragon World\nanimal Rex");
assert.equal(engine.removeUnrequestedWorld("island My Island\nbuilding Dojo", "make a jiujitsu dojo"), "building Dojo");
assert.equal(engine.removeUnrequestedWorld("island Jiu Jitsu Mat\n color blue", "make a jiujitsu mat"), "island Jiu Jitsu Mat\n color blue");
assert.equal(engine.removeUnrequestedWorld("island My Island\nanimal Dragon", "make a dragon, no island"), "animal Dragon");
assert.equal(engine.removeUnrequestedWorld("island My Mat\nobject Ball", "make a ball, don\x27t make a mat"), "object Ball");
assert.equal(engine.removeUnrequestedWorld("island My Island\nobject World Cup Ball", "make a world cup ball with a red stripe"), "object World Cup Ball");
assert.equal(engine.removeUnrequestedWorld("island My Island\nanimal Island Fox", "make an island fox with blue fur"), "animal Island Fox");
assert.equal(engine.removeUnrequestedWorld("island My Island\nobject Map", "make a world map"), "object Map");

const promptStart = script.indexOf("const AI_SYSTEM=");
const promptEnd = script.indexOf(";\nasync function askLocalAI", promptStart);
assert.ok(promptStart >= 0 && promptEnd > promptStart, "AI system prompt can be extracted");
const aiSystem = new Function(script.slice(promptStart, promptEnd) + ";return AI_SYSTEM;")();
assert.ok(aiSystem.includes("Do NOT require an island declaration"), "AI does not force islands");
assert.ok(aiSystem.includes("left=20,50; center=50,50; right=80,50"), "AI understands spatial positions");
assert.ok(aiSystem.includes("put theme <theme> first"), "AI can choose a backdrop without creating a world");
assert.ok(aiSystem.includes("no more than 120 individual things"), "AI knows the object limit");
assert.ok(script.includes("p.theme||island.name"), "explicit scene themes override names in the backdrop renderer");
assert.ok(script.includes("num_predict:1000"), "AI output budget is capped for speed");
assert.ok(script.includes("Open local app for AI"), "public site explains where local AI is available");
assert.ok(!script.includes('(e.ctrlKey||e.metaKey)&&e.key==="Enter"'), "building requires the RUN & BUILD button");
assert.ok(server.includes('HOST = "127.0.0.1"'), "local AI proxy is bound to this computer only");
assert.ok(server.includes("max(\n                1000,"), "local Ollama proxy uses the faster output cap");
assert.ok(server.includes("threading.Thread(target=refresh_index_from_github, daemon=True).start()"), "local page updates do not block startup");
assert.ok(script.includes("for(let attempt=0;attempt<2;attempt++)"), "AI repair loop is limited to two passes");
for (const action of ["fly", "jump", "swim", "hop", "run", "sing", "roar", "dance", "climb", "talk"]) {
  assert.ok(html.includes("@keyframes act-" + action), "animation exists for " + action);
  assert.ok(html.includes(".thing.perform-" + action), "character interaction exists for " + action);
}
assert.ok(html.includes(".thing:focus-visible,.sprite:focus-visible,.shape3d:focus-visible"), "keyboard focus is visible");
assert.ok(script.includes('((action||act)?"button":"group")'), "interactive objects announce button semantics");
assert.ok(html.includes("width:76px;height:76px"), "3D shape containers scale with size");
assert.ok(html.includes('road:"🛣️"') && html.includes('playground:"🛝"'), "common structures have matching icons");
assert.ok(html.includes('block:"🧱"') && html.includes('planet:"🪐"'), "common props have matching icons");
assert.ok(html.includes('goal:"🥅"') && html.includes('skateboard:"🛹"'), "sports props have matching icons");
assert.ok(script.includes('size==="huge"?1.6'), "3D shapes support huge size");
assert.ok(script.includes("themeGround[groundTheme]"), "scene themes tint the playable ground");
assert.ok(script.includes('weather==="snow"?"winter":Object.keys(themeGround)') && script.includes('weather==="night"?"space"'), "night and snow weather also tint the playable ground");
assert.ok(script.includes("sceneTheme.includes(key)"), "named worlds infer their ground theme");

console.log(`Coding Islands engine tests passed: ${parserCases.length + instantCases.length + 130} checks.`);
