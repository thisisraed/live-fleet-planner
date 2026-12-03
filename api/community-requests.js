const crypto=require("node:crypto");
const OWNER="thisisraed",REPO="live-fleet-planner-data",PATH="community-requests/requests.json",BRANCH="main";
const ALLOWED=new Set(["https://thisisraed.github.io"]),rates=new Map();

function send(res,status,data){
  res.statusCode=status;
  res.setHeader("Content-Type","application/json; charset=utf-8");
  res.end(data===undefined?"":JSON.stringify(data));
}
function cors(req,res){
  const origin=req.headers.origin||"";
  res.setHeader("Vary","Origin");
  res.setHeader("Access-Control-Allow-Methods","GET,POST,PATCH,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers","Content-Type,Authorization");
  res.setHeader("Access-Control-Max-Age","86400");
  res.setHeader("Cache-Control","no-store, max-age=0");
  res.setHeader("X-Content-Type-Options","nosniff");
  res.setHeader("Referrer-Policy","strict-origin-when-cross-origin");
  if(ALLOWED.has(origin))res.setHeader("Access-Control-Allow-Origin",origin);
  return !origin||ALLOWED.has(origin);
}
async function bodyOf(req){
  if(req.body&&typeof req.body==="object")return req.body;
  if(typeof req.body==="string"){try{return JSON.parse(req.body)}catch(_){return {}}}
  let raw="";
  try{for await(const chunk of req){raw+=chunk;if(raw.length>12000)throw new Error("Request body too large.")}}
  catch(e){if(e.message==="Request body too large.")throw e;return {}}
  if(!raw)return {};
  try{return JSON.parse(raw)}catch(_){return {}}
}
function limited(req){
  const ip=String(req.headers["x-forwarded-for"]||req.socket?.remoteAddress||"unknown").split(",")[0].trim();
  const now=Date.now(),old=rates.get(ip);
  if(!old||now-old.start>60000){rates.set(ip,{start:now,count:1});return false}
  old.count++;return old.count>30;
}
function ghHeaders(token){
  return {Accept:"application/vnd.github+json",Authorization:"Bearer "+token,"X-GitHub-Api-Version":"2022-11-28","Content-Type":"application/json"};
}
async function gh(path,token,options){
  const r=await fetch("https://api.github.com"+path,{...(options||{}),headers:{...ghHeaders(token),...((options||{}).headers||{})}});
  const raw=await r.text();let data={};
  try{data=raw?JSON.parse(raw):{}}catch(_){data={message:raw.slice(0,400)}}
  if(!r.ok){const e=new Error("GitHub API "+r.status+": "+String(data.message||"request failed"));e.status=r.status;throw e}
  return data;
}
function empty(){return {schemaVersion:1,updatedAt:new Date().toISOString(),requests:[]}}
async function read(token){
  let item;
  try{item=await gh("/repos/"+OWNER+"/"+REPO+"/contents/"+PATH+"?ref="+encodeURIComponent(BRANCH),token)}
  catch(e){if(e.status===404)return {doc:empty(),sha:null};throw e}
  if(Array.isArray(item))throw new Error("Community store path points to a directory.");
  const parsed=JSON.parse(Buffer.from(String(item.content||"").replace(/\s/g,""),"base64").toString("utf8"));
  if(!parsed||!Array.isArray(parsed.requests))throw new Error("Community store JSON is invalid.");
  return {doc:parsed,sha:item.sha};
}
async function write(token,doc,sha){
  const payload={message:"Update community flight requests",content:Buffer.from(JSON.stringify(doc,null,2)+"\n","utf8").toString("base64"),branch:BRANCH};
  if(sha)payload.sha=sha;
  return gh("/repos/"+OWNER+"/"+REPO+"/contents/"+PATH,token,{method:"PUT",body:JSON.stringify(payload)});
}
async function mutate(token,change){
  for(let i=0;i<6;i++){
    const cur=await read(token),result=change(cur.doc);
    if(result&&result.noWrite)return result.value;
    cur.doc.updatedAt=new Date().toISOString();
    try{await write(token,cur.doc,cur.sha);return result?result.value:undefined}
    catch(e){if(e.status!==409&&e.status!==422)throw e;if(i===5)throw new Error("Community store busy: retry the operation.")}
  }
  throw new Error("Unable to update community store.");
}
function vhash(value){
  const v=String(value||"").trim();
  if(!/^[a-z0-9-]{16,80}$/i.test(v))return "";
  return crypto.createHash("sha256").update(v).digest("hex");
}
function clean(item,visitor){
  const votes=Array.isArray(item.votes)?item.votes:[];
  return {id:item.id,from:item.from,to:item.to,aircraft:item.aircraft||"",notes:item.notes||"",createdAt:item.createdAt,voteCount:votes.length,liked:!!visitor&&votes.includes(visitor)};
}
function query(req){try{return new URL(req.url,"https://api.invalid").searchParams}catch(_){return new URLSearchParams()}}
async function ownerToken(req){
  const match=String(req.headers.authorization||"").match(/^Bearer\s+(.+)$/i);
  if(!match){const e=new Error("A GitHub owner token is required.");e.status=401;throw e}
  const token=match[1].trim(),user=await gh("/user",token);
  if(String(user.login||"").toLowerCase()!==OWNER){const e=new Error("Only the repository owner can moderate requests.");e.status=403;throw e}
  return token;
}

