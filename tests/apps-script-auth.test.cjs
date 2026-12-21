const assert = require("node:assert/strict");
const {createHash, createHmac, randomBytes, randomUUID} = require("node:crypto");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const {runInNewContext} = require("node:vm");

const source = readFileSync(join(__dirname,"..","apps-script","Auth.gs"),"utf8");
const config = {googleClientId:"cookbook-client",googleClientSecret:"mock-secret",redirectUri:"https://script.google.com/macros/s/abc/exec",
  authKey:randomBytes(32).toString("base64url"), adminEmails:["admin@gmail.com","person@external.example"],adminSubjects:[]};
const challengeFor = verifier => createHash("sha256").update(verifier).digest("base64url");
const copy = value => JSON.parse(JSON.stringify(value));

function fixture() {
  const cache = new Map(), properties = new Map(), calls = [];
  let timestamp = 1780000000000, provider, acquired = false;
  const clock = class extends Date { static now() { return timestamp; } };
  const scriptCache = {get:key=>cache.get(key)??null,put:(key,value)=>cache.set(key,value),remove:key=>cache.delete(key)};
  const boot = () => runInNewContext(`${source}\n({start:cookbookAuthStart_,callback:cookbookAuthCallback_,exchange:cookbookAuthExchange_,authenticate:cookbookAuthAuthenticate_,logout:cookbookAuthLogout_})`,{
    Date:clock,
    Utilities:{getUuid:randomUUID, Charset:{UTF_8:"utf8"}, DigestAlgorithm:{SHA_256:"sha256"},
      base64EncodeWebSafe:value=>Buffer.from(value).toString("base64url"),base64DecodeWebSafe:value=>Buffer.from(value,"base64url"),
      newBlob:bytes=>({getDataAsString:()=>Buffer.from(bytes).toString("utf8")}),
      computeDigest:(algorithm,value)=>createHash(algorithm).update(value).digest(),
      computeHmacSha256Signature:(value,key)=>createHmac("sha256",key).update(value).digest()},
    CacheService:{getScriptCache:()=>scriptCache},
    PropertiesService:{getScriptProperties:()=>({
      getProperty:key=>properties.get(key)??null,
      getProperties:()=>Object.fromEntries(properties),
      setProperty:(key,value)=>properties.set(key,value),
      deleteProperty:key=>properties.delete(key)
    })},
    LockService:{getScriptLock:()=>({tryLock(){ if (acquired) return false; acquired=true; return true; },releaseLock(){ acquired=false; }})},
    UrlFetchApp:{fetch(url,options){
      assert.equal(acquired,false,"Avoid holding the shared Apps Script lock during Google network calls.");
      calls.push({url,options,body:new URLSearchParams(options.payload)});
      if (!provider) throw new Error("Unexpected request");
      return provider();
    }}
  });
  const api = boot();
  function start(settings=config) {
    const verifier="b".repeat(43), url=new URL(api.start(challengeFor(verifier),settings));
    return {verifier,url,state:url.searchParams.get("state"),nonce:url.searchParams.get("nonce")};
  }
  function selectProvider(attempt, overrides={}, status=200) {
    const fullClaims={iss:"https://accounts.google.com",aud:config.googleClientId,nonce:attempt.nonce,
      email_verified:true,sub:"google-subject",email:"ordinary@gmail.com",iat:clock.now()/1000,exp:clock.now()/1000+60,...overrides};
    const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
    provider=()=>({getResponseCode:()=>status,getContentText:()=>JSON.stringify({id_token:`${encode({alg:"RS256"})}.${encode(fullClaims)}.google-response`})});
  }
  function signIn(overrides={},settings=config) {
    const attempt=start(settings);
    selectProvider(attempt,overrides);
    const {code}=api.callback({state:attempt.state,code:"google-code"},settings);
    return api.exchange(code,attempt.verifier,settings);
  }
  return {api,start,selectProvider,signIn,calls,properties,boot,resetCache:()=>cache.clear(),advance:ms=>{timestamp+=ms;}};
}

test("redirect-only sign-in requests identity scopes, exchanges at Google's TLS endpoint and gives unlisted Google accounts contributor access",()=>{
  const {api,start,selectProvider,calls}=fixture();
  const attempt=start();
  assert.equal(attempt.url.origin,"https://accounts.google.com");
  assert.equal(attempt.url.searchParams.get("redirect_uri"),config.redirectUri);
  assert.equal(attempt.url.searchParams.get("response_type"),"code");
  assert.equal(attempt.url.searchParams.get("scope"),"openid email profile");
  assert.equal(attempt.url.searchParams.get("include_granted_scopes"),"false");
  assert.equal(attempt.url.searchParams.get("access_type"),"online");
  assert.equal(attempt.url.searchParams.get("code_challenge_method"),"S256");
  selectProvider(attempt);
  const {code}=api.callback({state:attempt.state,code:"google-code"},config);
  const session=api.exchange(code,attempt.verifier,config);
  assert.deepEqual(copy(session.actor),{sub:"google-subject",email:"ordinary@gmail.com",role:"writer"});
  assert.deepEqual(copy(api.authenticate(session.token,config)),copy(session.actor));
  assert.deepEqual(Object.keys(session).sort(),["actor","expiresAt","token"]);
  assert.equal(calls[0].url,"https://oauth2.googleapis.com/token");
  assert.equal(calls[0].options.followRedirects,false);
  assert.equal(calls[0].options.validateHttpsCertificates,true);
  assert.equal(calls[0].body.get("redirect_uri"),config.redirectUri);
  assert.equal(calls[0].body.get("grant_type"),"authorization_code");
  assert.equal(challengeFor(calls[0].body.get("code_verifier")),attempt.url.searchParams.get("code_challenge"));
});

