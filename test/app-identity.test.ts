import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

function run(slug: string) {
  return spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
 import assert from "node:assert/strict";
 import {reviewName} from "./src/profiles.ts";
 import {mintAppToken} from "./src/github/app.ts";
 import {generateKeyPairSync} from "node:crypto";
 const key=generateKeyPairSync("rsa",{modulusLength:2048}).privateKey.export({format:"pem",type:"pkcs8"});
 const urls=[];
 await assert.rejects(mintAppToken(1,2,3,key,{issues:"read"},async url=>{
   urls.push(String(url));
   return Response.json({id:1,slug:"other"});
 }));
 assert.deepEqual(urls,["https://api.github.com/app"]);
 assert.equal(reviewName("@team-hexybot review ui"),"ui");
 assert.throws(()=>reviewName("@hexybot review"));
 assert.throws(()=>reviewName("@hexbot handle"));
 import {invitation} from "./src/github/conversation.ts";
 import {overrideAdvice} from "./src/automation/proposal.ts";
 assert.ok(invitation("@team-hexybot why is this needed?",false));
 assert.equal(invitation("@hexybot why is this needed?",false),undefined);
 assert.equal(invitation("@team-hexybot approve abc",false),undefined);
 assert.match(String(overrideAdvice("abc")),/@team-hexybot approve-original abc/);
 `,
    ],
    { encoding: "utf8", env: { ...process.env, HEXYBOT_APP_SLUG: slug } },
  );
}
test("custom App owns invitations and signed command examples", () => {
  const result = run("team-hexybot");
  assert.equal(result.status, 0, result.stderr);
});
test("invalid App patterns fail at startup", () => {
  assert.match(run("pilot.*").stderr, /Invalid GitHub App slug/);
});