module.exports=async function handler(req,res){
  if(!cors(req,res))return send(res,403,{error:"origin_not_allowed"});
  if(req.method==="OPTIONS"){res.statusCode=204;return res.end()}
  if(limited(req))return send(res,429,{error:"rate_limited",message:"Too many requests. Retry in a minute."});
  let body={};
  try{
    if(req.method!=="GET")body=await bodyOf(req);
    const token=process.env.GITHUB_TOKEN;
    if(req.method==="GET"){
      if(!token)return send(res,503,{error:"server_not_configured",message:"Community service is temporarily unavailable. Please try again later."});
      const visitor=vhash(query(req).get("visitorId")),store=await read(token);
      const list=store.doc.requests.filter(x=>x&&x.status==="open")
        .sort((a,b)=>(b.votes||[]).length-(a.votes||[]).length||String(b.createdAt).localeCompare(String(a.createdAt)))
        .slice(0,100).map(x=>clean(x,visitor));
      return send(res,200,{updatedAt:store.doc.updatedAt||null,requests:list});
    }
    if(req.method==="POST"){
      if(!token)return send(res,503,{error:"server_not_configured",message:"Community service is temporarily unavailable. Please try again later."});
      const action=String(body.action||""),visitor=vhash(body.visitorId);
      if(!visitor)return send(res,400,{error:"invalid_visitor"});
      if(action==="create"){
        const from=String(body.from||"").trim().toUpperCase(),to=String(body.to||"").trim().toUpperCase();
        const aircraft=String(body.aircraft||"").trim().slice(0,80),notes=String(body.notes||"").trim().slice(0,500);
        if(!/^[A-Z0-9]{3,4}$/.test(from)||!/^[A-Z0-9]{3,4}$/.test(to)||from===to)
          return send(res,400,{error:"invalid_route",message:"Enter two different 3- or 4-character airport codes."});
        const result=await mutate(token,doc=>{
          const recent=doc.requests.find(x=>x&&x.creatorHash===visitor&&Date.now()-new Date(x.createdAt).getTime()<86400000);
          if(recent)return {noWrite:true,value:{duplicate:true}};
          const item={id:"rq_"+crypto.randomUUID(),from,to,aircraft,notes,createdAt:new Date().toISOString(),status:"open",creatorHash:visitor,votes:[]};
          doc.requests.unshift(item);return {value:{created:true,id:item.id}};
        });
        if(result.duplicate)return send(res,409,{error:"daily_limit",message:"You have already submitted a suggestion in the last 24 hours."});
        return send(res,201,result);
      }
      if(action==="vote"){
        const id=String(body.id||"").slice(0,100);
        const result=await mutate(token,doc=>{
          const item=doc.requests.find(x=>x&&x.id===id);
          if(!item||item.status!=="open")return {noWrite:true,value:{error:"not_found"}};
          if(!Array.isArray(item.votes))item.votes=[];
          if(item.votes.includes(visitor))return {noWrite:true,value:{voted:false,alreadyVoted:true,voteCount:item.votes.length}};
          item.votes.push(visitor);return {value:{voted:true,voteCount:item.votes.length}};
        });
        if(result.error)return send(res,404,{error:result.error});
        return send(res,200,result);
      }
      return send(res,400,{error:"unknown_action"});
    }
    if(req.method==="PATCH"){
      const admin=await ownerToken(req),id=String(body.id||"").slice(0,100),action=String(body.action||"");
      if(!id||!["used","remove"].includes(action))return send(res,400,{error:"invalid_moderation_action"});
      const result=await mutate(admin,doc=>{
        const item=doc.requests.find(x=>x&&x.id===id);
        if(!item)return {noWrite:true,value:{error:"not_found"}};
        item.status=action==="used"?"used":"removed";item.moderatedAt=new Date().toISOString();
        return {value:{updated:true,id,status:item.status}};
      });
      if(result.error)return send(res,404,{error:result.error});
      return send(res,200,result);
    }
    return send(res,405,{error:"method_not_allowed"});
  }catch(e){
    console.error("community-requests:",e.message);
    if(e.message==="Request body too large.")return send(res,413,{error:"payload_too_large"});
    if(e.status===401&&e.message.includes("GitHub API 401")&&e.message.includes("Bad credentials"))
      return send(res,503,{error:"github_token_invalid",message:"Community service is temporarily unavailable. Please try again later."});
    if(e.status===401||e.status===403)return send(res,e.status,{error:"admin_authorization_failed",message:e.message});
    if(e.status===409||e.status===422)return send(res,409,{error:"write_conflict",message:e.message});
    return send(res,500,{error:"request_failed",message:e.message});
  }
};