test("state and tab handoff are single-use, and a wrong verifier cannot consume the valid handoff",()=>{
  const {api,start,selectProvider,calls}=fixture();
  const attempt=start();
  selectProvider(attempt);
  assert.equal(api.callback({state:"w".repeat(43),code:"google-code"},config).error,"invalid_state");
  assert.equal(calls.length,0);
  const {code}=api.callback({state:attempt.state,code:"google-code"},config);
  assert.equal(api.callback({state:attempt.state,code:"google-code"},config).error,"invalid_state");
  assert.throws(()=>api.exchange(code,"c".repeat(43),config),{reason:"invalidSignIn"});
  const {token}=api.exchange(code,attempt.verifier,config);
  assert.throws(()=>api.exchange(code,attempt.verifier,config),{reason:"invalidSignIn"});
  api.logout(token,config);
  assert.throws(()=>api.authenticate(token,config),{reason:"sessionExpired"});
});

test("consent denial, provider failure, and expiring records leave no assumed sign-in",()=>{
  const {api,start,selectProvider,signIn,calls,advance}=fixture();
  const cancelled=start();
  assert.equal(api.callback({state:cancelled.state,error:"access_denied"},config).error,"denied");
  assert.equal(calls.length,0);
  const expired=start();
  advance(15*60000);
  assert.equal(api.callback({state:expired.state,code:"google-code"},config).error,"invalid_state");
  assert.equal(calls.length,0);
  const failed=start();
  selectProvider(failed,{},400);
  assert.equal(api.callback({state:failed.state,code:"google-code"},config).error,"google_error");
  const handoff=start();
  selectProvider(handoff);
  const {code}=api.callback({state:handoff.state,code:"google-code"},config);
  advance(2*60000);
  assert.throws(()=>api.exchange(code,handoff.verifier,config),{reason:"invalidSignIn"});
  const {token}=signIn();
  advance(7 * 24 * 60 * 60000);
  assert.throws(()=>api.authenticate(token,config),{reason:"sessionExpired"});
});

test("admin roles require trusted Gmail or Workspace email or an exact authorized subject",()=>{
  const {signIn}=fixture();
  assert.equal(signIn({email:"WRITER@gmail.com"}).actor.role,"writer");
  assert.equal(signIn({email:"admin@gmail.com",role:"reader"}).actor.role,"admin");
  assert.equal(signIn({email:"unlisted@gmail.com",role:"admin"}).actor.role,"writer");
  assert.equal(signIn({email:"person@external.example"}).actor.role,"writer");
  assert.equal(signIn({email:"person@external.example",hd:"external.example"}).actor.role,"admin");
  assert.equal(signIn({email:"person@external.example"},{...config,adminSubjects:["google-subject"]}).actor.role,"admin");
});

test("sign-in refuses incorrect issuer, audience, nonce, expiry or unverified email returned by the provider",()=>{
  const {api,start,selectProvider}=fixture();
  for (const overrides of [
    {iss:"https://example.test/"},{aud:"different-client"},{azp:"different-client"},{nonce:"wrong"},
    {exp:0},{iat:0},{email_verified:false},{sub:""},{email:"invalid"}
  ]) {
    const attempt=start();
    selectProvider(attempt,overrides);
    assert.equal(api.callback({state:attempt.state,code:"google-code"},config).error,"unverified_identity",JSON.stringify(overrides));
  }
});

test("seven-day sessions survive execution and cache replacement, obey current roles, and logout revokes them",()=>{
  const {signIn,boot,resetCache,properties,advance}=fixture();
  const {token,expiresAt}=signIn({email:"admin@gmail.com"});
  assert.equal(expiresAt,1780000000000 + 7 * 24 * 60 * 60000);
  assert.equal([...properties.keys()].some(key=>key.includes(token)),false);
  assert.equal([...properties.values()].some(value=>value.includes(token)),false);

  resetCache();
  advance(6 * 24 * 60 * 60000);
  const updatedScript=boot();
  assert.equal(updatedScript.authenticate(token,config).role,"admin");
  assert.equal(updatedScript.authenticate(token,{...config,adminEmails:[]}).role,"writer");
  assert.throws(()=>updatedScript.authenticate(token,{...config,authKey:randomBytes(32).toString("base64url")}),{reason:"sessionExpired"});
  updatedScript.logout(token,config);
  assert.throws(()=>boot().authenticate(token,config),{reason:"sessionExpired"});
});

test("per-account records are bounded and expired records are cleaned when a new session is made",()=>{
  const {api,signIn,properties,advance}=fixture();
  const sessions=Array.from({length:9},()=>signIn());
  assert.equal(properties.size,8);
  assert.throws(()=>api.authenticate(sessions[0].token,config),{reason:"sessionExpired"});
  assert.equal(api.authenticate(sessions[8].token,config).role,"writer");
  advance(7 * 24 * 60 * 60000);
  const next=signIn();
  assert.equal(properties.size,1);
  assert.equal(api.authenticate(next.token,config).role,"writer");
});
