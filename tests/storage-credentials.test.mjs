import assert from "node:assert/strict";
import {test} from "node:test";
import {createStorageCredentials} from "../backend/storage-credentials.mjs";

test("shares owner access-token refreshes and renews expiry independently of a visitor session",async()=>{
  const calls=[];
  let time=1000;
  const token=createStorageCredentials({clientId:"storage-client",clientSecret:"storage-secret",refreshToken:"storage-refresh",now:()=>time,
    fetchImpl:async(url,request)=>{
      calls.push({url,request});
      return Response.json({access_token:`owner-${calls.length}`,expires_in:3600});
    }});
  assert.deepEqual(await Promise.all([token(),token()]),["owner-1","owner-1"]);
  assert.equal(calls[0].url,"https://oauth2.googleapis.com/token");
  assert.equal(calls[0].request.body.get("grant_type"),"refresh_token");
  assert.equal(calls[0].request.body.get("refresh_token"),"storage-refresh");
  time+=3600_000;
  assert.equal(await token(),"owner-2");
  assert.equal(await token({forceRefresh:true,rejectedToken:"owner-2"}),"owner-3");
  assert.equal(await token({forceRefresh:true,rejectedToken:"owner-2"}),"owner-3");
  assert.equal(calls.length,3);
});

test("a failed owner refresh can recover without returning a revoked credential",async()=>{
  let count=0;
  const token=createStorageCredentials({clientId:"storage-client",clientSecret:"storage-secret",refreshToken:"storage-refresh",
    fetchImpl:async()=>++count===1?Response.json({error:"invalid_grant"},{status:400}):Response.json({access_token:"renewed",expires_in:3600})});
  await assert.rejects(token(),/credentials need attention/);
  assert.equal(await token(),"renewed");
});
